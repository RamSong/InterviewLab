use super::{dsp::Resampler,explain,select,Direction,StreamOwner};
use cpal::{traits::DeviceTrait,Device,FromSample,SampleFormat,SizedSample,Stream,StreamConfig};
use std::{
    collections::VecDeque,
    sync::{Arc,Mutex,atomic::{AtomicBool,AtomicU64,Ordering}},
    time::{Instant,Duration},
};
use tokio::sync::mpsc::{self,Receiver,Sender};

#[derive(Debug)]
pub enum PlaybackEvent {
    /// First non-silent sample written to the OS output callback (not acoustic latency).
    First(Instant),
    /// End of the final queued buffer, using the driver's local playback estimate.
    Done(Instant),
    Error(String),
}

#[derive(Default)]
struct Queue { chunks:VecDeque<Vec<f32>>, len:usize, finished:bool }
#[derive(Default)]
struct Producer { converter:Option<(u32,Resampler)>, finished:bool }
struct State {
    output_rate:u32,
    stopped:AtomicBool,
    producer:Mutex<Producer>,
    queue:Mutex<Queue>,
    underruns:AtomicU64,
}

#[derive(Clone)]
pub struct Sink(Arc<State>);
impl Sink {
    fn new(output_rate:u32)->Self{
        Self(Arc::new(State{
            output_rate,stopped:AtomicBool::new(false),
            producer:Mutex::new(Producer::default()),
            queue:Mutex::new(Queue::default()),underruns:AtomicU64::new(0),
        }))
    }
    fn stopped(&self)->bool {self.0.stopped.load(Ordering::Acquire)}
    fn stop(&self) {
        self.0.stopped.store(true,Ordering::Release);
        if let Ok(mut q)=self.0.queue.lock(){*q=Queue::default();}
    }

    /// Invoked by the WS/file producer, not the OS audio callback. No blocking
    /// network work and no unbounded buffer; never silently truncate a reply.
    pub fn push(&self,pcm:&[i16],rate:u32)->Result<(),String>{
        if self.stopped(){ return Err("本轮播放已取消。".into()); }
        if !(8000..=192000).contains(&rate){ return Err("合成音频采样率异常。".into()); }
        let mut prod=self.0.producer.lock().map_err(|_|"播放转换器不可用。")?;
        if prod.finished {return Err("本轮播放已结束。".into())}
        if pcm.is_empty(){return Ok(())}
        let target=self.0.output_rate;
        let expected=pcm.len().saturating_mul(target as usize).div_ceil(rate as usize);
        let limit=(target as usize*90).min(4_320_000);
        {
            let q=self.0.queue.lock().map_err(|_|"播放缓冲区不可用。")?;
            if q.len.saturating_add(expected)>limit || q.chunks.len()>=8192 {
                return Err("播放缓冲已满，请缩短文本或暂停后重试。".into());
            }
        }
        let mut processed=Vec::with_capacity(expected+64);
        if let Some((old,converter))=&mut prod.converter {
            if *old!=rate { converter.finish(&mut processed); prod.converter=None; }
        }
        let (_,converter)=prod.converter.get_or_insert_with(||(rate,Resampler::new(rate,target)));
        for &sample in pcm{
            converter.add(sample as f32/32768.,&mut processed);
        }
        let mut q=self.0.queue.lock().map_err(|_|"播放缓冲区不可用。")?;
        if self.stopped(){return Err("本轮播放已取消。".into());}
        if !processed.is_empty(){
            q.len+=processed.len();
            q.chunks.push_back(processed);
        }
        Ok(())
    }

    pub fn finish(&self){
        let Ok(mut prod)=self.0.producer.lock() else {return;};
        if prod.finished || self.stopped(){return;}
        prod.finished=true;
        let mut tail=Vec::new();
        if let Some((_,mut converter))=prod.converter.take(){converter.finish(&mut tail);}
        if let Ok(mut q)=self.0.queue.lock(){
            if self.stopped(){return;}
            if !tail.is_empty(){q.len+=tail.len();q.chunks.push_back(tail);}
            q.finished=true;
        }
    }
}

