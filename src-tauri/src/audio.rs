//! Windows WASAPI 共享模式。只在显式请求时打开设备，不改系统默认设备、音量或权限。
//! CPAL 的 Stream 可能不是 Send：整个生命周期都放在一条短命所属线程中。
mod dsp;
mod input;
mod output;

pub use dsp::{tone, wav_decode, wav_encode, Framer, Vad};
pub use input::{capture, Capture, CaptureEvent, Frame};
pub use output::{player, PlaybackEvent, Player, Sink};

use cpal::{traits::{DeviceTrait, HostTrait, StreamTrait}, Device, SupportedStreamConfig};
use serde::Serialize;
use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    sync::mpsc as blocking,
    thread::{self, JoinHandle},
    time::Duration,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub rate: u32,
    pub channels: u16,
    pub format: String,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Devices {
    pub inputs: Vec<DeviceInfo>,
    pub outputs: Vec<DeviceInfo>,
}

#[derive(Clone, Copy)]
enum Direction { Input, Output }
impl Direction {
    fn default_device(self, host: &cpal::Host) -> Option<Device> {
        match self {
            Self::Input => host.default_input_device(),
            Self::Output => host.default_output_device(),
        }
    }
    fn label(self) -> &'static str {
        match self { Self::Input => "麦克风", Self::Output => "播放设备" }
    }
    fn config(self, device: &Device) -> Result<SupportedStreamConfig,cpal::DefaultStreamConfigError> {
        match self {
            Self::Input => device.default_input_config(),
            Self::Output => device.default_output_config(),
        }
    }
}

// 比较系统默认端点时，不把同名 USB 设备都标成默认。
#[cfg(windows)]
fn same_device(a:&Device, b:&Device)->bool {
    use cpal::platform::DeviceInner::Wasapi;
    #[allow(unreachable_patterns)]
    match (a.as_inner(),b.as_inner()) {
        (Wasapi(left),Wasapi(right)) => left==right,
        _ => false,
    }
}
#[cfg(not(windows))]
fn same_device(a:&Device,b:&Device)->bool {
    matches!((a.name(), b.name()), (Ok(a),Ok(b)) if a==b)
}

fn explain(side:Direction, reason:impl std::fmt::Display) -> String {
    let detail=reason.to_string();
    let lc=detail.to_lowercase();
    let contains=|options:&[&str]| options.iter().any(|x|lc.contains(*x));
    let action = if contains(&["0x80070005","-2147024891","access denied","access is denied","permission denied","拒绝访问","权限不足"]) {
        match side {
            Direction::Input => "权限被拒绝，请在 Windows 设置中允许桌面应用访问麦克风",
            Direction::Output => "权限被拒绝，请检查设备访问权限",
        }
    } else if contains(&["0x8889000a","device_in_use","already in use","exclusive mode","正在使用","独占"]) {
        "被占用，请关闭独占设备的应用后重试"
    } else if contains(&["0x88890004","device_invalidated","not available","no longer available","断开连接"]) {
        "已不可用，请重新连接设备后刷新列表"
    } else {
        "打开或传输失败，请检查连接、权限和系统默认格式"
    };
    format!("{}{}。原始错误：{}",side.label(), action,detail)
}

fn endpoints(host:&cpal::Host, side:Direction) -> Result<Vec<(Device, DeviceInfo)>,String> {
    let default=side.default_device(host);
    let mut names=HashMap::<String,usize>::new();
    let mut result=Vec::new();
    // input_devices() 会过滤掉配置查询失败的设备，导致权限拒绝与没插麦混淆。
    for device in host.devices().map_err(|e|explain(side,e))? {
        let (rate,channels,format,error)=match side.config(&device) {
            Ok(cfg)=>(cfg.sample_rate().0,cfg.channels(),cfg.sample_format().to_string(),None),
            Err(cpal::DefaultStreamConfigError::StreamTypeNotSupported)=>continue,
            Err(e)=>(0,0,String::new(),Some(explain(side,e))),
        };
        let name=device.name().unwrap_or_else(|_|format!("未命名{}",side.label()));
        let n=names.entry(name.clone()).or_default();
        *n+=1;
        let mut hash=DefaultHasher::new();
        name.hash(&mut hash);
        let prefix=match side { Direction::Input=>"in",Direction::Output=>"out" };
        let id=format!("{prefix}-{:016x}-{n}", hash.finish());
        let is_default=default.as_ref().is_some_and(|d|same_device(d,&device));
        let name=if *n==1 {name} else {format!("{name} ({n})")};
        result.push((device, DeviceInfo{id,name,is_default,rate,channels,format,error}));
    }
    Ok(result)
}

