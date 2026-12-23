//! TextToVoice, TextToStreamAudioWS and TextToStreamAudioWSv2 are transports, not pricing tiers.
use super::*;
use futures_util::stream::{SplitSink, SplitStream};
use std::io::Cursor;

#[derive(Clone, Copy)]
struct Voice {
    id: u64,
    speed: f64,
    volume: f64,
    rate: u32,
}

impl Voice {
    fn parse(opts: &Value) -> Result<Self, String> {
        let id = number(&opts["voice_type"])
            .or_else(|| number(&opts["voiceType"]))
            .unwrap_or(101001);
        let rate = number(&opts["sample_rate"])
            .or_else(|| number(&opts["sampleRate"]))
            .unwrap_or(16000);
        let speed = numeric(&opts["speed"]).unwrap_or(0.0);
        let volume = numeric(&opts["volume"]).unwrap_or(0.0);
        if !(1..=i32::MAX as u64).contains(&id) {
            return Err("音色 ID 无效".into());
        }
        if !matches!(rate, 8000 | 16000 | 24000) {
            return Err("请选择 8、16 或 24 kHz 的采样率".into());
        }
        if rate == 24000 && (100000..110000).contains(&id) {
            return Err("所选精品音色不支持 24 kHz，请改用 16 kHz；未自动替换音色".into());
        }
        if !(-2.0..=6.0).contains(&speed) || !(-10.0..=10.0).contains(&volume) {
            return Err("语速范围为 -2 到 6，音量范围为 -10 到 10".into());
        }
        Ok(Self {
            id,
            speed,
            volume,
            rate: rate as u32,
        })
    }
}

// Proportional budget for mixed language, counting full-width punctuation as CJK and ASCII punctuation as Latin.
fn within_budget(s: &str, chinese: usize, latin: usize) -> bool {
    let mut a = 0usize;
    let mut b = 0usize;
    for c in s.chars() {
        if c.is_ascii() {
            a += 1
        } else {
            b += 1
        }
    }
    a * chinese + b * latin <= chinese * latin
}

async fn whole(mut input: Receiver<String>, http: bool) -> Result<String, String> {
    let mut text = String::new();
    while let Some(part) = input.recv().await {
        text.push_str(&part);
        if text.len() > 8_000 {
            return Err("整句文本过长，请改用增量合成".into());
        }
    }
    if text.trim().is_empty() {
        return Err("没有可朗读文字".into());
    }
    if http && !within_budget(&text, 150, 500) {
        return Err("基础合成支持最多 150 个汉字或 500 个英文字母（含标点），未发送".into());
    }
    if !http && !within_budget(&text, 600, 1800) {
        return Err("整句流式合成支持最多 600 个汉字或 1800 个英文字母（含标点），未发送".into());
    }
    Ok(text)
}

fn wave(bytes: &[u8]) -> Result<(Vec<i16>, u32), String> {
    let mut reader = hound::WavReader::new(Cursor::new(bytes))
        .map_err(|_| "基础合成没有返回可解析的 WAV 音频")?;
    let spec = reader.spec();
    if spec.channels != 1
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
        || !matches!(spec.sample_rate, 8000 | 16000 | 24000)
    {
        return Err("合成 WAV 格式与预期的单声道 16 位 PCM 不符".into());
    }
    if reader.duration() as usize > bytes.len() / 2 || reader.duration() > spec.sample_rate * 240 {
        return Err("合成 WAV 长度不正确或超过本地上限".into());
    }
    let samples = reader
        .samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "返回的 WAV 音频不完整")?;
    if !audible(&samples) {
        return Err("合成返回空音频或静音，未判定通过".into());
    }
    Ok((samples, spec.sample_rate))
}
fn audible(samples: &[i16]) -> bool {
    samples.iter().any(|s| s.unsigned_abs() > 40)
}

