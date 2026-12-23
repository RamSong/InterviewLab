//! Tencent ASR + speech translation: 16 kHz / i16 LE / mono, 1:1 pacing even for files.
use super::*;
use futures_util::stream::{SplitSink, SplitStream};

const FRAME: usize = 3_200;
const FRAME_TIME: Duration = Duration::from_millis(200);

impl Tencent {
    pub(super) async fn live_asr(
        &self,
        translate: bool,
        input: Receiver<Vec<i16>>,
        opts: &Value,
        call: &Lifetime,
    ) -> Result<Value, String> {
        let ts = sign::now()?;
        let nonce = ((Uuid::new_v4().as_u128() % 2_147_483_647) + 1).to_string();
        let mut params = sign::Params::from([
            ("secretid", self.creds.secret_id.clone()),
            ("timestamp", ts.to_string()),
            ("expired", (ts + 600).to_string()),
            ("nonce", nonce),
            ("voice_id", call.id.clone()),
            ("voice_format", "1".into()),
        ]);
        let path = if translate {
            let model = string(opts, "trans_model", "hunyuan-translation-lite");
            if !matches!(model, "hunyuan-translation-lite" | "hunyuan-translation") {
                return Err("请选择受支持的翻译模型".into());
            }
            params.extend([
                ("source", string(opts, "source", "zh").into()),
                ("target", string(opts, "target", "en").into()),
                ("trans_model", model.into()),
                ("enable_tts", "0".into()),
            ]);
            sign::Path::Translate(&self.creds.app_id)
        } else {
            let engine = string(opts, "engine", "16k_zh");
            if !engine.starts_with("16k_") {
                return Err("本测试台仅发送 16 kHz PCM，请选择对应引擎".into());
            }
            params.extend([
                ("engine_model_type", engine.into()),
                ("needvad", "1".into()),
            ]);
            for key in ["hotword_id", "replace_text_id"] {
                let v = string(opts, key, "");
                if !v.is_empty() {
                    params.insert(key, v.to_owned());
                }
            }
            sign::Path::Realtime(&self.creds.app_id)
        };
        for value in params.values() {
            if value.len() > 256
                || value
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '&' | '=' | '?' | '#'))
            {
                return Err("识别参数包含非法分隔符或过长，请检查引擎和词表 ID".into());
            }
        }
        let (url, _) = path.signed(&params, &self.creds.secret_key);
        let mut ws = self.upgrade(&url, call).await?;
        handshake(&mut ws, call, false).await?;
        let (mut writer, reader) = ws.split();
        // The receiver's bounded queue retains the first frames while the handshake completes.
        // Keep the response reader live during pacing, not only when a new upload is due.
        let read = receive(reader, translate, call);
        tokio::pin!(read);
        let result = tokio::select! {
            biased;
            sent=upload(&mut writer,input,call)=>{
                sent?;
                timeout(Duration::from_secs(16), &mut read).await.map_err(|_|"已结束上传，等待识别终态超时，未重发")??
            }
            ended=&mut read=>{
                ended?;
                return Err("识别服务提前返回终态，未提交不完整转写".into())
            }
        };
        let _ = timeout(Duration::from_millis(400), writer.close()).await;
        Ok(result)
    }
}

