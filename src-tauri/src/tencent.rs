//! Native Tencent speech adapters. Never serialize Credentials or signed URLs.
//! Durations are measured by the caller's monotonic clock on each Events callback.
use crate::net::{Net, Ws};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::mpsc::Receiver,
    time::{timeout, Instant},
};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

mod jobs;
mod sign;
mod streaming;
mod synth;
pub use jobs::close_pending;

pub type Events = Arc<dyn Fn(&str, Value) + Send + Sync>;
pub type Audio = Arc<dyn Fn(Vec<i16>, u32) + Send + Sync>;

#[derive(Clone)]
pub struct Credentials {
    pub app_id: String,
    pub secret_id: String,
    pub secret_key: String,
}

#[derive(Clone)]
pub struct Tencent {
    creds: Credentials,
    net: Net,
}

impl Credentials {
    fn validate(&self, require_app: bool) -> Result<(), String> {
        if self.secret_id.trim().is_empty() || self.secret_key.trim().is_empty() {
            return Err("请先配置该服务的一整组腾讯云 SecretId 和 SecretKey".into());
        }
        if !self
            .secret_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || self.secret_id.len() > 256
        {
            return Err("腾讯云 SecretId 格式无效，请检查空格和换行".into());
        }
        if require_app {
            self.validate_app()?;
        }
        Ok(())
    }
    fn validate_app(&self) -> Result<(), String> {
        if !self.app_id.bytes().all(|b| b.is_ascii_digit())
            || !matches!(self.app_id.parse::<u64>(), Ok(1..))
        {
            return Err("此协议需要有效的数字 AppID；标准云 API 可不填".into());
        }
        Ok(())
    }
}

fn string<'a>(opts: &'a Value, key: &str, default: &'a str) -> &'a str {
    opts[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default)
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.trim().parse().ok())
}
fn numeric(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())
}

fn safe_tag(s: &str) -> &str {
    if s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        && !s.is_empty()
    {
        s
    } else {
        "unknown"
    }
}

// Only allow service code and request/session ID to escape; providers may echo input or a signature in Message.
fn service_error(code: &str, id: &str, channel: &str) -> String {
    let c = safe_tag(code);
    let lower = c.to_ascii_lowercase();
    let hint = match c {
        "4000" | "6000" | "6011" => "请检查分片长度，按实时速度发送",
        "6001" if channel == "asr" => "检查地区和系统代理出口是否匹配腾讯云站点",
        "4001" | "6001" | "10001" => "检查引擎、音色、采样率或语言组合",
        "4002" | "6002" | "10003" => "鉴权失败；核对凭据所属账号、签名和系统时钟",
        "4003" | "6003" => "服务未开通；请在该账号控制台核实",
        "4004" | "6004" => "服务报告资源包已耗尽；请核查控制台账单，不自动切换档位",
        "4005" | "6005" => "服务报告账户欠费；请核查账单",
        "4006" | "6006" | "10002" => "并发超限，请减少同时运行的任务",
        "4007" | "6007" | "4011" | "4012" => "音频格式、大小或内容不符合要求，检查音频",
        "4008" | "6008" | "10004" | "10009" => "上传超时；请检查采集连续性和网络",
        "4009" | "6009" | "10005" => "连接已断开，请检查网络后手动重试",
        "10006" => "增量接口不支持 SSML，请输入纯文本",
        "10007" => "增量合成超出会话长度限制，请缩短文本",
        _ if lower.contains("signatureexpire")
            || lower.contains("requestexpired")
            || lower.contains("timestamp") =>
        {
            "签名时间异常，请同步 Windows 系统时间"
        }
        _ if lower.contains("unauthorized")
            || lower.contains("nopermission")
            || lower.contains("notauthorized")
            || lower.contains("permissiondenied") =>
        {
            "请检查 CAM 权限和该资源的服务授权"
        }
        _ if lower.contains("authfailure") || lower.contains("signature") => {
            "请检查密钥对、签名和系统时间"
        }
        _ if lower.contains("notactivated")
            || lower.contains("notopened")
            || lower.contains("servicenotopen") =>
        {
            "请检查当前账号是否已开通该服务"
        }
        _ if lower.contains("limitexceeded")
            || lower.contains("frequency")
            || lower.contains("concurr") =>
        {
            "调用受限，请核对并发、频率和服务配额"
        }
        _ if lower.contains("arrears")
            || lower.contains("resourcepack")
            || lower.contains("balance") =>
        {
            "请核对账户状态、适用资源包及账单"
        }
        _ if lower.contains("parameter") || lower.contains("format") => {
            "核查输入格式、音色或引擎，勿自动重发"
        }
        _ => "请凭错误码和请求标识查腾讯云文档；未自动重试",
    };
    format!("腾讯云 {c} · {hint}（ID: {}）", safe_tag(id))
}

