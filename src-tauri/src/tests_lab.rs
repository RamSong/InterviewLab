use crate::{
    audio,
    core::{self, emit},
    gateway,
    settings::{self, strval},
    tencent,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

type Sounds = Arc<Mutex<HashMap<String, (Vec<i16>, u32)>>>;
fn result(app: &AppHandle, id: &str, status: &str, detail: Value, ms: Option<u64>) {
    emit(
        app,
        "test",
        json!({"id":id,"status":status,"detail":detail,"ms":ms}),
    );
}
pub async fn run(
    app: AppHandle,
    cfg: Value,
    payload: Value,
    sample: Vec<i16>,
    sounds: Sounds,
    cancel: CancellationToken,
) {
    let ids = payload["ids"].as_array().cloned().unwrap_or_default();
    let ids = ids.iter().filter_map(Value::as_str).filter(|x| {
        [
            "file",
            "translate",
            "flash",
            "async",
            "realtime",
            "sentence",
            "tts_basic",
            "tts_large",
            "tts_natural",
            "model",
        ]
        .contains(x)
    });
    let mut seen = std::collections::HashSet::new();
    for id in ids.take(10) {
        if !seen.insert(id) {
            continue;
        }
        if cancel.is_cancelled() {
            result(&app, id, "cancelled", json!("用户取消；未启动该项"), None);
            continue;
        }
        let started = Instant::now();
        let scope = match id {
            "translate" => "translate",
            "tts_basic" | "tts_large" | "tts_natural" => "tts",
            _ => "asr",
        };
        let transport = match strval(&payload, "transport") {
            "ws" => "ws",
            "ws2" | "wsv2" => "wsv2",
            _ => "http",
        };
        let wants_app = matches!(id, "translate" | "flash" | "realtime")
            || (scope == "tts" && transport != "http");
        if (id == "model" && !gateway::configured(&cfg))
            || (id != "model" && !settings::configured(&cfg, scope, wants_app))
        {
            result(
                &app,
                id,
                "unconfigured",
                json!(if wants_app {
                    "缺少有效 AppID 或同一账号的密钥"
                } else {
                    "缺少本项所需配置"
                }),
                None,
            );
            continue;
        }
        if matches!(id, "file" | "translate" | "flash" | "realtime" | "sentence")
            && sample.is_empty()
            && !(id == "file" && !strval(&payload, "file_url").is_empty())
        {
            result(
                &app,
                id,
                "skipped",
                json!("没有样本。先录约 3 秒或导入本地 WAV。"),
                None,
            );
            continue;
        }
        if sample.len() > 60 * 16000
            && matches!(id, "file" | "translate" | "flash" | "realtime" | "sentence")
        {
            result(
                &app,
                id,
                "skipped",
                json!("全测样本上限为 60 秒；建议约 3 秒。"),
                None,
            );
            continue;
        }
        result(&app, id, "running", json!("正在请求"), None);
        let mut opt = core::options(&cfg);
        for key in [
            "file_url",
            "async_confirm",
            "input_device",
            "output_device",
            "callback_body",
            "checksum",
            "task_id",
            "voice_type",
        ] {
            if let Some(v) = payload.get(key) {
                opt[key] = v.clone();
            }
        }
        let id_event = id.to_owned();
        let a = app.clone();
        let observe = cancel.clone();
        let ev: tencent::Events = Arc::new(move |kind, v| {
            if !observe.is_cancelled() || kind == "asr.close_failed" {
                emit(
                    &a,
                    "test_event",
                    json!({"id":id_event,"name":kind,"ms":started.elapsed().as_millis() as u64,"requestId":v["requestId"],"route":v["route"],"text":v["text"],"translation":v["translation"],"taskId":v["taskId"],"status":v["status"],"detail":v["detail"]}),
                );
            }
        });
        let test = async {
            if id == "model" {
                let prompt = strval(&payload, "prompt");
                let prompt = if prompt.is_empty() {
                    "请只回复：语音测试成功。"
                } else {
                    prompt
                };
                if prompt.chars().count() > 200 {
                    return Err("模型测试输入最多 200 字".into());
                }
                let c = cfg.clone();
                let n = core::net(&c);
                let text = gateway::stream(
                    &n,
                    &c,
                    vec![json!({"role":"user","content":prompt})],
                    |k, v| ev(k, v),
                    |_| {},
                )
                .await?;
                return Ok(json!({"text":text,"detail":"实际返回可见文字"}));
            }
            let tx = core::tx(&cfg, scope);
            if scope == "tts" {
                let d = match id {
                    "tts_basic" => 101001,
                    "tts_large" => 501004,
                    _ => 502001,
                };
                let voice = if id == "tts_natural"
                    || payload["ids"].as_array().is_some_and(|ids| ids.len() == 1)
                {
                    payload["voice_type"].as_u64().unwrap_or(d)
                } else {
                    d
                };
                let voice = match (id, voice) {
                    ("tts_basic", 0..=109999)
                    | ("tts_large", 501000..=501999)
                    | ("tts_natural", 502000..=502999)
                    | ("tts_natural", 402000..=402999) => voice,
                    _ => return Err("输入的 VoiceType 不属于所选音色档，未调用服务".into()),
                };
                opt["voice_type"] = json!(voice);
                opt["voiceType"] = json!(voice);
                let text = payload["text"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("你好，这是语音测试。");
                if text.chars().count() > 150 {
                    return Err("测试文本不能超过 150 字".into());
                }
                let (s, r) = mpsc::channel(1);
                s.send(text.to_owned())
                    .await
                    .map_err(|_| "合成输入未接收")?;
                drop(s);
                let received = Arc::new(Mutex::new((Vec::<i16>::new(), 16000)));
                let slot = received.clone();
                let pcm: tencent::Audio = Arc::new(move |p, rate| {
                    if let Ok(mut x) = slot.lock() {
                        if x.0.len() + p.len() < 32_000 * 90 {
                            x.0.extend(p);
                            x.1 = rate;
                        }
                    }
                });
                let mut output = tx.synthesize(transport, r, &opt, pcm, ev).await?;
                let audio = received.lock().map_err(|_| "无法读取收到的音频")?.clone();
                if audio.0.is_empty() || !audio.0.iter().any(|x| x.unsigned_abs() > 40) {
                    return Err("云端响应未形成可解码的非静音音频".into());
                }
                let mut map = sounds.lock().map_err(|_| "不能保存本地试听样本")?;
                map.insert(id.to_string(), audio);
                output["playable"] = json!(true);
                output["transport"] = json!(transport);
                output["voiceType"] = json!(voice);
                Ok(output)
            } else {
                let (s, r) = mpsc::channel(12);
                if id == "async" {
                    drop(s);
                } else {
                    let chunk = sample.clone();
                    tokio::spawn(async move {
                        for c in chunk.chunks(3200) {
                            if s.send(c.to_vec()).await.is_err() {
                                break;
                            }
                        }
                    });
                }
                tx.recognize(id, r, &opt, ev).await
            }
        };
        let outcome = tokio::select! {_=cancel.cancelled()=>None,v=tokio::time::timeout(Duration::from_secs(110),test)=>Some(v)};
        let elapsed = Some(started.elapsed().as_millis() as u64);
        match outcome {
            None => result(
                &app,
                id,
                "cancelled",
                json!("已停止本地等待；正在尽力关闭本工具启动的流识别任务。"),
                elapsed,
            ),
            Some(Err(_)) => result(&app, id, "failed", json!("达到总超时上限"), elapsed),
            Some(Ok(Err(e))) => result(&app, id, "failed", json!(e), elapsed),
            Some(Ok(Ok(v))) => result(
                &app,
                id,
                if v["partial"] == true {
                    "partial"
                } else {
                    "passed"
                },
                v,
                elapsed,
            ),
        }
    }
    if cancel.is_cancelled() {
        tencent::close_pending().await;
    }
    emit(
        &app,
        "state",
        json!({"channel":"tests","status":"tests_done"}),
    );
}
pub async fn local(
    app: AppHandle,
    cfg: Value,
    payload: Value,
    cancel: CancellationToken,
    sample: Arc<Mutex<Vec<i16>>>,
    record: bool,
) -> Result<(), String> {
    let begin = Instant::now();
    let device = payload["input_device"]
        .as_str()
        .unwrap_or(strval(&cfg, "input_device"));
    let mut capture = audio::capture(device)?;
    let mut monitor = if payload["monitor"] == true {
        Some(audio::player(
            payload["output_device"]
                .as_str()
                .unwrap_or(strval(&cfg, "output_device")),
        )?)
    } else {
        None
    };
    let mut data = Vec::new();
    let mut count = 0u32;
    let mut signal = false;
    let mut clipped = false;
    let secs = if record {
        3
    } else {
        payload["seconds"].as_u64().unwrap_or(45).clamp(1, 60)
    };
    let sleep = tokio::time::sleep(Duration::from_secs(secs));
    tokio::pin!(sleep);
    result(
        &app,
        "local",
        "running",
        json!("输出独立于本地输入；数据不上云"),
        None,
    );
    loop {
        let frame =
            tokio::select! {_=cancel.cancelled()=>break,_=&mut sleep=>break,f=capture.rx.recv()=>f};
        let f = match frame {
            Some(audio::CaptureEvent::Frame(f)) => f,
            Some(audio::CaptureEvent::Error(e)) => return Err(e),
            None => return Err("设备未继续送入采样".into()),
        };
        count += 1;
        signal |= !f.silent;
        clipped |= f.clipped;
        if record {
            data.extend_from_slice(&f.pcm);
        }
        if let Some(p) = &mut monitor {
            p.push(&f.pcm, 16000)?;
        }
        if count % 3 == 1 {
            emit(
                &app,
                "wave",
                json!({"wave":f.wave,"rms":f.rms,"peak":f.peak,"silent":f.silent,"clipped":f.clipped,"dropped":f.dropped,"durationMs":begin.elapsed().as_millis()}),
            );
        }
    }
    capture.stop();
    if cancel.is_cancelled() {
        result(&app, "local", "cancelled", json!("已释放采集设备"), None);
        return Ok(());
    }
    if record && signal {
        if let Ok(mut s) = sample.lock() {
            *s = data;
        }
        emit(
            &app,
            "state",
            json!({"channel":"sample","status":"ready","seconds":3}),
        );
    }
    let status = if count == 0 {
        "failed"
    } else if !signal || clipped {
        "partial"
    } else {
        "passed"
    };
    result(
        &app,
        "local",
        status,
        json!(if count == 0 {
            "未收到采集帧"
        } else if clipped {
            "采集有削波，请降低输入增益"
        } else if !signal {
            "有有效采集帧，但检测期间信号静音"
        } else {
            "收到非静音采样"
        }),
        Some(begin.elapsed().as_millis() as u64),
    );
    Ok(())
}
pub async fn play(
    cfg: &Value,
    sound: Vec<i16>,
    rate: u32,
    cancel: CancellationToken,
) -> Result<(), String> {
    if sound.is_empty() {
        return Err("暂无本地音频".into());
    }
    let mut p = audio::player(strval(cfg, "output_device"))?;
    let base = Instant::now();
    for (i, ch) in sound.chunks((rate as usize / 5).max(1)).enumerate() {
        let next = base + Duration::from_millis(i as u64 * 200);
        tokio::select! {_=cancel.cancelled()=>return Ok(()),_=tokio::time::sleep_until(next.into())=>{}}
        p.push(ch, rate)?;
    }
    p.finish();
    loop {
        let x = tokio::select! {_=cancel.cancelled()=>return Ok(()),x=tokio::time::timeout(Duration::from_secs(5),p.rx.recv())=>x.map_err(|_|"播放设备没有按时返回完成状态")?};
        match x {
            Some(audio::PlaybackEvent::Done(_)) => return Ok(()),
            Some(audio::PlaybackEvent::Error(e)) => return Err(e),
            Some(audio::PlaybackEvent::First(_)) => {}
            None => return Err("播放设备提前关闭".into()),
        }
    }
}
