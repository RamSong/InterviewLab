use super::{
    dsp::{pcm16,Resampler,FRAME,RATE},explain,select,Direction,StreamOwner,
};
use cpal::{traits::DeviceTrait, Device, FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig};
use std::time::{Duration,Instant};
use tokio::sync::mpsc::{self,Receiver,Sender};

/// 16 kHz mono; only the tiny envelope and levels should cross the UI boundary.
/// at is the local estimate of the frame END, not a server timestamp.
#[derive(Debug)]
pub struct Frame {
    pub pcm: Vec<i16>,
    pub at: Instant,
    pub voiced: bool,
    pub rms: f32,
    pub peak: f32,
    pub wave: Vec<f32>,
    pub silent:bool,
    pub clipped:bool,
    pub dropped:u64,
}

pub enum CaptureEvent { Frame(Frame),Error(String) }
pub struct Capture {
    pub rx:Receiver<CaptureEvent>,
    owner:StreamOwner,
}
impl Capture {
    /// PTT release: stop first, then drain rx for the final short frame.
    /// For cancellation simply drop the handle and discard queued samples.
    pub fn stop(&mut self){self.owner.stop();}
}

pub fn capture(id:&str)->Result<Capture,String> {
    let id=id.to_owned();
    let (tx,rx)=mpsc::channel(64);
    let (owner,())=StreamOwner::open(Direction::Input,move||{
        let (device,format)=select(&id,Direction::Input)?;
        let cfg=format.config();
        let stream=match format.sample_format() {
            SampleFormat::F32=>input::<f32>(&device,&cfg,tx),
            SampleFormat::I16=>input::<i16>(&device,&cfg,tx),
            SampleFormat::U8=>input::<u8>(&device,&cfg,tx),
            SampleFormat::I32=>input::<i32>(&device,&cfg,tx),
            SampleFormat::I64=>input::<i64>(&device,&cfg,tx),
            other=>Err(format!("麦克风默认格式 {other} 不受支持。请在系统里选择 PCM16 或浮点格式。")),
        }?;
        Ok((stream,()))
    })?;
    Ok(Capture{rx,owner})
}

fn input<T:SizedSample>(device:&Device,config:&StreamConfig,tx:Sender<CaptureEvent>)->Result<Stream,String>
where f32:FromSample<T> {
    let mut proc=Processor::new(config.sample_rate.0,config.channels as usize,tx.clone());
    device.build_input_stream(config,move |data:&[T],info|{
        let now=Instant::now();
        let t=info.timestamp();
        // WASAPI reports the capture instant of the first frame in the packet.
        // Bridge clocks only via a bounded local difference. If the driver cannot
        // supply a useful timestamp, use the actual callback instant.
        let packet=Duration::from_secs_f64((data.len()/proc.channels) as f64/proc.rate as f64);
        let lag=t.callback.duration_since(&t.capture)
            .filter(|lag| *lag<Duration::from_secs(1))
            .unwrap_or_default().saturating_sub(packet);
        proc.consume(data,now.checked_sub(lag).unwrap_or(now));
    },move |err|{
        let _=tx.try_send(CaptureEvent::Error(explain(Direction::Input,err)));
    },None).map_err(|e|explain(Direction::Input,e))
}

struct Processor {
    rate:u32,channels:usize,converter:Resampler,
    tx:Sender<CaptureEvent>,pending:Vec<i16>,converted:Vec<f32>,
    clipped:usize,dropped:u64,noise:f32,latest:Option<Instant>,last_sent:Option<Instant>,
}
impl Processor {
    fn new(rate:u32,channels:usize,tx:Sender<CaptureEvent>)->Self{
        Self{rate,channels,tx,converter:Resampler::new(rate,RATE),
            pending:Vec::with_capacity(FRAME),converted:Vec::with_capacity(2*FRAME),clipped:0,
            dropped:0,noise:0.001,latest:None,last_sent:None}
    }
    fn consume<T:Sample>(&mut self,data:&[T],end:Instant) where f32:FromSample<T>{
        if data.is_empty() || self.tx.is_closed() {return;}
        self.latest=Some(end);
        let frames=data.len()/self.channels;
        for (ix,channel_frame) in data.chunks_exact(self.channels).enumerate(){
            let mut sum=0.;
            for &value in channel_frame {
                let x=f32::from_sample(value);
                if x.is_finite() {
                    if x.abs()>=0.999 {self.clipped+=1;}
                    sum+=x.clamp(-1.,1.);
                }
            }
            self.converter.add(sum/self.channels as f32,&mut self.converted);
            if self.pending.len()+self.converted.len()>=FRAME {
                // The FIR's small lookahead is part of local processing, not VAD wait.
                let remaining=frames-ix-1+self.converter.lookahead();
                let lag=Duration::from_secs_f64(remaining as f64/self.rate as f64);
                let take=FRAME-self.pending.len();
                self.pending.extend(self.converted.drain(..take).map(pcm16));
                self.emit(end.checked_sub(lag).unwrap_or(end),false);
            }
        }
    }