fn transport_error(err: reqwest::Error) -> String {
    // Never forward reqwest Display / Debug: either may include an authenticated request URL.
    use std::error::Error;
    let mut cause = err.source();
    while let Some(e) = cause {
        let s = e.to_string().to_ascii_lowercase();
        if s.contains("certificate") || s.contains("tls") || s.contains("certvalid") {
            return "TLS 证书校验失败，检查系统时间、证书信任和代理；未关闭校验".into();
        }
        if s.contains("proxy") || s.contains("tunnel") {
            return "代理连接失败，请检查系统代理和授权".into();
        }
        cause = e.source();
    }
    if err.is_timeout() {
        "腾讯云请求超时；未重发，请先确认云端状态".into()
    } else if err.is_connect() {
        "腾讯云连接失败，请检查网络、解析和代理".into()
    } else {
        "腾讯云传输失败；未重发，请核实云端状态".into()
    }
}

fn check_message(message: &Value, channel: &str, session: &str) -> Result<(), String> {
    let id = string(message, "request_id", session);
    match message["code"].as_i64() {
        Some(0) => {}
        Some(n) => return Err(service_error(&n.to_string(), id, channel)),
        None => return Err("腾讯云协议响应缺少业务状态码".into()),
    }
    let field = if channel == "tts" {
        "session_id"
    } else {
        "voice_id"
    };
    if let Some(s) = message[field].as_str().filter(|s| !s.is_empty()) {
        if s != session {
            return Err("腾讯云响应会话标识与本轮不符，已丢弃".into());
        }
    }
    Ok(())
}

fn detail(events: &Events, channel: &str, suffix: &str, id: &str, mut data: Value) {
    data["channel"] = json!(channel);
    data["requestId"] = json!(safe_tag(id));
    events(&format!("{channel}.{suffix}"), data);
}

struct Lifetime {
    events: Events,
    channel: &'static str,
    id: String,
    sent: std::sync::OnceLock<Instant>,
    first: std::sync::OnceLock<Instant>,
    end: std::sync::OnceLock<Instant>,
}
impl Lifetime {
    fn new(events: Events, channel: &'static str) -> Self {
        Self {
            events,
            channel,
            id: Uuid::new_v4().to_string(),
            sent: Default::default(),
            first: Default::default(),
            end: Default::default(),
        }
    }
    fn fire(&self, suffix: &str, data: Value) {
        let mark = match suffix {
            "sent" => Some(&self.sent),
            "first" => Some(&self.first),
            "final" => Some(&self.end),
            _ => None,
        };
        if let Some(clock) = mark {
            let _ = clock.set(Instant::now());
        }
        detail(&self.events, self.channel, suffix, &self.id, data)
    }
    fn elapsed(&self, mark: &std::sync::OnceLock<Instant>) -> Option<f64> {
        let sent = *self.sent.get()?;
        Some(mark.get()?.checked_duration_since(sent)?.as_secs_f64() * 1000.0)
    }
}
impl Drop for Lifetime {
    fn drop(&mut self) {
        self.fire("closed", json!({}))
    }
}

impl Tencent {
    pub fn new(creds: Credentials, net: Net) -> Self {
        Self { creds, net }
    }

    /// Explicit Settings action only; the other fields of CAM's response stay in Rust.
    pub async fn app_id(&self) -> Result<String, String> {
        self.creds.validate(false)?;
        let call = Lifetime::new(Arc::new(|_, _| {}), "cam");
        let response = self.tc3("GetUserAppId", json!({}), &call).await?;
        response["AppId"]
            .as_u64()
            .filter(|id| *id > 0)
            .map(|id| id.to_string())
            .ok_or_else(|| "腾讯云未返回有效的数字 AppID，请在账号中心查询后手填".into())
    }

    pub async fn recognize(
        &self,
        kind: &str,
        input: Receiver<Vec<i16>>,
        opts: &Value,
        events: Events,
    ) -> Result<Value, String> {
        let channel = if kind == "translate" {
            "translate"
        } else {
            "asr"
        };
        let call = Lifetime::new(events, channel);
        if kind == "callback" {
            return self.verify_callback(opts, &call);
        }
        self.creds
            .validate(matches!(kind, "realtime" | "translate" | "flash"))?;
        let mut answer = match kind {
            "realtime" | "translate" => {
                self.live_asr(kind == "translate", input, opts, &call).await
            }
            "file" | "flash" | "sentence" => self.recording(kind, input, opts, &call).await,
            "async" => self.live_job(opts, &call).await,
            _ => Err("未选择支持的腾讯云识别方式".into()),
        }?;
        answer["firstResultMs"] = json!(call.elapsed(&call.first));
        answer["finalMs"] = json!(call.elapsed(&call.end));
        Ok(answer)
    }

