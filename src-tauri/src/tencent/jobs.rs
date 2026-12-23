//! Uploads, file polling and cancellation-safe, owned async speech streams.
use super::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
};
use tokio::{sync::oneshot, time::sleep};
use tokio_util::sync::CancellationToken;
use url::{Host, Url};

const MB: usize = 1024 * 1024;

fn public_url(raw: &str, stream: bool) -> Result<(), String> {
    let u = Url::parse(raw).map_err(|_| "地址格式无效，请核对协议和主机名")?;
    let supported =
        matches!(u.scheme(), "http" | "https") || (stream && matches!(u.scheme(), "rtmp" | "rtsp"));
    if !supported || !u.username().is_empty() || u.password().is_some() || u.fragment().is_some() {
        return Err("请使用受支持的公网地址，不要在主机名前嵌入账号、密码或片段".into());
    }
    if stream && (u.path().to_ascii_lowercase().contains(".m3u8") || u.scheme() == "hls") {
        return Err(
            "语音流异步识别不支持 HLS/m3u8；请使用 RTMP、RTSP 或受支持的 HTTP 直播流".into(),
        );
    }
    let reachable = match u.host() {
        None => false,
        Some(Host::Domain(h)) => {
            h.contains('.')
                && !h.ends_with(".localhost")
                && !h.ends_with(".local")
                && !h.ends_with(".lan")
        }
        Some(Host::Ipv4(ip)) => {
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_unspecified()
                && !ip.is_multicast()
        }
        Some(Host::Ipv6(ip)) => {
            !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_unique_local()
                && !ip.is_unicast_link_local()
        }
    };
    if !reachable {
        return Err("请使用腾讯云可访问的公网地址，不能使用本机或局域网地址".into());
    }
    Ok(())
}

async fn wav(mut input: Receiver<Vec<i16>>, kind: &str) -> Result<Vec<u8>, String> {
    let (limit, seconds) = match kind {
        "sentence" => (3 * MB, 60),
        "file" => (5 * MB, 7200),
        _ => (100 * MB, 7200),
    };
    let mut pcm = Vec::new();
    while let Some(samples) = input.recv().await {
        let n = pcm.len().saturating_add(samples.len());
        if n > seconds * 16000 || n.saturating_mul(2).saturating_add(44) > limit {
            return Err(match kind {
                "sentence" => "超过一句话识别的 60 秒或 3 MB 限制，请改用录音文件识别",
                "file" => "超过普通录音上传的 5 MB 限制，请选择公网文件地址或极速版",
                _ => "超过极速版 100 MB 或 2 小时限制，请换用短录音",
            }
            .into());
        }
        pcm.extend(samples);
    }
    if pcm.is_empty() || !pcm.iter().any(|s| i16::unsigned_abs(*s) > 40) {
        return Err("没有采集到有效声音，未上传，请检查麦克风电平或 WAV 文件".into());
    }
    let bytes = crate::audio::wav_encode(&pcm);
    if bytes.len() > limit || (kind == "sentence" && bytes.len().div_ceil(3) * 4 > 3 * MB) {
        return Err("音频超出本接口上传大小上限，未发送".into());
    }
    Ok(bytes)
}

fn text_result(call: &Lifetime, id: &str, text: &str, task: Option<u64>) -> Result<Value, String> {
    let text = text.trim();
    let id = safe_tag(id);
    if text.is_empty() {
        return Err(format!(
            "服务已返回但没有有效识别文字，请检查样本和引擎（ID: {id}）"
        ));
    }
    let v = json!({"text":text,"requestId":id,"taskId":task,"finalOnly":true});
    call.fire("first", json!({"finalOnly":true,"providerId":id}));
    call.fire("final", v.clone());
    Ok(v)
}

fn task_id(response: &Value) -> Result<u64, String> {
    number(&response["Data"]["TaskId"])
        .filter(|n| *n > 0)
        .ok_or_else(|| "创建响应缺少有效 TaskId；未重复提交，请到控制台核查".into())
}