impl Tencent {
    pub(super) async fn speech(
        &self,
        mode: &str,
        input: Receiver<String>,
        opts: &Value,
        pcm: Audio,
        call: &Lifetime,
    ) -> Result<Value, String> {
        let voice = Voice::parse(opts)?;
        if mode == "http" {
            let text = whole(input, true).await?;
            let response=self.tc3("TextToVoice",json!({
                "Text":text,"SessionId":call.id,"VoiceType":voice.id,"Volume":voice.volume,"Speed":voice.speed,
                "SampleRate":voice.rate,"Codec":"wav"
            }),call).await?;
            if response["SessionId"].as_str().is_some_and(|s| s != call.id) {
                return Err("返回的合成会话标识不符".into());
            }
            let data = B64
                .decode(string(&response, "Audio", ""))
                .map_err(|_| "合成返回无效的 Base64 音频")?;
            if data.is_empty() {
                return Err("合成未返回有效音频".into());
            }
            let id = safe_tag(string(&response, "RequestId", &call.id));
            call.fire("first", json!({"bytes":data.len(),"providerId":id}));
            let (samples, rate) = wave(&data)?;
            let value = json!({"requestId":id,"samples":samples.len(),"sampleRate":rate,"voiceType":voice.id,"transport":"http"});
            pcm(samples, rate);
            call.fire("final", value.clone());
            return Ok(value);
        }
        if !matches!(mode, "ws" | "wsv2" | "ws2") {
            return Err("无效的语音合成接口".into());
        }
        let incremental = mode != "ws";
        let mut source = Some(input);
        let text = if incremental {
            None
        } else {
            Some(whole(source.take().ok_or("缺少合成输入")?, false).await?)
        };
        let ts = sign::now()?;
        let mut params = sign::Params::from([
            (
                "Action",
                if incremental {
                    "TextToStreamAudioWSv2"
                } else {
                    "TextToStreamAudioWS"
                }
                .into(),
            ),
            ("AppId", self.creds.app_id.clone()),
            ("SecretId", self.creds.secret_id.clone()),
            ("Timestamp", ts.to_string()),
            ("Expired", (ts + 600).to_string()),
            ("SessionId", call.id.clone()),
            ("VoiceType", voice.id.to_string()),
            ("Codec", "pcm".into()),
            ("SampleRate", voice.rate.to_string()),
            ("Speed", voice.speed.to_string()),
            ("Volume", voice.volume.to_string()),
        ]);
        if let Some(text) = text {
            params.insert("Text", text);
        }
        let path = if incremental {
            sign::Path::TtsV2
        } else {
            sign::Path::Tts
        };
        let (url, _) = path.signed(&params, &self.creds.secret_key);
        if !incremental {
            call.fire("sent", json!({"action":"TextToStreamAudioWS"}))
        }
        let mut ws = self.upgrade(&url, call).await?;
        let provider = handshake(&mut ws, call, incremental).await?;
        let (mut writer, reader) = ws.split();
        let receive = read_audio(reader, call, voice.rate, pcm);
        tokio::pin!(receive);
        let count = if let Some(rx) = source {
            tokio::select! {
                biased;
                sent=write_text(&mut writer,rx,call)=>{
                    sent?;
                    timeout(Duration::from_secs(120),&mut receive).await.map_err(|_|"合成结束确认超时；已保留文字，未重发")??
                }
                early=&mut receive=>{
                    early?;
                    return Err("服务端在 ACTION_COMPLETE 前结束；本轮可能不完整".into())
                }
            }
        } else {
            receive.await?
        };
        call.fire("final", json!({"samples":count,"providerId":provider}));
        let _ = timeout(Duration::from_millis(400), writer.close()).await;
        Ok(
            json!({"requestId":provider,"samples":count,"sampleRate":voice.rate,"voiceType":voice.id,"transport":mode}),
        )
    }
}

#[derive(Default)]
struct Chunks {
    waiting: String,
    total: usize,
    finished: bool,
}

impl Chunks {
    fn feed(&mut self, part: &str) -> Result<Vec<String>, String> {
        if self.finished {
            return Err("合成输入已经结束".into());
        }
        self.total += part.chars().count();
        if self.total > 10_000 {
            return Err("流式合成每个会话最多 10000 字；已终止后续发送".into());
        }
        let mut out = Vec::new();
        for c in part.chars() {
            self.waiting.push(c);
            if matches!(
                c,
                '。' | '！' | '？' | '；' | '!' | '?' | ';' | '\n' | '，' | '、' | ',' | ':' | '：'
            ) || self.waiting.len() >= 72
            {
                if self.waiting.trim().is_empty() {
                    self.waiting.clear();
                } else {
                    out.push(std::mem::take(&mut self.waiting));
                }
            }
        }
        Ok(out)
    }
    fn take(&mut self) -> Option<String> {
        if self.waiting.trim().is_empty() {
            None
        } else {
            Some(std::mem::take(&mut self.waiting))
        }
    }
    fn complete(&mut self) -> Result<Option<String>, String> {
        if self.finished {
            return Err("已发送合成结束指令".into());
        }
        self.finished = true;
        Ok(self.take())
    }
}

fn action(id: &str, kind: &str, text: &str) -> Message {
    Message::Text(
        json!({"action":kind,"session_id":id,"message_id":Uuid::new_v4().to_string(),"data":text})
            .to_string()
            .into(),
    )
}