    pub async fn synthesize(
        &self,
        mode: &str,
        input: Receiver<String>,
        opts: &Value,
        pcm: Audio,
        events: Events,
    ) -> Result<Value, String> {
        let call = Lifetime::new(events, "tts");
        self.creds.validate(mode != "http")?;
        let mut result = self.speech(mode, input, opts, pcm, &call).await?;
        result["firstPacketMs"] = json!(call.elapsed(&call.first));
        Ok(result)
    }

    async fn upgrade(&self, url: &str, call: &Lifetime) -> Result<Ws, String> {
        call.fire("connect", json!({}));
        let (ws, route) = timeout(Duration::from_secs(15), self.net.ws(url))
            .await
            .map_err(|_| "WebSocket 连接超时，检查网络或系统代理")??;
        call.fire("upgraded", json!({"route":route.to_string(),"status":101}));
        Ok(ws)
    }

    async fn tc3(&self, action: &str, body: Value, call: &Lifetime) -> Result<Value, String> {
        let (service, version) = match action {
            "TextToVoice" => ("tts", "2019-08-23"),
            "GetUserAppId" => ("cam", "2019-01-16"),
            _ => ("asr", "2019-06-14"),
        };
        let host = format!("{service}.tencentcloudapi.com");
        let url = format!("https://{host}/");
        let (http, route) = self.net.request(reqwest::Method::POST, &url).await?;
        let ts = sign::now()?;
        let bytes = serde_json::to_vec(&body).map_err(|_| "无法编码腾讯云请求体")?;
        let auth = sign::tc3(&self.creds, service, action, ts, &bytes);
        let request = http
            .header("Host", host)
            .header("Content-Type", sign::CONTENT)
            .header("X-TC-Action", action)
            .header("X-TC-Version", version)
            .header("X-TC-Timestamp", ts.to_string())
            .header("Authorization", auth)
            .body(bytes);
        let raw = send_json(request, action, route.to_string(), call).await?;
        let response = raw
            .get("Response")
            .ok_or("缺少腾讯云 Response，无法确认业务状态")?;
        let id = safe_tag(string(response, "RequestId", &call.id));
        detail(
            &call.events,
            call.channel,
            "response",
            id,
            json!({"action":action}),
        );
        if let Some(err) = response.get("Error").filter(|v| !v.is_null()) {
            return Err(service_error(
                string(err, "Code", "unknown"),
                id,
                call.channel,
            ));
        }
        if !response.is_object()
            || id == "unknown"
            || response
                .get("RequestId")
                .and_then(Value::as_str)
                .is_none_or(|s| s.trim().is_empty())
        {
            return Err("腾讯云返回无有效 RequestId，业务结果未确认".into());
        }
        Ok(response.clone())
    }
}

async fn send_json(
    request: reqwest::RequestBuilder,
    action: &str,
    route: String,
    call: &Lifetime,
) -> Result<Value, String> {
    call.fire("request", json!({"action":action,"route":route}));
    if action == "TextToVoice" {
        call.fire("sent", json!({"action":action}));
    }
    if matches!(
        action,
        "SentenceRecognition" | "CreateRecTask" | "FlashRecognition"
    ) {
        call.fire("sent", json!({"action":action}));
    }
    let deadline = match action {
        "CreateAsyncRecognitionTask" | "CloseAsyncRecognitionTask" => 12,
        "FlashRecognition" => 90,
        _ => 30,
    };
    let mut response = request
        .timeout(Duration::from_secs(deadline))
        .send()
        .await
        .map_err(transport_error)?;
    let status = response.status();
    call.fire(
        "headers",
        json!({"action":action,"status":status.as_u16(),"route":route}),
    );
    let limit = if action == "TextToVoice" {
        24 * 1024 * 1024
    } else {
        12 * 1024 * 1024
    };
    let mut body = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(transport_error)? {
        if body.len() + bytes.len() > limit {
            return Err("腾讯云返回内容超出本地安全上限".into());
        }
        body.extend_from_slice(&bytes);
    }
    let value = serde_json::from_slice::<Value>(&body);
    if !status.is_success() {
        if let Ok(v) = &value {
            if let Some(code) = v.pointer("/Response/Error/Code").and_then(Value::as_str) {
                return Err(service_error(
                    code,
                    string(&v["Response"], "RequestId", &call.id),
                    call.channel,
                ));
            }
            if let Some(n) = v["code"].as_i64().filter(|n| *n != 0) {
                return Err(service_error(
                    &n.to_string(),
                    string(v, "request_id", &call.id),
                    call.channel,
                ));
            }
        }
        let why = match status.as_u16() {
            401 | 403 => "检查凭据和授权",
            407 => "检查系统代理认证",
            429 => "调用受限，请降低频率",
            _ => "未确认业务成功，请检查网络和服务状态",
        };
        return Err(format!("腾讯云 HTTP {}：{why}", status.as_u16()));
    }
    value.map_err(|_| "腾讯云返回的正文不是有效 JSON，不能据此判定成功".into())
}

