//! Native PCM path. No network calls or OS audio handles are involved here.
use super::input::Frame;
use std::{f32::consts::PI, io::Cursor};

pub(super) const RATE:u32=16_000;
pub(super) const FRAME:usize=320;       // 20 ms VAD / display
const PACKET:usize=3_200;               // 200 ms / 6,400 bytes at Tencent
const PHASES:usize=128;

pub(super) fn pcm16(value:f32)->i16 {
    // Rust's float->int cast saturates. This also preserves -32768 on roundtrip.
    (value*32768.0).round() as i16
}

/// Fractional-delay FIR, low-pass before decimation. Carry the exact integer clock
/// and the short, overlapping signal history across driver and WS boundaries.
/// A bit-identical bypass avoids unnecessary latency for 16 kHz native input.
pub(super) struct Resampler {
    from:u64,
    to:u64,
    half:usize,
    bank:Vec<f32>,
    ring:Vec<f32>,
    count:u64,
    next:u64,
    last:f32,
}
impl Resampler {
    pub(super) fn new(from:u32,to:u32)->Self {
        debug_assert!(from>0 && to>0);
        let half=if from==to {0}else{(8.0*(from as f32/to as f32).max(1.0)).ceil() as usize};
        let taps=half*2;
        let cutoff=0.91*(to as f32/from as f32).min(1.);
        let mut bank=vec![0.;taps*PHASES];
        if taps>0 {
            for (p,kernel) in bank.chunks_exact_mut(taps).enumerate(){
                let fraction=p as f32 / PHASES as f32;
                let mut gain=0.0;
                for (j,c) in kernel.iter_mut().enumerate(){
                    let x=(j as f32 + 1. - half as f32) - fraction;
                    let angle=PI*x/half as f32;
                    let window=0.42+0.5*angle.cos()+0.08*(2.*angle).cos();
                    *c=window*if x.abs()<1e-6 {cutoff} else {(PI*cutoff*x).sin()/(PI*x)};
                    gain+=*c;
                }
                for c in kernel { *c/=gain; }
            }
        }
        Self {from:from.into(),to:to.into(),half,bank,ring:vec![0.;taps*2],count:0,next:0,last:0.}
    }
    pub(super) fn lookahead(&self)->usize { self.half }
    fn put(&mut self,sample:f32,limit:u64,out:&mut Vec<f32>){
        let taps=self.half*2;
        if self.count==0 {self.ring.fill(sample);}
        self.last=sample;
        let pos=(self.count%taps as u64) as usize;
        self.ring[pos]=sample;
        self.ring[pos+taps]=sample;
        self.count+=1;
        while self.next<limit && self.next/self.to+(self.half as u64)<self.count {
            let phase=((self.next%self.to)*PHASES as u64/self.to) as usize;
            let coeffs=&self.bank[phase*taps..(phase+1)*taps];
            let history=&self.ring[pos+1..pos+1+taps];
            out.push(history.iter().zip(coeffs).map(|(v,c)|v*c).sum());
            self.next+=self.from;
        }
    }
    pub(super) fn add(&mut self,sample:f32,out:&mut Vec<f32>){
        if self.half==0 { out.push(sample); } else { self.put(sample,u64::MAX,out); }
    }
    pub(super) fn finish(&mut self,out:&mut Vec<f32>){
        let limit=self.count*self.to;
        while self.next<limit { self.put(self.last,limit,out); }
    }
}

/// TCP/WS fragments need not arrive on a 200 ms boundary. The caller paces sending.
#[derive(Default)]
pub struct Framer { tail:Vec<i16> }
impl Framer {
    pub fn feed(&mut self,mut samples:&[i16])->Vec<Vec<i16>>{
        let mut packets=Vec::new();
        while !samples.is_empty(){
            let take=samples.len().min(PACKET-self.tail.len());
            self.tail.extend_from_slice(&samples[..take]);
            samples=&samples[take..];
            if self.tail.len()==PACKET { packets.push(std::mem::take(&mut self.tail)); }
        }
        packets
    }
    pub fn finish(&mut self)->Vec<i16>{std::mem::take(&mut self.tail)}
}