/// 只读枚举配置。即便枚举成功，也不代表已获采集权限或确实有信号。
pub fn devices() -> Result<Devices,String> {
    let host=cpal::default_host();
    let list=|side| endpoints(&host,side).map(|items|items.into_iter().map(|(_,info)|info).collect());
    Ok(Devices{inputs:list(Direction::Input)?, outputs:list(Direction::Output)?})
}

fn select(id:&str,side:Direction)->Result<(Device,SupportedStreamConfig),String>{
    let host=cpal::default_host();
    let device=if id.is_empty() || id=="default" {
        side.default_device(&host).ok_or_else(||format!("没有系统默认{}。请连接并启用设备。",side.label()))?
    } else {
        endpoints(&host,side)?.into_iter().find(|(_,i)|i.id==id).map(|(d,_)|d)
            .ok_or_else(||format!("所选{}已断开或更名。请刷新设备列表后重新选择。",side.label()))?
    };
    let cfg=side.config(&device).map_err(|e|explain(side,e))?;
    if !(8000..=384000).contains(&cfg.sample_rate().0) || !(1..=64).contains(&cfg.channels()) {
        return Err(format!("{}格式不可用：{} Hz / {} 声道。请修改设备格式。",side.label(),cfg.sample_rate().0,cfg.channels()))
    }
    Ok((device,cfg))
}

struct StreamOwner {
    stop: blocking::Sender<()>,
    worker: Option<JoinHandle<()>>,
}
impl StreamOwner {
    fn open<T:Send+'static>(
        side:Direction,
        build:impl FnOnce()->Result<(cpal::Stream,T),String> + Send+'static,
    )->Result<(Self,T),String>{
        let (ready,wait)=blocking::sync_channel(1);
        let (stop,quit)=blocking::channel();
        let worker=thread::Builder::new().name("voice-device".into()).spawn(move || {
            match build().and_then(|(stream,state)|{
                stream.play().map_err(|e|explain(side,e))?;
                Ok((stream,state))
            }) {
                Ok((stream,state))=>{
                    if ready.send(Ok(state)).is_ok() { let _=quit.recv(); }
                    // Drop 会通知 WASAPI 停止并等待回调结束；不从回调本身做 join。
                    drop(stream);
                }
                Err(e)=>{let _=ready.send(Err(e));}
            }
        }).map_err(|e|explain(side,e))?;
        let state=wait.recv_timeout(Duration::from_secs(8)).map_err(|e|match e {
            blocking::RecvTimeoutError::Timeout=>format!("{}启动超时。请重新插拔设备或检查驱动。",side.label()),
            blocking::RecvTimeoutError::Disconnected=>format!("{}启动失败。设备线程已退出，请检查驱动。",side.label()),
        })??;
        Ok((Self{stop,worker:Some(worker)},state))
    }
    fn stop(&mut self) {
        if let Some(worker)=self.worker.take(){
            let _=self.stop.send(());
            let _=worker.join();
        }
    }
}
impl Drop for StreamOwner {
    fn drop(&mut self){ self.stop() }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn device_errors_keep_original_details_and_do_not_guess(){
        assert!(explain(Direction::Input,"0x80070005").contains("权限被拒绝"));
        assert!(explain(Direction::Output,"0x8889000A").contains("被占用"));
        assert!(explain(Direction::Input,"0x88890004").contains("已不可用"));
        let unknown=explain(Direction::Input,"AUDCLNT_XXX");
        assert!(unknown.contains("AUDCLNT_XXX") && unknown.contains("打开或传输失败"));
    }
    #[test]
    fn session_handles_are_movable(){
        fn is_send<T:Send>(){}
        fn is_sync<T:Sync>(){}
        is_send::<Player>(); is_send::<Capture>(); is_send::<Sink>(); is_sync::<Sink>();
    }
    #[test]
    #[ignore="仅在桌面手工运行：只查询设备，不采集、不播放"]
    fn enumerate_only(){
        let d=devices().expect("设备枚举失败");
        for (side,items) in [("input",d.inputs),("output",d.outputs)]{
            println!("{side}: {}, default: {}",items.len(),items.iter().filter(|d|d.is_default).count());
            for i in items {
                println!("{} Hz / {} ch / {} / default={} / configured={}",i.rate,i.channels,i.format,i.is_default,i.error.is_none());
            }
        }
    }
}
