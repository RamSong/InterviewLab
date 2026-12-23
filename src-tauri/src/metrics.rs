use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{AppHandle, Emitter};
#[derive(Clone)]
pub struct Trace {
    app: AppHandle,
    pub id: String,
    start: Instant,
    pub connection: String,
    points: Arc<Mutex<BTreeMap<String, u64>>>,
    group: Arc<Mutex<Value>>,
}
fn values(p: &BTreeMap<String, u64>) -> Value {
    let d = |a: &str, b: &str| p.get(b).zip(p.get(a)).and_then(|(b, a)| b.checked_sub(*a));
    let (stop, label) = if p.contains_key("human_end") {
        ("human_end", "最后人声帧")
    } else if p.contains_key("released") {
        ("released", "松手起算")
    } else {
        ("utterance", "断句确认起算")
    };
    json!({
        "stop_to_sound":d(stop,"player_first"),"asr_final":d(stop,"asr_final"),
        "model_first":d("model_req","model_first"),"tts_first":d("tts_send","tts_audio"),
        "mic_start":d("mic_open","mic_first"),"asr_connect":d("asr_connect","asr_upgrade"),
        "asr_ready":d("asr_upgrade","asr_ready"),"asr_first":d("asr_audio","asr_first"),
        "model_headers":d("model_req","model_headers"),"model_event":d("model_req","model_event"),
        "model_done":d("model_req","model_done"),"tts_connect":d("tts_connect","tts_upgrade"),
        "tts_ready":d("tts_upgrade","tts_ready"),"tts_queue":d("model_first","tts_send"),
        "local_play":d("tts_audio","player_first"),"ptt_to_sound":d("released","player_first"),
        "send_to_sound":d("submit","player_first"),"send_to_first":d("submit","model_first"),
        "vad_wait":d("human_end","utterance"),"start_basis":if p.contains_key(stop){Some(label)}else{None}
    })
}
impl Trace {
    pub fn new(app: AppHandle, id: String, group: Value) -> Self {
        Self {
            app,
            id,
            start: Instant::now(),
            connection: uuid::Uuid::new_v4().to_string(),
            points: Default::default(),
            group: Arc::new(Mutex::new(group)),
        }
    }
    pub fn event(&self, kind: &str, mut v: Value) {
        v["type"] = json!(kind);
        v["roundId"] = json!(self.id);
        let _ = self.app.emit("lab", v);
    }
    pub fn at(&self, name: &str, at: Instant, extra: Value) {
        let ms = at.saturating_duration_since(self.start).as_millis() as u64;
        if let Ok(mut p) = self.points.lock() {
            if name == "human_end" {
                p.insert(name.into(), ms);
            } else if p.contains_key(name) {
                return;
            } else {
                p.insert(name.into(), ms);
            }
        }
        if let Some(route) = extra["route"].as_str() {
            if let Ok(mut group) = self.group.lock() {
                group["route"] = json!(route);
                let channel = name.split('_').next().unwrap_or("");
                group["routes"][channel] = json!(route);
            }
        }
        if name != "human_end" {
            self.event("phase",json!({"name":name,"ms":ms,"connectionId":format!("{}:{}",self.connection,name.split('_').next().unwrap_or("local")),"tokens":extra["tokens"],"characters":extra["characters"],"http":extra["http"],"requestId":extra["requestId"],"route":extra["route"],"streaming":extra["streaming"]}));
        }
    }
    pub fn point(&self, name: &str, extra: Value) {
        self.at(name, Instant::now(), extra);
    }
    pub fn done(&self, status: &str) {
        if let (Ok(p), Ok(group)) = (self.points.lock(), self.group.lock()) {
            self.event(
                "round",
                json!({"metrics":values(&p),"status":status,"group":&*group,"points":&*p}),
            );
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn measured_not_summed() {
        let p = [
            ("human_end", 1000),
            ("asr_final", 1320),
            ("model_req", 1330),
            ("model_first", 1580),
            ("tts_send", 1690),
            ("tts_audio", 1820),
            ("player_first", 1860),
        ]
        .into_iter()
        .map(|(k, v)| (k.into(), v))
        .collect();
        let x = values(&p);
        assert_eq!(
            (
                x["stop_to_sound"].as_u64(),
                x["asr_final"].as_u64(),
                x["model_first"].as_u64(),
                x["tts_first"].as_u64()
            ),
            (Some(860), Some(320), Some(250), Some(130))
        );
        assert!(x["tts_connect"].is_null());
    }
}
