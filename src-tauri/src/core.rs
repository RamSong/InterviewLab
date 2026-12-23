use crate::{
    audio::{self, CaptureEvent, PlaybackEvent},
    gateway,
    metrics::Trace,
    net::Net,
    settings::{self, strval},
    tencent::{self, Tencent},
};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub type History = Arc<Mutex<Vec<Value>>>;
pub fn emit(app: &AppHandle, kind: &str, mut v: Value) {
    v["type"] = json!(kind);
    let _ = app.emit("lab", v);
}
pub fn net(cfg: &Value) -> Net {
    Net::new(
        cfg["proxy"] == "system",
        cfg["timeout_s"].as_u64().unwrap_or(45),
    )
}
pub fn tx(cfg: &Value, scope: &str) -> Tencent {
    Tencent::new(settings::credentials(cfg, scope), net(cfg))
}
pub fn group(cfg: &Value, mode: &str) -> Value {
    json!({"mode":mode,"engine":cfg["engine"],"model":cfg["model"],"voice_type":cfg["voice_type"],"proxy":cfg["proxy"],"asr_mode":cfg["asr_mode"],"sample_rate":cfg["sample_rate"],"speed":cfg["speed"],"routes":{},"reused":false})
}
pub fn options(cfg: &Value) -> Value {
    let mut o = cfg.clone();
    for (a, b) in [
        ("voice_type", "voiceType"),
        ("sample_rate", "sampleRate"),
        ("async_confirm", "asyncConfirm"),
        ("task_id", "taskId"),
    ] {
        if let Some(v) = o.get(a).cloned() {
            o[b] = v
        }
    }
    o
}
pub fn events(trace: Trace, cancel: CancellationToken) -> tencent::Events {
    Arc::new(move |kind, v| {
        if cancel.is_cancelled() {
            return;
        }
        let channel = kind.split('.').next().unwrap_or("");
        let phase = match kind {
            "asr.connect" => "asr_connect",
            "asr.upgraded" => "asr_upgrade",
            "asr.ready" => "asr_ready",
            "asr.request" => "asr_audio",
            "asr.sent" => "asr_audio",
            "asr.first" => "asr_first",
            "asr.final" => "asr_final",
            "tts.connect" => "tts_connect",
            "tts.upgraded" => "tts_upgrade",
            "tts.ready" => "tts_ready",
            "tts.sent" | "tts.request" => "tts_send",
            "tts.first" => "tts_audio",
            "tts.final" => "tts_final",
            _ => "",
        };
        if !phase.is_empty() {
            trace.point(phase, v.clone());
        }
        if matches!(kind, "asr.interim" | "asr.stable") {
            trace.event(
                "transcript",
                json!({"text":v["text"],"final":false,"stable":kind=="asr.stable"}),
            );
        }
        let status = match kind.split('.').nth(1).unwrap_or("") {
            "connect" | "request" => "connecting",
            "ready" | "upgraded" => "ready",
            "sent" | "interim" | "first" => "transferring",
            "final" | "closed" => "closed",
            _ => "",
        };
        if !status.is_empty() {
            trace.event("state",json!({"channel":channel,"status":status,"route":v["route"],"requestId":v["requestId"]}));
        }
    })
}
pub fn show_wave(trace: &Trace, f: &audio::Frame, begin: Instant) {
    trace.event("wave",json!({"wave":f.wave,"rms":f.rms,"peak":f.peak,"silent":f.silent,"clipped":f.clipped,"dropped":f.dropped,"durationMs":begin.elapsed().as_millis()}));
}
async fn wav_input(wav: Vec<i16>) -> mpsc::Receiver<Vec<i16>> {
    let (tx, rx) = mpsc::channel(12);
    tokio::spawn(async move {
        for c in wav.chunks(3200) {
            if tx.send(c.to_vec()).await.is_err() {
                break;
            }
        }
    });
    rx
}
pub async fn sample_text(
    cfg: &Value,
    pcm: Vec<i16>,
    t: &Trace,
    cancel: &CancellationToken,
) -> Result<String, String> {
    let mode = asr_mode(cfg);
    if !settings::configured(cfg, "asr", mode == "realtime") {
        return Err(if mode == "realtime" {
            "实时识别需要 AppID、SecretId 和 SecretKey"
        } else {
            "请配置腾讯云识别凭据"
        }
        .into());
    }
    let tc = tx(cfg, "asr");
    let opts = options(cfg);
    let rx = wav_input(pcm).await;
    let event = events(t.clone(), cancel.clone());
    let response = tokio::select! {_=cancel.cancelled()=>return Err("已取消".into()),r=tc.recognize(mode,rx,&opts,event)=>r?};
    let text = extract(&response)?;
    t.point("asr_final", json!({"requestId":response["requestId"]}));
    t.event("transcript", json!({"text":text,"final":true}));
    Ok(text)
}
fn asr_mode(cfg: &Value) -> &'static str {
    if cfg["asr_mode"] == "sentence" {
        "sentence"
    } else {
        "realtime"
    }
}
fn extract(v: &Value) -> Result<String, String> {
    v["text"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or("没有识别出非空文字，请重试".into())
}
pub async fn ptt(
    cfg: &Value,
    t: &Trace,
    end: &CancellationToken,
    cancel: &CancellationToken,
) -> Result<String, String> {
    let mode = asr_mode(cfg);
    if !settings::configured(cfg, "asr", mode == "realtime") {
        return Err("当前识别方式所需的腾讯云凭据不完整".into());
    }
    t.point("mic_open", json!({}));
    let mut source = audio::capture(strval(cfg, "input_device"))?;
    let mut data = Vec::new();
    let mut pre = VecDeque::new();
    let mut n = 0;
    let mut upstream = None;
    let begin = Instant::now();
    let limit = tokio::time::sleep(Duration::from_secs(58));
    tokio::pin!(limit);
    loop {
        let f = tokio::select! {
            _=cancel.cancelled()=>return Err("已取消".into()),
            _=end.cancelled()=>break,
            _=&mut limit=>break,
            f=source.rx.recv()=> f,
        };
        let f = match f {
            Some(CaptureEvent::Frame(f)) => f,
            Some(CaptureEvent::Error(e)) => return Err(e),
            None => return Err("麦克风已关闭".into()),
        };
        n += 1;
        t.at("mic_first", f.at, json!({}));
        if n % 3 == 0 {
            show_wave(t, &f, begin);
        }
        if f.voiced {
            t.at("human_end", f.at, json!({}));
        }
        if mode == "sentence" {
            data.extend_from_slice(&f.pcm);
            continue;
        }
        if upstream.is_none() {
            let voiced = f.voiced;
            pre.push_back(f.pcm);
            if pre.len() > 8 {
                pre.pop_front();
            }
            if voiced {
                let (s, r) = mpsc::channel(400);
                let (tc, opt, ev) = (
                    tx(cfg, "asr"),
                    options(cfg),
                    events(t.clone(), cancel.clone()),
                );
                let cc = cancel.clone();
                let join = tokio::spawn(async move {
                    tokio::select! {_=cc.cancelled()=>Err("已取消".into()),v=tc.recognize("realtime",r,&opt,ev)=>v}
                });
                for f in pre.drain(..) {
                    let _ = s.try_send(f);
                }
                upstream = Some((s, join));
            }
        } else if let Some((s, j)) = &upstream {
            if !j.is_finished() && s.try_send(f.pcm).is_err() {
                return Err("实时识别缓冲超过上限，已停止".into());
            }
        }
    }
    t.point("released", json!({}));
    source.stop();
    while let Ok(CaptureEvent::Frame(f)) = source.rx.try_recv() {
        if f.voiced {
            t.at("human_end", f.at, json!({}));
        }
        if mode == "sentence" {
            data.extend_from_slice(&f.pcm);
        } else if let Some((s, _)) = &upstream {
            let _ = s.try_send(f.pcm);
        }
    }
    drop(source);
    t.event("state", json!({"channel":"microphone","status":"closed"}));
    if let Some((s, j)) = upstream {
        drop(s);
        let response = tokio::select! {_=cancel.cancelled()=>return Err("已取消".into()),r=j=>r.map_err(|_|"实时识别工作已意外结束")??};
        let text = extract(&response)?;
        t.point("asr_final", json!({"requestId":response["requestId"]}));
        t.event("transcript", json!({"text":text,"final":true}));
        Ok(text)
    } else if mode == "sentence" && data.iter().any(|&v| v.unsigned_abs() > 100) {
        sample_text(cfg, data, t, cancel).await
    } else {
        Err("未检测到有效麦克风信号，请重试".into())
    }
}

pub async fn answer(
    cfg: &Value,
    t: &Trace,
    cancel: &CancellationToken,
    history: &History,
    prompt: String,
    read: bool,
) -> Result<bool, String> {
    if !gateway::configured(cfg) {
        t.event("state", json!({"channel":"model","status":"unconfigured"}));
        return Ok(true);
    }
    let own_cancel = cancel.child_token();
    let _answer_guard = own_cancel.clone().drop_guard();
    let cancel = &own_cancel;
    let mut messages = history.lock().map_err(|_| "无法读取本地会话")?.clone();
    messages.push(json!({"role":"user","content":prompt}));
    let mut player = None;
    let mut text_tx = None;
    let mut synth = None;
    let read_requested = read && settings::configured(cfg, "tts", true);
    if read && !read_requested {
        t.event(
            "error",
            json!({"channel":"tts","message":"流式播报需要腾讯云 AppID 和密钥；文字仍保留"}),
        );
    }
    if read_requested {
        match audio::player(strval(cfg, "output_device")) {
            Ok(p) => {
                let (s, r) = mpsc::channel::<String>(256);
                let (tc, opt, ev) = (
                    tx(cfg, "tts"),
                    options(cfg),
                    events(t.clone(), cancel.clone()),
                );
                let cc = cancel.clone();
                let sink = p.sink();
                let finish_sink = sink.clone();
                let error = Arc::new(Mutex::new(None));
                let sink_err = error.clone();
                let sink_cancel = cancel.clone();
                let audio: tencent::Audio = Arc::new(move |data, rate| {
                    if !sink_cancel.is_cancelled() {
                        if let Err(e) = sink.push(&data, rate) {
                            if let Ok(mut x) = sink_err.lock() {
                                *x = Some(e);
                            }
                        }
                    }
                });
                let handle = tokio::spawn(async move {
                    let r = tokio::select! {_=cc.cancelled()=>Err("已取消".into()),r=tc.synthesize("wsv2",r,&opt,audio,ev)=>r};
                    finish_sink.finish();
                    if let Some(e) = error.lock().ok().and_then(|x| x.clone()) {
                        return Err(e);
                    }
                    r
                });
                player = Some(p);
                text_tx = Some(s);
                synth = Some(handle);
            }
            Err(e) => t.event("error", json!({"channel":"player","message":e})),
        }
    }
    let mut player_rx = player.as_mut().map(|p| &mut p.rx);
    let nn = net(cfg);
    let mut pending = String::new();
    let mut enqueue_failed = false;
    let visibility = t.clone();
    let mut playback_done = false;
    let mut audio_started = false;
    let mut tts_completed = false;
    let outcome = {
        let model = gateway::stream(
            &nn,
            cfg,
            messages,
            |name, extra| {
                if !cancel.is_cancelled() {
                    t.point(name, extra.clone());
                    if name == "model_req" {
                        t.event(
                            "state",
                            json!({"channel":"model","status":"connecting","route":extra["route"]}),
                        );
                    }
                    if name == "model_first" {
                        t.event("state", json!({"channel":"model","status":"transferring"}));
                    }
                }
            },
            |delta| {
                if cancel.is_cancelled() {
                    return;
                }
                visibility.event("model", json!({"delta":delta}));
                if let Some(s) = &text_tx {
                    for c in delta.chars() {
                        pending.push(c);
                        if ("。！？；，.!?;，\n".contains(c) && pending.chars().count() >= 4)
                            || pending.chars().count() >= 72
                        {
                            if !pending.trim().is_empty()
                                && s.try_send(std::mem::take(&mut pending)).is_err()
                            {
                                enqueue_failed = true
                            }
                        }
                    }
                }
            },
        );
        tokio::pin!(model);
        loop {
            tokio::select! {
                _=cancel.cancelled()=>return Err("已取消".into()),
                r=&mut model=>break r,
                event=async{match player_rx.as_deref_mut(){Some(rx)=>rx.recv().await,None=>std::future::pending().await}}=>{
                    match event{
                        Some(PlaybackEvent::First(at))=>{audio_started=true;t.at("player_first",at,json!({}));t.event("state",json!({"channel":"player","status":"transferring"}));}
                        Some(PlaybackEvent::Done(at))=>{t.at("player_done",at,json!({}));playback_done=true;player_rx=None;}
                        Some(PlaybackEvent::Error(e))=>{t.event("error",json!({"channel":"player","message":e}));player_rx=None;}
                        None=>{player_rx=None;}
                    }
                }
            }
        }
    };
    if !cancel.is_cancelled() {
        t.event("state", json!({"channel":"model","status":"closed"}));
    }
    let text = outcome?;
    t.event("model", json!({"text":text,"done":true}));
    if !cancel.is_cancelled() {
        if let Ok(mut h) = history.lock() {
            h.push(json!({"role":"user","content":prompt}));
            h.push(json!({"role":"assistant","content":text}));
            let extra = h.len().saturating_sub(20);
            if extra > 0 {
                h.drain(..extra);
            }
        }
    }
    if let Some(s) = text_tx.take() {
        if !pending.trim().is_empty() && s.try_send(pending).is_err() {
            enqueue_failed = true
        }
    }
    if enqueue_failed {
        t.event(
            "error",
            json!({"channel":"tts","message":"播报输入队列未接收全部文字"}),
        );
    }
    if let Some(j) = synth {
        let mut j = j;
        let mut synth_done = false;
        let wait = tokio::time::sleep(Duration::from_secs(80));
        tokio::pin!(wait);
        while !synth_done || (!playback_done && player_rx.is_some()) {
            tokio::select! {
                _=cancel.cancelled()=>return Err("已取消".into()),
                _=&mut wait=>{j.abort();t.event("error",json!({"channel":"tts","message":"播放未在限定时间内完成"}));break;}
                r=&mut j, if !synth_done=>{
                    synth_done=true;
                    match r{Ok(Ok(_))=>{tts_completed=true;},Ok(Err(e))=>t.event("error",json!({"channel":"tts","message":e})),Err(_)=>t.event("error",json!({"channel":"tts","message":"合成工作提前停止"}))}
                }
                event=async{match player_rx.as_deref_mut(){Some(rx)=>rx.recv().await,None=>std::future::pending().await}}=>{
                    match event{
                        Some(PlaybackEvent::First(at))=>{audio_started=true;t.at("player_first",at,json!({}));},
                        Some(PlaybackEvent::Done(at))=>{t.at("player_done",at,json!({}));playback_done=true;}
                        Some(PlaybackEvent::Error(e))=>{t.event("error",json!({"channel":"player","message":e}));player_rx=None;}
                        None=>player_rx=None,
                    }
                }
            }
        }
        t.event("state",json!({"channel":"player","status":"closed","underruns":player.as_ref().map(|p|p.underruns())}));
    }
    Ok(!read || (tts_completed && audio_started && playback_done && !enqueue_failed))
}
pub async fn call(
    app: AppHandle,
    cfg: Value,
    history: History,
    session: CancellationToken,
    mute: Arc<AtomicBool>,
    interrupt: Arc<Mutex<CancellationToken>>,
) -> Result<(), String> {
    if !settings::configured(&cfg, "asr", asr_mode(&cfg) == "realtime") {
        return Err("请先补齐当前识别方式的腾讯云凭据".into());
    }
    emit(
        &app,
        "state",
        json!({"channel":"call","status":"connecting"}),
    );
    let mut mic = audio::capture(strval(&cfg, "input_device"))?;
    let session_id = uuid::Uuid::new_v4().to_string();
    let mut pre = VecDeque::<Vec<i16>>::new();
    let first = Instant::now();
    let mut frames = 0u64;
    let mut attack = 0u8;
    let mut replay = VecDeque::<audio::Frame>::new();
    emit(
        &app,
        "state",
        json!({"channel":"call","status":"listening","sessionId":session_id}),
    );
    loop {
        let frame = if let Some(f) = replay.pop_front() {
            Some(CaptureEvent::Frame(f))
        } else {
            tokio::select! {_=session.cancelled()=>break,x=mic.rx.recv()=>x}
        };
        let frame = match frame {
            Some(CaptureEvent::Frame(f)) => f,
            Some(CaptureEvent::Error(e)) => return Err(e),
            None => return Err("麦克风停止".into()),
        };
        frames += 1;
        if frames % 3 == 0 {
            emit(
                &app,
                "wave",
                json!({"wave":frame.wave,"rms":frame.rms,"peak":frame.peak,"durationMs":first.elapsed().as_millis()}),
            );
        }
        if mute.load(Ordering::Acquire) {
            pre.clear();
            attack = 0;
            continue;
        }
        pre.push_back(frame.pcm);
        if pre.len() > 8 {
            pre.pop_front();
        }
        attack = if frame.voiced {
            attack.saturating_add(1)
        } else {
            0
        };
        if attack < 3 {
            continue;
        }
        attack = 0;
        let round = session.child_token();
        if let Ok(mut i) = interrupt.lock() {
            *i = round.clone();
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut g = group(&cfg, "call");
        g["session_id"] = json!(session_id);
        let t = Trace::new(app.clone(), id, g);
        t.event("state", json!({"channel":"call","status":"speaking"}));
        t.at("human_end", frame.at, json!({}));
        let (s, r) = mpsc::channel(400);
        let (tc, opt, ev) = (
            tx(&cfg, "asr"),
            options(&cfg),
            events(t.clone(), round.clone()),
        );
        let cc = round.clone();
        let mode = asr_mode(&cfg);
        let asr = tokio::spawn(async move {
            tokio::select! {_=cc.cancelled()=>Err("已取消".into()),r=tc.recognize(mode,r,&opt,ev)=>r}
        });
        for c in pre.drain(..) {
            let _ = s.try_send(c);
        }
        let utterance_start = Instant::now();
        let mut silent = 0u64;
        loop {
            let e = if let Some(f) = replay.pop_front() {
                Some(CaptureEvent::Frame(f))
            } else {
                tokio::select! {_=round.cancelled()=>break,f=mic.rx.recv()=>f}
            };
            let f = match e {
                Some(CaptureEvent::Frame(f)) => f,
                _ => break,
            };
            if mute.load(Ordering::Acquire) {
                round.cancel();
                break;
            }
            if f.voiced {
                silent = 0;
                t.at("human_end", f.at, json!({}));
            } else {
                silent += 20;
            }
            frames += 1;
            if frames % 3 == 0 {
                show_wave(&t, &f, first);
            }
            if asr.is_finished()
                || s.try_send(f.pcm).is_err()
                || silent >= cfg["silence_ms"].as_u64().unwrap_or(650).clamp(250, 2500)
                || utterance_start.elapsed() >= Duration::from_secs(55)
            {
                break;
            }
        }
        t.point("utterance", json!({}));
        drop(s);
        let result = tokio::select! {_=round.cancelled()=>Err("已取消".into()),r=asr=>match r{Ok(v)=>v,Err(_)=>Err("识别任务已停止".into())}};
        if !round.is_cancelled() {
            let result = match result.and_then(|v| extract(&v)) {
                Ok(text) => {
                    t.point("asr_final", json!({}));
                    t.event("transcript", json!({"text":text,"final":true}));
                    t.event("state", json!({"channel":"call","status":"replying"}));
                    let reply = answer(&cfg, &t, &round, &history, text, true);
                    tokio::pin!(reply);
                    let mut detect = VecDeque::<audio::Frame>::new();
                    let mut hits = 0u8;
                    loop {
                        let auto = cfg["auto_interrupt"] == true && !mute.load(Ordering::Acquire);
                        tokio::select! {
                            r=&mut reply=>break r,
                            _=round.cancelled()=>break Err("已取消".into()),
                            f=mic.rx.recv(), if auto=>{
                                let Some(CaptureEvent::Frame(f))=f else{round.cancel();break Err("麦克风已断开".into())};
                                hits=if f.voiced{hits.saturating_add(1)}else{0};
                                detect.push_back(f);
                                if detect.len()>9{detect.pop_front();}
                                if hits>=5 {
                                    replay.append(&mut detect);
                                    round.cancel();
                                    t.event("state",json!({"channel":"call","status":"interrupting"}));
                                    break Err("耳机模式下检测到打断".into())
                                }
                            }
                        }
                    }
                }
                Err(e) => Err(e),
            };
            if !round.is_cancelled() {
                if let Err(e) = &result {
                    t.event("error", json!({"message":e}));
                }
                t.done(match result {
                    Ok(true) => "success",
                    Ok(false) => "partial",
                    Err(_) => "failure",
                });
            } else {
                t.done("cancelled");
            }
        } else {
            t.done("cancelled");
        }
        round.cancel();
        if replay.is_empty() {
            while mic.rx.try_recv().is_ok() {}
        }
        emit(
            &app,
            "state",
            json!({"channel":"call","status":if mute.load(Ordering::Acquire){"muted"}else{"listening"}}),
        );
    }
    Ok(())
}