/// End-of-turn gate, distinct from ASR clause finalization. Three voiced frames
/// within 100 ms reject taps; a short breath does not create an extra request.
pub struct Vad { threshold:u64,quiet:u64,recent:u8,started:bool }
impl Vad {
    pub fn new(silence_ms:u64)->Self{
        Self{threshold:silence_ms.max(20).saturating_mul(16),quiet:0,recent:0,started:false}
    }
    pub fn speaking(&self)->bool {self.started}
    pub fn feed(&mut self, frame:&Frame)->bool {
        self.recent=((self.recent<<1)|u8::from(frame.voiced)) & 0b11111;
        if frame.voiced {
            self.quiet=0;
            if self.recent.count_ones()>=3 {self.started=true;}
        } else if self.started {
            self.quiet+=frame.pcm.len() as u64;
            if self.quiet>=self.threshold {
                self.started=false;
                self.recent=0;
                self.quiet=0;
                return true;
            }
        }
        false
    }
}

/// Standard PCM16 mono RIFF/WAVE; inputs are already at 16 kHz.
pub fn wav_encode(samples:&[i16])->Vec<u8>{
    let Some(bytes)=u32::try_from(samples.len()).ok().and_then(|s|s.checked_mul(2)).filter(|n| *n<=u32::MAX-36) else {return Vec::new()};
    let mut wav=Vec::with_capacity(44+bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(bytes+36).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&RATE.to_le_bytes());
    wav.extend_from_slice(&(RATE*2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&bytes.to_le_bytes());
    for sample in samples { wav.extend_from_slice(&sample.to_le_bytes()); }
    wav
}

pub fn wav_decode(wav:&[u8])->Result<Vec<i16>,String>{
    wav_decode_at(wav,RATE)
}

pub fn wav_decode_at(wav:&[u8],rate:u32)->Result<Vec<i16>,String>{
    const MAX_WAV:usize=100*1024*1024;
    if wav.len()>MAX_WAV || !(8000..=48000).contains(&rate) {
        return Err("WAV 超过 100 MB，或目标采样率无效。".into());
    }
    let error=|e:hound::Error|format!("WAV 解码失败：{e}。请导入未压缩 PCM WAV。");
    let mut reader=hound::WavReader::new(Cursor::new(wav)).map_err(error)?;
    let spec=reader.spec();
    if !(8000..=384000).contains(&spec.sample_rate)
        || !(1..=64).contains(&spec.channels) || !matches!(spec.bits_per_sample,8|16|24|32) {
        return Err("WAV 声道数、采样率或位深不支持，请使用常规 PCM WAV。".into())
    }
    let duration=reader.duration() as u64;
    let target=duration*rate as u64;
    if duration==0 || duration>7200*spec.sample_rate as u64 ||
        target>115_200_000*spec.sample_rate as u64 || reader.len() as usize>wav.len() {
        return Err("WAV 为空、已截断，或超过 2 小时解码上限。".into())
    }
    let mut resampler=Resampler::new(spec.sample_rate,rate);
    // A bad length in a local file must not force a huge allocation at once.
    let mut mono=Vec::with_capacity((target/spec.sample_rate as u64).min(480_000) as usize);
    let mut tmp=Vec::with_capacity(4096);
    let mut count=0u16;
    let mut sum=0.0;
    let mut put=|x:f32|{
        sum+=x;
        count+=1;
        if count==spec.channels {
            resampler.add(sum/count as f32,&mut tmp);
            sum=0.;
            count=0;
            if tmp.len()>=4096 { mono.extend(tmp.drain(..).map(pcm16)); }
        }
    };
    match spec.sample_format {
        hound::SampleFormat::Float=>{
            for s in reader.samples::<f32>(){
                let x=s.map_err(error)?;
                if !x.is_finite(){return Err("WAV 含无效浮点采样。".into())}
                put(x.clamp(-1.,1.));
            }
        }
        hound::SampleFormat::Int=>{
            let scale=(1u32<<(spec.bits_per_sample-1)) as f32;
            for s in reader.samples::<i32>(){put(s.map_err(error)? as f32 / scale);}
        }
    }
    if count!=0 {return Err("WAV 声道数据不完整。".into())}
    resampler.finish(&mut tmp);
    mono.extend(tmp.into_iter().map(pcm16));
    Ok(mono)
}

/// A quiet, short output-only test with tapered ends. Not an ASR sample.
pub fn tone()->Vec<i16>{
    let n=RATE as usize*3/5;
    (0..n).map(|i|{
        let gain=(i.min(n-1-i) as f32 / 320.).min(1.);
        pcm16(0.12*gain*(2.*PI*523.25*i as f32/RATE as f32).sin())
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(input:&[f32],from:u32,to:u32,chunk:usize)->Vec<f32>{
        let mut r=Resampler::new(from,to);
        let mut output=Vec::new();
        for part in input.chunks(chunk){
            let mut processed=Vec::new();
            for &sample in part { r.add(sample,&mut processed); }
            output.extend(processed);
        }
        r.finish(&mut output);
        output
    }
    #[test]
    fn resample_has_exact_duration_and_no_chunk_resets(){
        for (from,to) in [(44100,16000),(48000,16000),(16000,44100),(8000,48000),(16000,16000)]{
            let input:Vec<_>=(0..from/4+1).map(|i|((i as f32)*0.14).sin()).collect();
            let whole=run(&input,from,to,input.len());
            assert_eq!(whole.len(),(input.len()*to as usize).div_ceil(from as usize));
            assert_eq!(whole,run(&input,from,to,73));
            assert!(whole.iter().all(|a|a.is_finite()));
        }
    }
    #[test]
    fn high_frequencies_do_not_fold_into_speech(){
        let magnitude=|freq:f32|{
            let input:Vec<_>=(0..4800).map(|i|(2.*PI*freq*i as f32/48000.).sin()).collect();
            let out=run(&input,48000,16000,127);
            out[25..1575].iter().map(|v|v*v).sum::<f32>()/1550.
        };
        assert!(magnitude(1000.)>0.48);
        assert!(magnitude(12000.)<0.0002);
    }
    #[test]
    fn exact_packets_and_lossless_tail(){
        let pcm:Vec<i16>=(0..6501).collect();
        let mut f=Framer::default();
        assert!(f.feed(&pcm[..3199]).is_empty());
        let packets=f.feed(&pcm[3199..]);
        assert_eq!(packets.len(),2);
        assert!(packets.iter().all(|p|p.len()*2==6400));
        let tail=f.finish();
        assert_eq!(tail.len(),101);
        assert_eq!(packets.into_iter().flatten().chain(tail).collect::<Vec<_>>(),pcm);
        assert!(f.finish().is_empty());
    }
    #[test]
    fn wav16_is_exact_and_invalid_input_is_rejected(){
        let pcm=[-32768,-14000,-3,0,3,32767];
        let wav=wav_encode(&pcm);
        assert_eq!(wav_decode(&wav).unwrap(),pcm);
        assert_eq!(&wav[44..48],&[0,128,80,201]);
        assert!(wav_decode(&wav[..wav.len()-1]).is_err());
        assert!(wav_decode(&wav_encode(&[])).is_err());
        assert!(wav_decode(b"not an audio file").is_err());
    }
    #[test]
    fn stereo_float_is_averaged_then_resampled(){
        let mut wav=Cursor::new(Vec::new());
        let mut writer=hound::WavWriter::new(&mut wav,hound::WavSpec{
            channels:2,sample_rate:48000,bits_per_sample:32,sample_format:hound::SampleFormat::Float,
        }).unwrap();
        for _ in 0..960{
            writer.write_sample(0.75_f32).unwrap();
            writer.write_sample(-0.25_f32).unwrap();
        }
        writer.finalize().unwrap();
        let samples=wav_decode(wav.get_ref()).unwrap();
        assert_eq!(samples.len(),320);
        assert!(samples.iter().all(|v|*v==8192));
    }
    #[test]
    fn tone_is_ramped_and_bounded(){
        let t=tone();
        assert_eq!((t[0],*t.last().unwrap()),(0,0));
        assert!(t.iter().all(|s|s.abs()<=4000));
        assert!(t.iter().any(|s|s.abs()>3000));
    }
}