pub struct Player {
    pub rx:Receiver<PlaybackEvent>,
    sink:Sink,
    owner:StreamOwner,
}
impl Player {
    pub fn sink(&self)->Sink{self.sink.clone()}
    pub fn push(&self,pcm:&[i16],rate:u32)->Result<(),String>{self.sink.push(pcm,rate)}
    pub fn finish(&self){self.sink.finish();}
    pub fn underruns(&self)->u64{ self.sink.0.underruns.load(Ordering::Relaxed) }
    pub fn stop(&mut self){
        // All old WS callbacks hold revoked handles to this queue, not the next player's.
        self.sink.stop();
        self.owner.stop();
    }
}
impl Drop for Player {fn drop(&mut self){self.stop();}}

pub fn player(id:&str)->Result<Player,String>{
    let id=id.to_owned();
    let (tx,rx)=mpsc::channel(8);
    let (owner,sink)=StreamOwner::open(Direction::Output,move||{
        let (device,format)=select(&id,Direction::Output)?;
        let cfg=format.config();
        let sink=Sink::new(cfg.sample_rate.0);
        let stream=match format.sample_format(){
            SampleFormat::F32=>output::<f32>(&device,&cfg,sink.clone(),tx),
            SampleFormat::I16=>output::<i16>(&device,&cfg,sink.clone(),tx),
            SampleFormat::U8=>output::<u8>(&device,&cfg,sink.clone(),tx),
            SampleFormat::I32=>output::<i32>(&device,&cfg,sink.clone(),tx),
            SampleFormat::I64=>output::<i64>(&device,&cfg,sink.clone(),tx),
            other=>Err(format!("播放设备默认格式 {other} 不受支持。请在系统里选择 PCM16 或浮点格式。")),
        }?;
        Ok((stream,sink))
    })?;
    Ok(Player{rx,sink,owner})
}

fn output<T:SizedSample+FromSample<f32>>(device:&Device,cfg:&StreamConfig,sink:Sink,tx:Sender<PlaybackEvent>)->Result<Stream,String>{
    let mut render=Render::new(sink.clone(),tx.clone(),cfg.channels as usize);
    device.build_output_stream(cfg,move |data:&mut [T],info|{
        let stamp=info.timestamp();
        let latency=stamp.playback.duration_since(&stamp.callback)
            .filter(|lag| *lag<=Duration::from_secs(1)).unwrap_or_default();
        render.fill(data,Instant::now(),latency);
    },move |e|{
        sink.0.stopped.store(true,Ordering::Release);
        let _=tx.try_send(PlaybackEvent::Error(explain(Direction::Output,e)));
    },None).map_err(|e|explain(Direction::Output,e))
}