async fn write_text(
    writer: &mut SplitSink<Ws, Message>,
    mut rx: Receiver<String>,
    call: &Lifetime,
) -> Result<(), String> {
    let mut chunks = Chunks::default();
    let mut first = true;
    let mut flush_at = None;
    loop {
        let mut finished = false;
        let mut parts = Vec::new();
        let recv_deadline = flush_at.unwrap_or_else(|| Instant::now() + Duration::from_secs(180));
        match tokio::time::timeout_at(recv_deadline, rx.recv()).await {
            Ok(Some(delta)) => {
                parts = chunks.feed(&delta)?;
            }
            Ok(None) => {
                if let Some(last) = chunks.complete()? {
                    parts.push(last);
                }
                finished = true;
            }
            Err(_) if flush_at.is_some() => {
                if let Some(part) = chunks.take() {
                    parts.push(part);
                }
                flush_at = None;
            }
            Err(_) => return Err("等待模型可朗读文本超时，已停止合成".into()),
        }
        if chunks.waiting.trim().is_empty() {
            flush_at = None
        } else if flush_at.is_none() {
            flush_at = Some(Instant::now() + Duration::from_millis(160));
        }
        for part in parts {
            if part.trim().is_empty() {
                continue;
            }
            let message = action(&call.id, "ACTION_SYNTHESIS", &part);
            timeout(Duration::from_secs(10), writer.send(message))
                .await
                .map_err(|_| "合成文字上行超时")?
                .map_err(|_| "合成文字发送失败，已保留原文")?;
            if first {
                call.fire("sent", json!({"chars":part.chars().count()}));
                first = false;
            }
        }
        if finished {
            break;
        }
    }
    if first {
        return Err("没有可朗读文字".into());
    }
    timeout(
        Duration::from_secs(10),
        writer.send(action(&call.id, "ACTION_COMPLETE", "")),
    )
    .await
    .map_err(|_| "合成结束指令超时")?
    .map_err(|_| "合成结束指令未发送成功")?;
    call.fire("end", json!({"chars":chunks.total}));
    Ok(())
}

#[derive(Default)]
struct Packets {
    low: Option<u8>,
    count: usize,
    sound: bool,
}
impl Packets {
    fn push(&mut self, mut data: &[u8]) -> Vec<i16> {
        let mut samples = Vec::with_capacity(data.len() / 2 + 1);
        if let Some(&high) = data.first() {
            if let Some(low) = self.low.take() {
                samples.push(i16::from_le_bytes([low, high]));
                data = &data[1..];
            }
            let mut pairs = data.chunks_exact(2);
            samples.extend(pairs.by_ref().map(|b| i16::from_le_bytes([b[0], b[1]])));
            self.low = pairs.remainder().first().copied();
        }
        self.count += samples.len();
        self.sound |= audible(&samples);
        samples
    }
    fn finish(&self) -> Result<usize, String> {
        if self.low.is_some() {
            return Err("合成 PCM 缺少最后一个字节，不能判定完整".into());
        }
        if !self.sound {
            return Err("没有收到可解码的非静音合成音频".into());
        }
        Ok(self.count)
    }
}