    fn emit(&mut self,at:Instant,tail:bool){
        let at=self.last_sent.map_or(at,|last|last.max(at));
        self.last_sent=Some(at);
        let n=self.pending.len();
        if n==0 { return; }
        // Keep one slot for a driver error and one for the last partial packet.
        if self.tx.is_closed() || (!tail && self.tx.capacity()<=2) {
            self.dropped+=1; self.pending.clear(); self.clipped=0; return;
        }
        let pcm=std::mem::replace(&mut self.pending,Vec::with_capacity(FRAME));
        let mut sum=0.;
        let mut squares=0.;
        let mut peak=0f32;
        let mut wave=Vec::with_capacity(32);
        for block in pcm.chunks(10) {
            let mut extreme=0f32;
            for &p in block {
                let sample=p as f32/32768.;
                sum+=sample;
                squares+=sample*sample;
                peak=peak.max(sample.abs());
                if sample.abs()>extreme.abs(){extreme=sample;}
            }
            wave.push(extreme);
        }
        let mean=sum/n as f32;
        let energy=squares/n as f32;
        let rms=energy.sqrt();
        let ac=(energy-mean*mean).max(0.).sqrt();
        let crossings=pcm.windows(2).filter(|w|(w[0] as f32>=mean*32768.)!=(w[1] as f32>=mean*32768.)).count();
        // Energy + changing sign reject DC and static hiss, not a speaker classifier
        // or echo canceller. Echo isolation belongs to the owning session.
        let voiced=n>=80 && ac>=(self.noise*2.8).clamp(0.003,0.025)
            && crossings>=2 && crossings*100<n*44;
        if !voiced {
            let k=if ac<self.noise {0.12} else {0.025};
            self.noise=(self.noise+(ac-self.noise)*k).clamp(0.0003,0.01);
        }
        let clipped=self.clipped>=2;
        self.clipped=0;
        let frame=Frame{pcm,at,voiced,rms,peak,wave,clipped,silent:ac<0.00055,dropped:self.dropped};
        if self.tx.try_send(CaptureEvent::Frame(frame)).is_err() { self.dropped+=1; }
    }
}
impl Drop for Processor {
    fn drop(&mut self){
        let Some(at)=self.latest else {return;};
        if self.tx.is_closed(){return;}
        self.converter.finish(&mut self.converted);
        self.pending.extend(self.converted.drain(..).map(pcm16));
        if self.pending.len()>FRAME {
            let rest=self.pending.split_off(FRAME);
            let lag=Duration::from_secs_f64(rest.len() as f64/RATE as f64);
            self.emit(at.checked_sub(lag).unwrap_or(at),true);
            self.pending=rest;
        }
        self.emit(at,true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::Vad;
    fn frame(rx:&mut Receiver<CaptureEvent>)->Frame {
        match rx.try_recv().unwrap(){
            CaptureEvent::Frame(f)=>f,
            CaptureEvent::Error(e)=>panic!("{e}"),
        }
    }
    #[test]
    fn capture_emits_real_signal_and_short_tail(){
        let (tx,mut rx)=mpsc::channel(64);
        let mut proc=Processor::new(48000,2,tx);
        let data:Vec<i16>=(0..2001).flat_map(|i|{
            let x=(12000.*(i as f32*0.1).sin()) as i16;
            [x,x]
        }).collect();
        for part in data.chunks(234){proc.consume(part,Instant::now());}
        drop(proc);
        let a=frame(&mut rx);
        let b=frame(&mut rx);
        let tail=frame(&mut rx);
        assert_eq!([a.pcm.len(), b.pcm.len(),tail.pcm.len()],[320,320,27]);
        assert!(a.voiced && !a.silent && !a.clipped && a.at<=b.at && b.at<=tail.at);
        assert!(a.rms>0.22 && a.peak>0.33 && a.wave.len()==32);
        assert!(rx.try_recv().is_err());
    }
    #[test]
    fn silence_dc_clipping_and_bounded_queue_are_distinct(){
        let (tx,mut rx)=mpsc::channel(4);
        let mut proc=Processor::new(RATE,1,tx);
        proc.consume(&[0i16;FRAME],Instant::now());
        proc.consume(&[i16::MAX;FRAME],Instant::now());
        proc.consume(&[0i16;FRAME],Instant::now());
        let a=frame(&mut rx);
        let b=frame(&mut rx);
        assert!(a.silent && !a.voiced && !a.clipped);
        assert!(b.clipped && !b.voiced);
        proc.consume(&[0i16;FRAME],Instant::now());
        assert_eq!(frame(&mut rx).dropped,1);
    }
    #[test]
    fn vad_preserves_pauses_ignores_taps_and_emits_one_end_per_turn(){
        let (tx,mut rx)=mpsc::channel(64);
        let mut proc=Processor::new(RATE,1,tx);
        let speech:Vec<f32>=(0..FRAME).map(|i|0.2*(i as f32*0.15).sin()).collect();
        proc.consume(&speech,Instant::now());
        proc.consume(&[0f32;FRAME],Instant::now());
        let voice=frame(&mut rx);
        let quiet=frame(&mut rx);
        let mut vad=Vad::new(200);
        for _ in 0..3 {
            assert!(!vad.feed(&voice));
            for _ in 0..15 { assert!(!vad.feed(&quiet)); }
            assert!(!vad.speaking());
            for _ in 0..3 {assert!(!vad.feed(&voice));}
            assert!(vad.speaking());
            for _ in 0..8 {assert!(!vad.feed(&quiet));}
            assert!(!vad.feed(&voice));
            for _ in 0..9 {assert!(!vad.feed(&quiet));}
            assert!(vad.feed(&quiet));
            assert!(!vad.feed(&quiet));
        }
    }
}