impl Tencent {
    pub(super) async fn recording(
        &self,
        kind: &str,
        input: Receiver<Vec<i16>>,
        opts: &Value,
        call: &Lifetime,
    ) -> Result<Value, String> {
        let engine = string(opts, "engine", "16k_zh");
        if !engine.starts_with("16k_")
            || !engine
                .chars()
                .all(|x| x.is_ascii_alphanumeric() || matches!(x, '_' | '.' | '-'))
        {
            return Err("引擎与本机 16 kHz 音频不匹配，请明确选择有效的 16k 引擎".into());
        }
        if kind == "file" {
            let mut payload = json!({"EngineModelType":engine,"ChannelNum":1,"ResTextFormat":0});
            let url = string(opts, "file_url", "");
            if !url.is_empty() {
                public_url(url, false)?;
                payload["SourceType"] = json!(0);
                payload["Url"] = json!(url);
            } else {
                let data = wav(input, kind).await?;
                payload["SourceType"] = json!(1);
                payload["DataLen"] = json!(data.len());
                payload["Data"] = json!(B64.encode(data));
            }
            let answer = self.tc3("CreateRecTask", payload, call).await?;
            let task = task_id(&answer)?;
            call.fire("task",json!({"taskId":task,"status":"submitted","detail":"已提交；停止本地轮询不会取消云端任务"}));
            return timeout(Duration::from_secs(68), self.poll(task, call))
                .await
                .map_err(|_| format!("任务 {task} 本地轮询超时，未取消云端任务，请稍后查询"))?;
        }
        let data = wav(input, kind).await?;
        if kind == "sentence" {
            let answer=self.tc3("SentenceRecognition",json!({"EngSerViceType":engine,"SourceType":1,"VoiceFormat":"wav","DataLen":data.len(),"Data":B64.encode(data)}),call).await?;
            return text_result(
                call,
                string(&answer, "RequestId", &call.id),
                string(&answer, "Result", ""),
                None,
            );
        }
        let params = sign::Params::from([
            ("secretid", self.creds.secret_id.clone()),
            ("timestamp", sign::now()?.to_string()),
            ("engine_type", engine.into()),
            ("voice_format", "wav".to_string()),
        ]);
        let (url, auth) =
            sign::Path::Flash(&self.creds.app_id).signed(&params, &self.creds.secret_key);
        let (http, route) = self.net.request(reqwest::Method::POST, &url).await?;
        let request = http
            .header("Authorization", auth)
            .header("Content-Type", "application/octet-stream")
            .header("Content-Length", data.len().to_string())
            .body(data);
        let result = send_json(request, "FlashRecognition", route.to_string(), call).await?;
        check_message(&result, "asr", &call.id)?;
        let text = result["flash_result"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        text_result(call, string(&result, "request_id", &call.id), &text, None)
    }

    async fn poll(&self, task: u64, call: &Lifetime) -> Result<Value, String> {
        for delay in [1, 2, 3, 5]
            .into_iter()
            .chain(std::iter::repeat(5).take(10))
        {
            sleep(Duration::from_secs(delay)).await;
            let answer = self
                .tc3("DescribeTaskStatus", json!({"TaskId":task}), call)
                .await?;
            let d = &answer["Data"];
            let id = safe_tag(string(&answer, "RequestId", &call.id));
            if number(&d["TaskId"]) != Some(task) {
                return Err(format!("返回的录音任务 ID 不匹配（ID: {id}）"));
            }
            let status = number(&d["Status"]).ok_or("未获得有效的任务状态")?;
            let label = match status {
                0 => "排队中",
                1 => "识别中",
                2 => "处理完毕",
                3 => "处理失败",
                _ => "未知状态",
            };
            call.fire(
                "task",
                json!({"taskId":task,"status":status,"detail":label,"providerId":id}),
            );
            match status {
                0 | 1 => {}
                2 => return text_result(call, id, string(d, "Result", ""), Some(task)),
                3 => {
                    return Err(format!(
                        "录音任务 {task} 失败，请检查文件地址、编码与引擎（错误码 {}；ID: {id}）",
                        number(&d["ErrorCode"])
                            .map(|n| n.to_string())
                            .unwrap_or_else(|| safe_tag(string(d, "ErrorCode", "unknown")).into())
                    ))
                }
                _ => return Err(format!("录音任务 {task} 返回未知状态 {status}（ID: {id}）")),
            }
        }
        Err(format!("已停止本地轮询任务 {task}；并未取消云端识别"))
    }

    pub(super) fn verify_callback(&self, opts: &Value, call: &Lifetime) -> Result<Value, String> {
        let task = number(&opts["task_id"])
            .filter(|id| *id > 0)
            .ok_or("请先填入本次任务的 TaskId")?;
        let raw = string(opts, "callback_body", "");
        if raw.is_empty() || raw.len() > 8 * MB {
            return Err("请导入接收端保存的原始回调正文（不超过 6 MB）".into());
        }
        let body = B64
            .decode(raw)
            .map_err(|_| "未能读取回调原始字节，请重新导入文件")?;
        let token = opts["sign_token"].as_str().unwrap_or("");
        let checksum = string(opts, "checksum", "");
        let prior = known()
            .lock()
            .map_err(|_| "无法核对本次任务")?
            .iter()
            .rev()
            .find(|(id, _)| *id == task)
            .map(|x| x.1);
        if prior == Some(true) && token.is_empty() {
            return Err("本任务创建时启用了签名，须提供原 SignToken 和 CheckSum".into());
        }
        if !token.is_empty() || !checksum.is_empty() {
            self.creds.validate_app()?;
            if token.is_empty()
                || checksum.is_empty()
                || !sign::check_callback(&self.creds.app_id, token, &body, checksum)
            {
                return Err("回调验签失败，请核对原始正文、AppID、SignToken 与 CheckSum".into());
            }
        }
        let json = serde_json::from_slice::<Value>(&body).map_err(|_| "回调原文不是有效 JSON")?;
        if number(&json["TaskId"]) != Some(task) {
            return Err("回调 TaskId 不属于此任务，已拒绝".into());
        }
        let chars: usize = json["Result"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s["Text"].as_str())
            .map(|s| s.trim().chars().count())
            .sum();
        if chars == 0 {
            return Err("回调没有有效的识别结果，不能判定识别已通过".into());
        }
        // No callback text or raw body ever enters the diagnostics channel.
        let verified = !token.is_empty();
        call.fire(
            "callback",
            json!({"taskId":task,"verified":verified,"characters":chars}),
        );
        Ok(
            json!({"taskId":task,"characters":chars,"verified":verified,"partial":!verified,
            "detail":if verified {"原始回调验签、任务 ID 和非空结果均通过"} else {"任务 ID 和有效结果匹配；未设置签名，无法核实回调来源"}}),
        )
    }

    pub(super) async fn live_job(&self, opts: &Value, call: &Lifetime) -> Result<Value, String> {
        let stream = string(opts, "stream_url", "");
        let callback = string(opts, "callback_url", "");
        if stream.is_empty() || callback.is_empty() || opts["async_confirm"] != true {
            let answer = self
                .tc3("DescribeAsyncRecognitionTasks", json!({}), call)
                .await?;
            let count = answer["Data"]["Tasks"].as_array().map(Vec::len);
            return Ok(
                json!({"partial":true,"requestId":answer["RequestId"],"runningCount":count,
                "detail":"仅列表权限可用，未验证识别。创建需填写公网直播流、回调地址并明确选入 30 秒短测。"}),
            );
        }
        public_url(stream, true)?;
        public_url(callback, false)?;
        let mut payload = json!({"EngineType":string(opts,"engine","16k_zh"),"Url":stream,"CallbackUrl":callback,"AudioData":false});
        let sign_token = opts["sign_token"].as_str().unwrap_or("");
        if !sign_token.is_empty() {
            self.creds.validate_app()?;
            payload["SignToken"] = json!(sign_token);
        }
        let token = CancellationToken::new();
        let key = Uuid::new_v4();
        {
            let mut jobs = pending().lock().map_err(|_| "异步任务状态不可用")?;
            if !jobs.is_empty() {
                return Err("已有直播短测尚未关闭，请等关闭后再试".into());
            }
            jobs.insert(key, token.clone());
        }
        let (mut reply, wait) = oneshot::channel::<Result<Value, String>>();
        let owner = self.clone();
        let events = call.events.clone();
        // Only the owner survives a dropped UI future. It can close *only* its own returned task.
        // In particular cancellation during Create cannot strand a subsequently returned TaskId.
        tokio::spawn(async move {
            let _pending = Guard(key);
            let owner_call = Lifetime::new(events, "asr");
            let result = owner.own_job(payload, &owner_call, &mut reply, token).await;
            let _ = reply.send(result);
        });
        wait.await
            .map_err(|_| "直播任务管理器中断，请到控制台核实任务状态")?
    }

    async fn own_job(
        &self,
        payload: Value,
        call: &Lifetime,
        reply: &mut oneshot::Sender<Result<Value, String>>,
        token: CancellationToken,
    ) -> Result<Value, String> {
        if token.is_cancelled() || reply.is_closed() {
            return Err("已取消，未创建直播任务".into());
        }
        let signed = payload.get("SignToken").is_some();
        let created = self
            .tc3("CreateAsyncRecognitionTask", payload, call)
            .await
            .map_err(|e| format!("{e}；未重发，请确认账号下是否产生了直播任务"))?;
        let task = task_id(&created)?;
        if let Ok(mut jobs) = known().lock() {
            if jobs.len() >= 32 {
                jobs.pop_front();
            }
            jobs.push_back((task, signed));
        }
        call.fire("task",json!({"taskId":task,"status":"submitted","detail":"任务已提交；最多 30 秒后尝试关闭，回调尚未验证"}));
        let cancelled = tokio::select! {
            _=sleep(Duration::from_secs(30))=>false,
            _=token.cancelled()=>true,
            _=reply.closed()=>true,
        };
        // List can fail when CAM only allows create / close. An unknown state must not leave a billable task running.
        let mut should_close = true;
        if !cancelled {
            if let Ok(Ok(v)) = timeout(
                Duration::from_secs(3),
                self.tc3("DescribeAsyncRecognitionTasks", json!({}), call),
            )
            .await
            {
                if let Some(tasks) = v["Data"]["Tasks"].as_array() {
                    should_close = tasks.iter().any(|x| number(&x["TaskId"]) == Some(task));
                }
            }
        }
        if should_close {
            let close = timeout(
                Duration::from_secs(12),
                self.tc3("CloseAsyncRecognitionTask", json!({"TaskId":task}), call),
            )
            .await;
            if !matches!(close, Ok(Ok(_))) {
                let reason = match close {
                    Ok(Err(s)) => s,
                    _ => "关闭请求超时".into(),
                };
                let message=format!("直播任务 {task} 关闭未确认：{reason}。请立即在腾讯云控制台核实并关闭该任务，避免持续计费。");
                call.fire(
                    "close_failed",
                    json!({"taskId":task,"status":"close_failed","detail":message}),
                );
                return Err(message);
            }
        }
        let status = if should_close {
            "已确认关闭"
        } else {
            "已不在运行列表中"
        };
        call.fire(
            "task",
            json!({"taskId":task,"status":"closed","detail":status}),
        );
        Ok(
            json!({"taskId":task,"requestId":created["RequestId"],"partial":true,
            "detail":format!("任务 {task} {status}；回调未验证，请导入对应原始回调。")}),
        )
    }
}

fn pending() -> &'static Mutex<HashMap<Uuid, CancellationToken>> {
    static JOBS: OnceLock<Mutex<HashMap<Uuid, CancellationToken>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn known() -> &'static Mutex<VecDeque<(u64, bool)>> {
    static TASKS: OnceLock<Mutex<VecDeque<(u64, bool)>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(VecDeque::new()))
}
struct Guard(Uuid);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut jobs) = pending().lock() {
            jobs.remove(&self.0);
        }
    }
}
pub async fn close_pending() {
    let until = Instant::now() + Duration::from_secs(27);
    while Instant::now() < until {
        let tokens = match pending().lock() {
            Ok(jobs) => jobs.values().cloned().collect::<Vec<_>>(),
            Err(_) => return,
        };
        if tokens.is_empty() {
            return;
        }
        for t in tokens {
            t.cancel()
        }
        sleep(Duration::from_millis(40)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stream_source_validation() {
        for url in [
            "rtmp://live.example.com/channel",
            "rtsp://live.example.com/channel",
            "https://live.example.com/channel.flv",
        ] {
            assert!(public_url(url, true).is_ok())
        }
        for url in [
            "https://live.example.com/x.M3U8?x=1",
            "http://localhost:8080/",
            "http://127.0.0.1",
            "file:///C:/a.wav",
            "http://192.168.0.1",
            "ftp://live.example.com/x",
        ] {
            assert!(public_url(url, true).is_err())
        }
    }
    #[test]
    fn callback_requires_corresponding_task_and_raw_bytes() {
        let t = Tencent::new(
            Credentials {
                app_id: "123".into(),
                secret_id: "invalid".into(),
                secret_key: "invalid".into(),
            },
            Net::new(false, 5),
        );
        let call = Lifetime::new(Arc::new(|_, _| {}), "asr");
        let mut opt = json!({"task_id":12,"sign_token":"test-token","checksum":"a8f5bfe660e12d3ec22895b9d12bfc1944edf1aaa7b2bfc8ff8d4b6238a036b0",
            "callback_body":B64.encode(r#"{"TaskId":12, "Result":[{"Text":"测试"}]}"#.as_bytes())});
        let response = t.verify_callback(&opt, &call).unwrap();
        assert_eq!(response["verified"], true);
        assert!(!response.to_string().contains("测试"));
        opt["task_id"] = json!(13);
        assert!(t.verify_callback(&opt, &call).is_err());
        opt["task_id"] = json!(12);
        opt["checksum"] = json!("");
        assert!(t.verify_callback(&opt, &call).is_err());
    }
    #[tokio::test]
    async fn rejects_silent_and_oversized_sentence_before_sending() {
        for data in [vec![0; 3200], vec![100; 16000 * 60 + 1]] {
            let (s, r) = tokio::sync::mpsc::channel(1);
            s.send(data).await.unwrap();
            drop(s);
            assert!(wav(r, "sentence").await.is_err());
        }
    }
}