async fn read_audio(
    mut stream: SplitStream<Ws>,
    call: &Lifetime,
    rate: u32,
    pcm: Audio,
) -> Result<usize, String> {
    let mut packets = Packets::default();
    let mut first = true;
    loop {
        let next = timeout(Duration::from_secs(60), stream.next())
            .await
            .map_err(|_| "等候语音合成数据超时")?;
        match next
            .ok_or("连接结束但没有收到合成终态")?
            .map_err(|_| "合成连接异常，已保留文字")?
        {
            Message::Binary(data) => {
                if data.is_empty() {
                    continue;
                }
                if first {
                    call.fire("first", json!({"bytes":data.len()}));
                    first = false;
                }
                let samples = packets.push(&data);
                if !samples.is_empty() {
                    pcm(samples, rate);
                }
            }
            Message::Text(data) => {
                let msg: Value = serde_json::from_str(&data).map_err(|_| "合成控制消息格式无效")?;
                check_message(&msg, "tts", &call.id)?;
                if msg["final"] == 1 {
                    return packets.finish();
                }
            }
            Message::Ping(_) | Message::Pong(_) => {}
            _ => return Err("合成连接提前关闭，未收到 final=1".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn increment_then_one_end_preserves_last_fragment() {
        let mut c = Chunks::default();
        let mut out = c.feed("你好，世").unwrap();
        out.extend(c.feed("界！最后一段").unwrap());
        out.push(c.complete().unwrap().unwrap());
        assert_eq!(out, vec!["你好，", "世界！", "最后一段"]);
        assert!(c.complete().is_err());
        assert!(c.feed("迟到").is_err());
        let a = action("id", "ACTION_SYNTHESIS", "正文");
        let b = action("id", "ACTION_COMPLETE", "");
        let a: Value = serde_json::from_str(a.to_text().unwrap()).unwrap();
        let b: Value = serde_json::from_str(b.to_text().unwrap()).unwrap();
        assert_eq!(a["session_id"], b["session_id"]);
        assert_ne!(a["message_id"], b["message_id"]);
        assert_eq!(b["data"], "");
    }
    #[test]
    fn handles_half_samples_without_inventing_audio() {
        let mut state = Packets::default();
        assert!(state.push(&[0x34]).is_empty());
        assert!(state.finish().is_err());
        assert!(state.push(&[]).is_empty());
        assert_eq!(state.push(&[0x12, 0xff, 0x7f, 0xff]), [0x1234, 32767]);
        assert!(state.finish().is_err());
        assert_eq!(state.push(&[0xff]), [-1]);
        assert_eq!(state.finish().unwrap(), 3);
        let mut silent = Packets::default();
        silent.push(&[0, 0, 0, 0]);
        assert!(silent.finish().is_err());
    }
    #[test]
    fn text_budget_counts_punctuation() {
        assert!(within_budget(&"文".repeat(150), 150, 500));
        assert!(!within_budget(&format!("{}。", "文".repeat(150)), 150, 500));
        assert!(within_budget(&"a".repeat(500), 150, 500));
        assert!(!within_budget(&format!("{}!", "a".repeat(500)), 150, 500));
    }
    #[test]
    fn never_substitutes_a_voice_or_rate() {
        assert!(Voice::parse(&json!({"voice_type":101001,"sample_rate":24000})).is_err());
        for id in [501004, 502001, 402000] {
            let v = Voice::parse(&json!({"voice_type":id,"sample_rate":24000})).unwrap();
            assert_eq!(v.id, id);
        }
    }
    #[test]
    fn decode_detects_silence_and_bad_header() {
        assert!(wave(&[]).is_err());
        assert!(wave(&crate::audio::wav_encode(&[0; 320])).is_err());
        let (v, hz) = wave(&crate::audio::wav_encode(&[-800, 800])).unwrap();
        assert_eq!(v, [-800, 800]);
        assert_eq!(hz, 16000);
    }
}

#[cfg(test)]
mod wire_tests {
    use super::*;
    #[tokio::test]
    async fn v2_duplex_uses_one_session_and_one_complete() {
        let (client, mut peer) = wire_test::pair().await;
        let (mut writer, reader) = client.split();
        let call = Lifetime::new(Arc::new(|_, _| {}), "tts");
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        tx.send("你好。".into()).await.unwrap();
        tx.send("尾句".into()).await.unwrap();
        drop(tx);
        let actual = Arc::new(std::sync::Mutex::new(Vec::<i16>::new()));
        let copy = actual.clone();
        let output: Audio = Arc::new(move |samples, rate| {
            assert_eq!(rate, 16000);
            copy.lock().unwrap().extend(samples)
        });
        let server = async {
            let mut transcript = String::new();
            let mut ids = std::collections::HashSet::new();
            loop {
                let msg = peer.next().await.unwrap().unwrap();
                let v: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
                assert_eq!(v["session_id"], call.id);
                assert!(ids.insert(v["message_id"].as_str().unwrap().to_string()));
                if v["action"] == "ACTION_COMPLETE" {
                    break;
                }
                assert_eq!(v["action"], "ACTION_SYNTHESIS");
                transcript.push_str(v["data"].as_str().unwrap());
            }
            assert_eq!(transcript, "你好。尾句");
            peer.send(Message::Binary(vec![0x12].into())).await.unwrap();
            peer.send(Message::Binary(vec![0x34, 0xff, 0xff].into()))
                .await
                .unwrap();
            peer.send(Message::Text(
                json!({"code":0,"final":1}).to_string().into(),
            ))
            .await
            .unwrap();
        };
        timeout(Duration::from_secs(3), async {
            let (up, down, ()) = tokio::join!(
                write_text(&mut writer, rx, &call),
                read_audio(reader, &call, 16000, output),
                server
            );
            up.unwrap();
            assert_eq!(down.unwrap(), 2);
        })
        .await
        .unwrap();
        assert_eq!(actual.lock().unwrap().as_slice(), [0x3412, -1]);
        assert!(call.elapsed(&call.first).is_some());
    }
}