fn little_endian(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

// A local, frame-level gate only marks the first voiced frame *sent*. It is not network latency.
fn has_voice(samples: &[i16]) -> bool {
    samples.chunks(320).any(|frame| {
        !frame.is_empty()
            && frame.iter().map(|x| i64::from(*x).pow(2)).sum::<i64>()
                > 160_i64.pow(2) * frame.len() as i64
    })
}

async fn upload(
    writer: &mut SplitSink<Ws, Message>,
    mut input: Receiver<Vec<i16>>,
    call: &Lifetime,
) -> Result<(), String> {
    let mut frame = Vec::with_capacity(FRAME);
    let mut due = Instant::now();
    let mut last = Instant::now();
    let mut count = 0u64;
    let mut marked = false;
    loop {
        let incoming = tokio::time::timeout_at(last + Duration::from_millis(5500), input.recv())
            .await
            .map_err(|_| "音频采集中断超过 5.5 秒，已断开；请检查输入设备并重试")?;
        let eof = incoming.is_none();
        let piece = incoming.unwrap_or_default();
        let mut tail = piece.as_slice();
        while !tail.is_empty() || (eof && !frame.is_empty()) {
            let n = tail.len().min(FRAME - frame.len());
            frame.extend_from_slice(&tail[..n]);
            tail = &tail[n..];
            if frame.len() < FRAME && !eof {
                break;
            }
            tokio::time::sleep_until(due).await;
            let data = little_endian(&frame);
            timeout(
                Duration::from_secs(5),
                writer.send(Message::Binary(data.into())),
            )
            .await
            .map_err(|_| "音频帧上行超时")?
            .map_err(|_| "音频上行失败，检查网络和代理")?;
            let sent = Instant::now();
            if !marked && has_voice(&frame) {
                call.fire("sent", json!({"frame":count,"bytes":frame.len()*2}));
                marked = true;
            }
            if count == 0 {
                call.fire("first_frame", json!({"bytes":frame.len()*2}));
            }
            if count > 0 && sent.duration_since(last) > Duration::from_millis(300) {
                call.fire(
                    "frame_gap",
                    json!({"ms":sent.duration_since(last).as_millis() as u64}),
                );
            }
            last = sent;
            due = sent + FRAME_TIME;
            count += 1;
            frame.clear();
        }
        if eof {
            break;
        }
    }
    if count == 0 {
        return Err("未采集到音频帧，请重试".into());
    }
    timeout(
        Duration::from_secs(4),
        writer.send(Message::Text(r#"{"type":"end"}"#.into())),
    )
    .await
    .map_err(|_| "通知识别结束超时")?
    .map_err(|_| "识别连接已中断，未发送结束帧")?;
    call.fire("end", json!({"frames":count,"voiceDetected":marked}));
    Ok(())
}

#[derive(Default)]
struct Transcript {
    rows: Vec<Segment>,
    first: bool,
}
#[derive(Default, Clone, PartialEq)]
struct Segment {
    key: String,
    index: Option<u64>,
    text: String,
    translated: String,
    stable: bool,
}

impl Transcript {
    fn update(&mut self, msg: &Value, translate: bool) -> Result<bool, String> {
        let Some(row) = msg.get("result").filter(|r| r.is_object()) else {
            return Ok(false);
        };
        let (key, index, text, translation, stable) = if translate {
            let id = string(msg, "sentence_id", string(row, "sentence_id", ""));
            if id.is_empty() {
                return Err("翻译消息缺少 sentence_id，无法去重".into());
            }
            (
                id.to_owned(),
                None,
                string(row, "source_text", ""),
                string(row, "target_text", ""),
                row["sentence_end"] == true || row["sentence_end"] == 1,
            )
        } else {
            let index = number(&row["index"]).ok_or("识别消息缺少 index，无法去重")?;
            let kind = number(&row["slice_type"]).ok_or("识别消息缺少分段类型")?;
            if kind > 2 {
                return Err("未知识别分段类型".into());
            }
            (
                index.to_string(),
                Some(index),
                string(row, "voice_text_str", ""),
                "",
                kind == 2,
            )
        };
        let pos = self.rows.iter().position(|x| x.key == key);
        let prev = pos.map(|i| self.rows[i].clone()).unwrap_or_default();
        if prev.stable && !stable {
            return Ok(false);
        }
        // Explicit empty ASR final does not promote an interim hypothesis to accepted text.
        // Translation updates may carry one side only; retain the other side for that sentence.
        let next = Segment {
            key,
            index,
            stable,
            text: if translate && !row.get("source_text").is_some_and(Value::is_string) {
                prev.text.clone()
            } else {
                text.to_owned()
            },
            translated: if translate && !row.get("target_text").is_some_and(Value::is_string) {
                prev.translated.clone()
            } else {
                translation.to_owned()
            },
        };
        if prev == next {
            return Ok(false);
        }
        if let Some(i) = pos {
            self.rows[i] = next;
        } else {
            self.rows.push(next);
            if !translate {
                self.rows.sort_by_key(|r| r.index);
            }
        }
        Ok(true)
    }

    fn joined(&self, stable_only: bool) -> (String, String) {
        let mut src = String::new();
        let mut target = String::new();
        for row in self.rows.iter().filter(|r| !stable_only || r.stable) {
            join(&mut src, &row.text);
            join(&mut target, &row.translated);
        }
        (src, target)
    }
}

fn join(dst: &mut String, s: &str) {
    if dst.ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '!' | '?'))
        && s.starts_with(|c: char| c.is_ascii_alphanumeric())
    {
        dst.push(' ')
    }
    dst.push_str(s);
}

async fn receive(
    mut reader: SplitStream<Ws>,
    translate: bool,
    call: &Lifetime,
) -> Result<Value, String> {
    let mut collected = Transcript::default();
    while let Some(frame) = reader.next().await {
        let msg = match frame.map_err(|_| "识别连接异常中断，已保留已有转写")? {
            Message::Text(data) => serde_json::from_str::<Value>(&data)
                .map_err(|_| "识别服务返回的控制消息无法解析")?,
            Message::Ping(_) | Message::Pong(_) => continue,
            Message::Close(_) => break,
            _ => return Err("识别服务返回了意外的非文本数据".into()),
        };
        check_message(&msg, call.channel, &call.id)?;
        if collected.update(&msg, translate)? {
            let (text, translation) = collected.joined(false);
            let stable = if translate {
                msg["result"]["sentence_end"] == true || msg["result"]["sentence_end"] == 1
            } else {
                msg["result"]["slice_type"] == 2
            };
            let nonempty = if translate {
                !translation.trim().is_empty()
            } else {
                !text.trim().is_empty()
            };
            if !collected.first && nonempty {
                call.fire("first", json!({"finalOnly":stable}));
                collected.first = true;
            }
            call.fire(
                if stable { "stable" } else { "interim" },
                json!({"text":text,"translation":translation,"stable":stable}),
            );
        }
        if msg["final"] == 1 {
            let (text, translation) = collected.joined(true);
            if translate && translation.trim().is_empty() {
                return Err(format!(
                    "翻译结束但没有稳定译文，请检查语言与录音（ID: {}）",
                    call.id
                ));
            }
            if !translate && text.trim().is_empty() {
                return Err(format!(
                    "识别结束但没有有效定稿，请检查输入电平后重试（ID: {}）",
                    call.id
                ));
            }
            let v =
                json!({"text":text,"translation":translation,"requestId":call.id,"stable":true});
            call.fire("final", v.clone());
            return Ok(v);
        }
    }
    Err("未收到 final=1，不能把临时文字当作最终结果".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_wins_over_late_updates_and_sort_order() {
        let mut ts = Transcript::default();
        for (index, kind, text) in [
            (1, 2, "后"),
            (0, 0, "临"),
            (0, 1, "临时"),
            (0, 2, "前"),
            (0, 1, "迟到"),
            (0, 2, "前"),
        ] {
            let msg = json!({"result":{"index":index,"slice_type":kind,"voice_text_str":text}});
            ts.update(&msg, false).unwrap();
        }
        assert_eq!(ts.joined(true).0, "前后");
        assert_eq!(ts.rows.len(), 2);
    }
    #[test]
    fn unfinished_hypotheses_are_not_submitted() {
        let mut ts = Transcript::default();
        ts.update(
            &json!({"result":{"index":0,"slice_type":1,"voice_text_str":"猜测"}}),
            false,
        )
        .unwrap();
        assert_eq!(ts.joined(true).0, "");
        assert_eq!(ts.joined(false).0, "猜测");
    }
    #[test]
    fn translation_preserves_sentence_order_not_uuid_order() {
        let mut ts = Transcript::default();
        for (id, text, en, done) in [
            ("z", "你", "He", false),
            ("a", "世界", "World", true),
            ("z", "你好", "Hello", true),
        ] {
            ts.update(&json!({"sentence_id":id,"result":{"source_text":text,"target_text":en,"sentence_end":done}}),true).unwrap();
        }
        assert_eq!(ts.joined(true), ("你好世界".into(), "Hello World".into()));
    }
    #[test]
    fn pcm_endianness_and_gate() {
        assert_eq!(little_endian(&[-32768, 1, 32767]), [0, 128, 1, 0, 255, 127]);
        assert_eq!(little_endian(&[0; FRAME]).len(), 6400);
        assert!(!has_voice(&[0; FRAME]));
        assert!(has_voice(&[500; 320]));
    }
}

#[cfg(test)]
mod wire_tests {
    use super::*;
    #[tokio::test]
    async fn uploads_are_paced_and_remainder_is_not_lost() {
        let (client, mut peer) = wire_test::pair().await;
        let (mut writer, _reader) = client.split();
        let call = Lifetime::new(Arc::new(|_, _| {}), "asr");
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        tx.send(vec![900; 319]).await.unwrap();
        tx.send(vec![901; FRAME * 2 + 13 - 319]).await.unwrap();
        drop(tx);
        let server = async {
            let mut lengths = Vec::new();
            let mut stamps = Vec::new();
            loop {
                match peer.next().await.unwrap().unwrap() {
                    Message::Binary(bytes) => {
                        lengths.push(bytes.len());
                        stamps.push(Instant::now())
                    }
                    Message::Text(s) => {
                        assert_eq!(s.as_str(), r#"{"type":"end"}"#);
                        break;
                    }
                    _ => panic!("unexpected frame"),
                }
            }
            assert_eq!(lengths, [6400, 6400, 26]);
            assert!(stamps[2].duration_since(stamps[0]) >= Duration::from_millis(340));
        };
        timeout(Duration::from_secs(4), async {
            let (r, ()) = tokio::join!(upload(&mut writer, rx, &call), server);
            r.unwrap();
        })
        .await
        .unwrap();
        assert!(call.sent.get().is_some());
    }
    #[tokio::test]
    async fn translation_needs_a_translation_not_just_source() {
        let (client, mut peer) = wire_test::pair().await;
        let (_writer, reader) = client.split();
        let call = Lifetime::new(Arc::new(|_, _| {}), "translate");
        peer.send(Message::Text(
            json!({"code":0,"sentence_id":"a","result":{"source_text":"你好","sentence_end":true}})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        peer.send(Message::Text(
            json!({"code":0,"final":1}).to_string().into(),
        ))
        .await
        .unwrap();
        let r = receive(reader, true, &call).await;
        assert!(r.is_err());
        assert!(call.first.get().is_none());
    }
}