async fn handshake(ws: &mut Ws, call: &Lifetime, wait_ready: bool) -> Result<String, String> {
    let wait = async {
        while let Some(frame) = ws.next().await {
            match frame.map_err(|_| "WebSocket 业务握手失败")? {
                Message::Text(data) => {
                    let info: Value =
                        serde_json::from_str(&data).map_err(|_| "业务握手返回无效 JSON")?;
                    check_message(&info, call.channel, &call.id)?;
                    if info["final"] == 1 {
                        return Err("业务尚未就绪连接即结束".to_string());
                    }
                    if wait_ready && info["ready"] != 1 {
                        continue;
                    }
                    let request = safe_tag(string(&info, "request_id", &call.id)).to_owned();
                    call.fire("ready", json!({"providerId":request}));
                    return Ok(request);
                }
                Message::Ping(_) => ws.flush().await.map_err(|_| "握手心跳异常")?,
                Message::Pong(_) => {}
                _ => return Err("未收到有效的业务就绪确认".into()),
            }
        }
        Err("连接已关闭，未收到业务就绪确认".into())
    };
    timeout(Duration::from_secs(12), wait)
        .await
        .map_err(|_| "腾讯云业务就绪超时")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn app_id_is_protocol_specific() {
        let c = Credentials {
            app_id: String::new(),
            secret_id: "dummy".into(),
            secret_key: "dummy".into(),
        };
        assert!(c.validate(false).is_ok());
        assert!(c.validate(true).is_err());
    }
    #[test]
    fn service_errors_do_not_dump_provider_text_or_urls() {
        let value =
            json!({"code":4002,"message":"secret-abc","request_id":"https://x/?token=private"});
        let e = check_message(&value, "asr", "id").unwrap_err();
        assert!(
            e.contains("4002")
                && e.contains("鉴权")
                && !e.contains("private")
                && !e.contains("secret-abc")
        );
        assert!(!service_error("X.Unknown", "id", "asr").contains("耗尽"));
    }
    #[test]
    fn rejects_stale_session_and_missing_status() {
        assert!(check_message(&json!({"code":0,"session_id":"last"}), "tts", "current").is_err());
        assert!(check_message(&json!({"voice_id":"current"}), "asr", "current").is_err());
    }
}

/// Offline framing tests use ephemeral loopback sockets and fictional data. The production URLs
/// and signing paths are never redirected, including when running cargo test.
#[cfg(test)]
mod wire_test {
    use super::*;
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::{accept_async, client_async, MaybeTlsStream, WebSocketStream};

    pub(super) async fn pair() -> (Ws, WebSocketStream<TcpStream>) {
        let server = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = server.local_addr().unwrap();
        let client = async {
            let socket = TcpStream::connect(address).await.unwrap();
            client_async(
                format!("ws://{address}/probe"),
                MaybeTlsStream::Plain(socket),
            )
            .await
            .unwrap()
            .0
        };
        let listener = async {
            let (socket, _) = server.accept().await.unwrap();
            accept_async(socket).await.unwrap()
        };
        tokio::join!(client, listener)
    }

    #[tokio::test]
    async fn account_ack_is_not_wsv2_ready() {
        let (mut client, mut peer) = pair().await;
        let call = Lifetime::new(Arc::new(|_, _| {}), "tts");
        peer.send(Message::Text(
            json!({"code":0,"request_id":"ack"}).to_string().into(),
        ))
        .await
        .unwrap();
        peer.send(Message::Text(
            json!({"code":0,"ready":1,"request_id":"ready"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let ready = timeout(Duration::from_secs(2), handshake(&mut client, &call, true))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(ready, "ready");
    }
    #[tokio::test]
    async fn ack_code_failure_is_not_network_success() {
        let (mut client, mut peer) = pair().await;
        let call = Lifetime::new(Arc::new(|_, _| {}), "asr");
        peer.send(Message::Text(json!({"code":4003}).to_string().into()))
            .await
            .unwrap();
        let err = handshake(&mut client, &call, false).await.unwrap_err();
        assert!(err.contains("4003"));
    }
}
