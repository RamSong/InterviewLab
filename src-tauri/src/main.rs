#![cfg_attr(all(not(debug_assertions), windows), windows_subsystem = "windows")]
mod audio;
mod core;
mod gateway;
mod metrics;
mod net;
mod settings;
mod tencent;
mod tests_lab;

use crate::{
    core::{emit, History},
    metrics::Trace,
    settings::strval,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct Job {
    id: String,
    kind: String,
    cancel: CancellationToken,
    end: CancellationToken,
}
#[derive(Clone)]
struct Lab {
    cfg: Arc<Mutex<Value>>,
    active: Arc<Mutex<Option<Job>>>,
    sample: Arc<Mutex<Vec<i16>>>,
    sounds: Arc<Mutex<HashMap<String, (Vec<i16>, u32)>>>,
    history: History,
    muted: Arc<AtomicBool>,
    interrupt: Arc<Mutex<CancellationToken>>,
    config_dir: PathBuf,
    import: PathBuf,
}
fn key(action: &str, payload: &Value) -> Result<String, String> {
    let text = strval(payload, "text").trim();
    if text.is_empty() {
        return Err(format!("{action}输入为空"));
    }
    if text.chars().count() > 12000 {
        return Err("单轮上限为 12000 字符".into());
    }
    Ok(text.into())
}
fn admit(lab: &Lab, kind: &str, payload: &Value) -> Result<Job, String> {
    let mut x = lab.active.lock().map_err(|_| "无法读取运行状态")?;
    if x.is_some() {
        return Err("另一项操作尚未释放设备或网络；请先停止再试".into());
    }
    let id = payload["roundId"]
        .as_str()
        .or_else(|| payload["round_id"].as_str())
        .filter(|s| s.len() < 90 && !s.contains(char::is_whitespace))
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let job = Job {
        id,
        kind: kind.into(),
        cancel: CancellationToken::new(),
        end: CancellationToken::new(),
    };
    *x = Some(job.clone());
    Ok(job)
}
fn clear(lab: &Lab, job: &Job) {
    if let Ok(mut x) = lab.active.lock() {
        if x.as_ref()
            .is_some_and(|x| x.id == job.id && x.kind == job.kind)
        {
            *x = None;
        }
    }
}
fn control(lab: &Lab, kind: Option<&str>, finish: bool) -> Result<Value, String> {
    if let Some(j) = lab
        .active
        .lock()
        .map_err(|_| "无法读取运行状态")?
        .as_ref()
        .filter(|j| kind.is_none_or(|k| k == j.kind))
    {
        if finish {
            j.end.cancel();
        } else {
            j.cancel.cancel();
        }
        Ok(json!({"roundId":j.id,"stopping":true}))
    } else {
        Ok(json!({"stopping":false}))
    }
}
fn config(lab: &Lab) -> Result<Value, String> {
    lab.cfg
        .lock()
        .map(|v| v.clone())
        .map_err(|_| "读取设置失败".into())
}
fn set_cfg(lab: &Lab, v: Value, persist: bool) -> Result<Value, String> {
    let mut x = lab.cfg.lock().map_err(|_| "读取设置失败")?;
    if persist {
        settings::save(&lab.config_dir, &v)?;
    }
    *x = v;
    Ok(settings::public(&x))
}
fn fail(app: &AppHandle, channel: &str, s: &str) {
    emit(app, "error", json!({"channel":channel,"message":s}));
}
#[tauri::command]
async fn dispatch(
    app: AppHandle,
    state: State<'_, Lab>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let lab = state.inner().clone();
    let p = payload.unwrap_or_else(|| json!({}));
    let cfg = config(&lab)?;
    match action.as_str() {
        "settings_get" => Ok(settings::public(&cfg)),
        "settings_save" => {
            let mut n = cfg;
            settings::merge(&mut n, p.get("settings").unwrap_or(&p))?;
            set_cfg(&lab, n, true)
        }
        "settings_clear" => set_cfg(&lab, settings::defaults(), true),
        "settings_import_local" => {
            let mut n = cfg;
            settings::import(&lab.import, &mut n)?;
            n["remember"] = json!(false);
            set_cfg(&lab, n, false)
        }
        "devices" => {
            serde_json::to_value(audio::devices()?).map_err(|_| "设备列表无法序列化".into())
        }
        "open_privacy" => {
            #[cfg(windows)]
            {
                std::process::Command::new("explorer.exe")
                    .arg("ms-settings:privacy-microphone")
                    .spawn()
                    .map_err(|_| "未能打开 Windows 麦克风权限")?;
            }
            Ok(json!({}))
        }
        "new_session" => {
            if lab.active.lock().map_err(|_| "读取运行状态失败")?.is_some() {
                return Err("请先停止这一轮".into());
            }
            lab.history.lock().map_err(|_| "重置会话失败")?.clear();
            Ok(json!({}))
        }
        "wav_import" => {
            let s = strval(&p, "base64");
            if s.len() > 20_000_000 {
                return Err("本地样本过大，建议导入约 3 秒 WAV".into());
            }
            let raw = STANDARD.decode(s).map_err(|_| "WAV 编码无效")?;
            let pcm = audio::wav_decode(&raw)?;
            if pcm.is_empty() || pcm.len() > 960_000 {
                return Err("仅接受非空、最长 60 秒的测试样本".into());
            }
            if !pcm.iter().any(|x| x.unsigned_abs() > 40) {
                return Err("录音为静音，不能用它验证识别".into());
            }
            let seconds = pcm.len() as f64 / 16000.0;
            *lab.sample.lock().map_err(|_| "无法保存本地样本")? = pcm;
            emit(
                &app,
                "state",
                json!({"channel":"sample","status":"ready","seconds":seconds}),
            );
            Ok(json!({"seconds":seconds}))
        }
        "app_id_lookup" => {
            if !settings::configured(&cfg, "", false) {
                return Err("请先保存腾讯云全局密钥".into());
            }
            let a = tencent::Tencent::new(settings::credentials(&cfg, ""), core::net(&cfg))
                .app_id()
                .await?;
            let mut cfg = cfg;
            cfg["app_id"] = json!(a);
            let _ = set_cfg(&lab, cfg, false)?;
            Ok(json!({"app_id":a}))
        }
        "model_list" => Ok(json!(gateway::models(&core::net(&cfg), &cfg).await?)),
        "stop" => control(&lab, None, false),
        "ptt_finish" => control(&lab, Some("ptt"), true),
        "ptt_cancel" => control(&lab, Some("ptt"), false),
        "call_stop" => control(&lab, Some("call"), false),
        "test_stop" => control(&lab, Some("tests"), false),
        "local_stop" => control(&lab, Some("local"), false),
        "call_mute" => {
            let muted = p["muted"].as_bool().unwrap_or(true);
            lab.muted.store(muted, Ordering::Release);
            if muted {
                if let Ok(i) = lab.interrupt.lock() {
                    i.cancel();
                }
            }
            emit(
                &app,
                "state",
                json!({"channel":"call","status":if muted{"muted"}else{"listening"}}),
            );
            Ok(json!({"muted":muted}))
        }
        "call_interrupt" => {
            lab.muted.store(false, Ordering::Release);
            if let Ok(i) = lab.interrupt.lock() {
                i.cancel();
            }
            emit(
                &app,
                "state",
                json!({"channel":"call","status":"interrupting"}),
            );
            Ok(json!({}))
        }
        "call_start" => {
            let job = admit(&lab, "call", &p)?;
            lab.muted.store(false, Ordering::Release);
            let id = job.id.clone();
            tauri::async_runtime::spawn(async move {
                let r = core::call(
                    app.clone(),
                    cfg,
                    lab.history.clone(),
                    job.cancel.clone(),
                    lab.muted.clone(),
                    lab.interrupt.clone(),
                )
                .await;
                if let Err(e) = r {
                    fail(&app, "call", &e);
                }
                clear(&lab, &job);
                emit(&app, "state", json!({"channel":"call","status":"closed"}));
            });
            Ok(json!({"roundId":id}))
        }
        "turn_text" | "turn_sample" | "ptt_start" => {
            let (kind, text, sample) = match action.as_str() {
                "turn_text" => {
                    if !gateway::configured(&cfg) {
                        return Err("请先设置模型 API 根地址与模型 ID；语音识别可独立测试".into());
                    }
                    ("text", Some(key("文字", &p)?), None)
                }
                "turn_sample" => {
                    let pcm = lab.sample.lock().map_err(|_| "无法读取本地样本")?.clone();
                    if pcm.is_empty() {
                        return Err("先录制或导入样本".into());
                    }
                    ("sample", None, Some(pcm))
                }
                _ => ("ptt", None, None),
            };
            let job = admit(&lab, kind, &p)?;
            let id = job.id.clone();
            let read = p["auto_read"]
                .as_bool()
                .or(cfg["auto_read"].as_bool())
                .unwrap_or(false);
            tauri::async_runtime::spawn(async move {
                let t = Trace::new(app.clone(), job.id.clone(), core::group(&cfg, kind));
                t.event("state", json!({"channel":"turn","status":"working"}));
                let r = async {
                    let prompt = if let Some(text) = text {
                        t.point("submit", json!({}));
                        text
                    } else if let Some(sample) = sample {
                        t.point("submit", json!({}));
                        core::sample_text(&cfg, sample, &t, &job.cancel).await?
                    } else {
                        core::ptt(&cfg, &t, &job.end, &job.cancel).await?
                    };
                    core::answer(&cfg, &t, &job.cancel, &lab.history, prompt, read).await
                }
                .await;
                if !job.cancel.is_cancelled() {
                    if let Err(e) = &r {
                        t.event("error", json!({"channel":"turn","message":e}));
                    }
                }
                t.done(if job.cancel.is_cancelled() {
                    "cancelled"
                } else {
                    match r {
                        Ok(true) => "success",
                        Ok(false) => "partial",
                        Err(_) => "failure",
                    }
                });
                job.cancel.cancel();
                clear(&lab, &job);
                t.event("state", json!({"channel":"turn","status":"closed"}));
            });
            Ok(json!({"roundId":id}))
        }
        "local_start" | "local_record" => {
            let job = admit(&lab, "local", &p)?;
            let record = action == "local_record";
            tauri::async_runtime::spawn(async move {
                if let Err(e) = tests_lab::local(
                    app.clone(),
                    cfg,
                    p,
                    job.cancel.clone(),
                    lab.sample.clone(),
                    record,
                )
                .await
                {
                    emit(
                        &app,
                        "test",
                        json!({"id":"local","status":"failed","detail":e}),
                    );
                }
                clear(&lab, &job);
                emit(&app, "state", json!({"channel":"local","status":"closed"}));
            });
            Ok(json!({}))
        }
        "local_play" | "local_tone" | "test_play" => {
            let (pcm, rate) = match action.as_str() {
                "local_tone" => (audio::tone(), 16000),
                "test_play" => lab
                    .sounds
                    .lock()
                    .map_err(|_| "暂时无法读取试听音频")?
                    .get(strval(&p, "id"))
                    .cloned()
                    .ok_or("该项没有通过验证的音频")?,
                _ => (
                    lab.sample.lock().map_err(|_| "无法读取本地样本")?.clone(),
                    16000,
                ),
            };
            if pcm.is_empty() {
                return Err("暂无本地音频".into());
            }
            let job = admit(&lab, "play", &p)?;
            tauri::async_runtime::spawn(async move {
                let mut cfg = cfg;
                if let Some(device) = p["output_device"].as_str() {
                    cfg["output_device"] = json!(device);
                }
                let r = tests_lab::play(&cfg, pcm, rate, job.cancel.clone()).await;
                if let Err(e) = r {
                    fail(&app, "player", &e);
                }
                clear(&lab, &job);
                emit(&app, "state", json!({"channel":"player","status":"closed"}));
            });
            Ok(json!({}))
        }
        "test_start" => {
            let job = admit(&lab, "tests", &p)?;
            let pcm = lab.sample.lock().map_err(|_| "无法读取本地样本")?.clone();
            tauri::async_runtime::spawn(async move {
                tests_lab::run(app, cfg, p, pcm, lab.sounds.clone(), job.cancel.clone()).await;
                clear(&lab, &job);
            });
            Ok(json!({}))
        }
        "callback_validate" => {
            let mut opt = core::options(&cfg);
            for name in ["task_id", "callback_body", "checksum"] {
                opt[name] = p[name].clone();
            }
            let (s, r) = tokio::sync::mpsc::channel(1);
            drop(s);
            core::tx(&cfg, "asr")
                .recognize("callback", r, &opt, Arc::new(|_, _| {}))
                .await
        }
        _ => Err("未知本机命令".into()),
    }
}
fn main() {
    let filename = "模型和腾讯云.txt";
    let mut import = std::env::current_exe()
        .ok()
        .and_then(|f| {
            f.parent().and_then(|p| {
                p.ancestors()
                    .take(7)
                    .map(|a| a.join(filename))
                    .find(|x| x.is_file())
            })
        })
        .unwrap_or_else(|| PathBuf::from(filename));
    #[cfg(debug_assertions)]
    if !import.is_file() {
        import = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join(filename);
    }
    tauri::Builder::default()
        .setup(move |app| {
            let dir = app.path().app_local_data_dir()?;
            let load = settings::load(&dir);
            let startup_error = load.as_ref().err().cloned();
            let cfg = load.unwrap_or_else(|_| settings::defaults());
            let state = Lab {
                cfg: Arc::new(Mutex::new(cfg)),
                active: Default::default(),
                sample: Default::default(),
                sounds: Default::default(),
                history: Default::default(),
                muted: Default::default(),
                interrupt: Arc::new(Mutex::new(CancellationToken::new())),
                config_dir: dir,
                import: import.clone(),
            };
            app.manage(state);
            if let Some(e) = startup_error {
                fail(app.handle(), "settings", &e);
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                let lab = w.state::<Lab>();
                let running = lab.active.lock().ok().is_some_and(|x| x.is_some());
                if running {
                    api.prevent_close();
                    let _ = control(&lab, None, false);
                    let app = w.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(28),
                            tencent::close_pending(),
                        )
                        .await;
                        app.exit(0);
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![dispatch])
        .run(tauri::generate_context!())
        .expect("无法启动语音测试台");
}