struct Render {
    sink:Sink,tx:Sender<PlaybackEvent>,channels:usize,
    chunk:Vec<f32>,index:usize,first:bool,starved:bool,closed:bool,
    drain_after:Option<Instant>,
}
impl Render {
    fn new(sink:Sink,tx:Sender<PlaybackEvent>,channels:usize)->Self{
        Self {sink,tx,channels,chunk:Vec::new(),index:0,first:false,starved:false,closed:false,drain_after:None}
    }
    /// The real-time consumer never waits for producer work. If no data is
    /// available, write true hardware silence (including unsigned formats).
    fn fill<T:SizedSample+FromSample<f32>>(&mut self,out:&mut [T],now:Instant,latency:Duration){
        out.fill(T::from_sample(0.));
        if self.closed || self.sink.stopped(){return;}
        let rate=self.sink.0.output_rate as f64;
        let mut filled=0usize;
        let mut ended=false;
        let frame_count=out.len()/self.channels;
        while filled<frame_count && !self.sink.stopped(){
            if self.index>=self.chunk.len(){
                let Ok(mut queue)=self.sink.0.queue.try_lock() else {break;};
                if let Some(next)=queue.chunks.pop_front(){
                    queue.len-=next.len();self.chunk=next;self.index=0;
                } else {ended=queue.finished;break;}
            }
            let take=(frame_count-filled).min(self.chunk.len()-self.index);
            let start=filled*self.channels;
            let end=(filled+take)*self.channels;
            for (&s,frame) in self.chunk[self.index..self.index+take].iter().zip(
                out[start..end].chunks_exact_mut(self.channels)
            ){
                frame.fill(T::from_sample(s.clamp(-1.,32767./32768.)));
                if !self.first && s.abs()>=0.5/32768. {
                    self.first=true;
                    let _=self.tx.try_send(PlaybackEvent::First(Instant::now()));
                }
            }
            self.index+=take;
            filled+=take;
        }
        if self.sink.stopped(){out.fill(T::from_sample(0.));return;}
        if filled>0 {
            self.starved=false;
            self.drain_after=Some(now+latency+Duration::from_secs_f64(filled as f64/rate));
        }
        if ended {
            if self.drain_after.is_none_or(|deadline|now>=deadline) {
                self.closed=true;
                let event=if self.first {PlaybackEvent::Done(now)}
                    else { PlaybackEvent::Error("播放结束，但没有可听采样。请检查音频内容与格式。".into()) };
                let _=self.tx.try_send(event);
            }
        } else if filled<frame_count && self.first && !self.starved {
            self.sink.0.underruns.fetch_add(1,Ordering::Relaxed); self.starved=true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(rate:u32)->(Sink,Render,Receiver<PlaybackEvent>){
        let (tx,rx)=mpsc::channel(8);
        let sink=Sink::new(rate);
        let render=Render::new(sink.clone(),tx,2);
        (sink,render,rx)
    }
    #[test]
    fn first_is_not_a_header_or_silence_done_waits_for_the_buffer(){
        let (sink,mut render,mut rx)=setup(16000);
        let t=Instant::now();
        let mut out=[-1.0_f32;16];
        sink.push(&[0;8],16000).unwrap();
        render.fill(&mut out,t,Duration::ZERO);
        assert!(rx.try_recv().is_err());
        assert_eq!(out,[0.;16]);
        sink.push(&[8192,-8192],16000).unwrap();
        sink.finish();sink.finish();
        render.fill(&mut out,t,Duration::from_millis(5));
        assert_eq!(&out[..6],&[0.25,0.25,-0.25,-0.25,0.,0.]);
        assert!(matches!(rx.try_recv(),Ok(PlaybackEvent::First(_))));
        assert!(rx.try_recv().is_err());
        render.fill(&mut out,t+Duration::from_millis(10),Duration::ZERO);
        assert!(matches!(rx.try_recv(),Ok(PlaybackEvent::Done(_))));
        render.fill(&mut out,t+Duration::from_millis(15),Duration::ZERO);
        assert!(rx.try_recv().is_err());
        assert_eq!(sink.0.underruns.load(Ordering::Relaxed),0);
    }
    #[test]
    fn cancellation_revokes_even_copied_sinks_and_clears_pending_pcm(){
        let (sink,mut render,mut rx)=setup(48000);
        let delayed=sink.clone();
        sink.push(&[10000;512],16000).unwrap();
        sink.stop();sink.stop();
        assert!(delayed.push(&[1;128],16000).is_err());
        assert_eq!(sink.0.queue.lock().unwrap().len,0);
        let mut out=[0u8;128];
        render.fill(&mut out,Instant::now(),Duration::ZERO);
        assert!(out.iter().all(|x|*x==128));
        assert!(rx.try_recv().is_err());
    }
    #[test]
    fn underruns_count_episodes_not_empty_callbacks(){
        let (sink,mut render,_rx)=setup(16000);
        let mut out=[0i16;64];
        for _ in 0..2 {
            sink.push(&[800;4],16000).unwrap();
            for _ in 0..3 {render.fill(&mut out,Instant::now(),Duration::ZERO);}
        }
        assert_eq!(sink.0.underruns.load(Ordering::Relaxed),2);
    }
    #[test]
    fn silent_and_malformed_audio_are_not_reported_as_success(){
        let (sink,mut render,mut rx)=setup(16000);
        assert!(sink.push(&[1;3],0).is_err());
        sink.push(&[0;3],16000).unwrap();sink.finish();
        let t=Instant::now();
        let mut out=[0i16;64];
        render.fill(&mut out,t,Duration::ZERO);
        render.fill(&mut out,t+Duration::from_millis(2),Duration::ZERO);
        assert!(matches!(rx.try_recv(),Ok(PlaybackEvent::Error(_))));
        assert!(sink.push(&[1],16000).is_err());
    }
}
