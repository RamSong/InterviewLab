//! Tencent Cloud signatures. Time here is UNIX seconds, never used for latency.
use super::*;
use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fmt::Write,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) const CONTENT: &str = "application/json; charset=utf-8";
pub(super) type Params = BTreeMap<&'static str, String>;

pub(super) fn now() -> Result<u64, String> {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Windows 时间异常，请同步系统时钟")?
        .as_secs();
    if !(1_577_836_800..4_102_444_800).contains(&secs) {
        return Err("系统时间超出有效范围，请同步时钟".into());
    }
    Ok(secs)
}

// UTC civil date from whole days since 1970-01-01; deliberately independent of local timezone.
fn utc_day(secs: u64) -> String {
    let mut days = secs / 86400;
    let mut year = 1970;
    loop {
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let n = if leap { 366 } else { 365 };
        if days < n {
            for (m, len) in [
                31,
                if leap { 29 } else { 28 },
                31,
                30,
                31,
                30,
                31,
                31,
                30,
                31,
                30,
                31,
            ]
            .into_iter()
            .enumerate()
            {
                if days < len {
                    return format!("{year:04}-{:02}-{:02}", m + 1, days + 1);
                }
                days -= len;
            }
            unreachable!();
        }
        days -= n;
        year += 1;
    }
}

fn mac256(key: &[u8], input: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts every key length");
    mac.update(input.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(s, "{b:02x}");
    }
    s
}

pub(super) fn tc3(
    creds: &Credentials,
    service: &str,
    action: &str,
    ts: u64,
    payload: &[u8],
) -> String {
    let date = utc_day(ts);
    let headers = "content-type;host;x-tc-action";
    let host = format!("{service}.tencentcloudapi.com");
    let canonical = format!(
        "POST\n/\n\ncontent-type:{CONTENT}\nhost:{host}\nx-tc-action:{}\n\n{headers}\n{:x}",
        action.to_ascii_lowercase(),
        Sha256::digest(payload)
    );
    let scope = format!("{date}/{service}/tc3_request");
    let source = format!(
        "TC3-HMAC-SHA256\n{ts}\n{scope}\n{:x}",
        Sha256::digest(canonical.as_bytes())
    );
    let k_date = mac256(format!("TC3{}", creds.secret_key).as_bytes(), &date);
    let k_service = mac256(&k_date, service);
    let k_request = mac256(&k_service, "tc3_request");
    let signature = hex(&mac256(&k_request, &source));
    format!(
        "TC3-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={headers}, Signature={signature}",
        creds.secret_id
    )
}

fn encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            encoded.push(b as char)
        } else {
            let _ = write!(encoded, "%{b:02X}");
        }
    }
    encoded
}

#[derive(Clone, Copy)]
pub(super) enum Path<'a> {
    Realtime(&'a str),
    Translate(&'a str),
    Flash(&'a str),
    Tts,
    TtsV2,
}

impl Path<'_> {
    fn host_path(&self) -> String {
        match self {
            Self::Realtime(id) => format!("asr.cloud.tencent.com/asr/v2/{id}"),
            Self::Translate(id) => format!("asr.cloud.tencent.com/asr/speech_translate/{id}"),
            Self::Flash(id) => format!("asr.cloud.tencent.com/asr/flash/v1/{id}"),
            Self::Tts => "tts.cloud.tencent.com/stream_ws".into(),
            Self::TtsV2 => "tts.cloud.tencent.com/stream_wsv2".into(),
        }
    }
    fn query(params: &Params, encoded: bool) -> String {
        params
            .iter()
            .map(|(k, v)| {
                if encoded {
                    format!("{k}={}", encode(v))
                } else {
                    format!("{k}={v}")
                }
            })
            .collect::<Vec<_>>()
            .join("&")
    }
    fn canonical(&self, params: &Params) -> String {
        let method = match self {
            Self::Flash(_) => "POST",
            Self::Tts | Self::TtsV2 => "GET",
            _ => "",
        };
        format!(
            "{method}{}?{}",
            self.host_path(),
            Self::query(params, false)
        )
    }
    pub(super) fn signed(&self, params: &Params, key: &str) -> (String, String) {
        let mut mac =
            Hmac::<Sha1>::new_from_slice(key.as_bytes()).expect("HMAC accepts every key length");
        mac.update(self.canonical(params).as_bytes());
        let sig = B64.encode(mac.finalize().into_bytes());
        let host = self.host_path();
        let query = Self::query(params, true);
        if matches!(self, Self::Flash(_)) {
            (format!("https://{host}?{query}"), sig)
        } else {
            let field = if matches!(self, Self::Tts | Self::TtsV2) {
                "Signature"
            } else {
                "signature"
            };
            (
                format!("wss://{host}?{query}&{field}={}", encode(&sig)),
                sig,
            )
        }
    }
}

pub(super) fn check_callback(app_id: &str, sign_token: &str, raw: &[u8], supplied: &str) -> bool {
    let mut hasher = Sha256::new();
    hasher.update(app_id.as_bytes());
    hasher.update(sign_token.as_bytes());
    hasher.update(raw);
    let expected = hex(&hasher.finalize());
    let value = supplied.trim().to_ascii_lowercase();
    value.len() == 64
        && expected
            .as_bytes()
            .iter()
            .zip(value.bytes())
            .fold(0u8, |diff, (a, b)| diff | (*a ^ b))
            == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn china_midnight_is_not_utc_midnight() {
        assert_eq!(utc_day(1_700_000_000), "2023-11-14");
        assert_eq!(utc_day(1_709_164_800), "2024-02-29");
        assert_eq!(utc_day(1_709_251_200), "2024-03-01");
    }
    // Independently calculated with Node crypto HMAC, fixed clock, fictional keys.
    #[test]
    fn tc3_matches_bytes() {
        let c = Credentials {
            app_id: String::new(),
            secret_id: "fake-id".into(),
            secret_key: "fake-key".into(),
        };
        let h = tc3(
            &c,
            "tts",
            "TextToVoice",
            1_700_000_000,
            r#"{"Text":"测试"}"#.as_bytes(),
        );
        assert_eq!(h,"TC3-HMAC-SHA256 Credential=fake-id/2023-11-14/tts/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=05455ea3581f80013faf886f5673b8ca0e4bf9720a9992f413a5b1b09acd4d49");
        assert_ne!(
            h,
            tc3(
                &c,
                "tts",
                "TextToVoice",
                1_700_000_000,
                r#"{ "Text":"测试"}"#.as_bytes()
            )
        );
    }
    #[test]
    fn signs_raw_then_encodes_each_component_exactly_once() {
        let cases=[
            (Path::Realtime("123"),[("voice_format","1"),("engine_model_type","16k_zh")],"asr.cloud.tencent.com/asr/v2/123?engine_model_type=16k_zh&voice_format=1","/XUFuB79aJmKdK9DsvA2+BMOxwc="),
            (Path::Translate("123"),[("target","en"),("source","zh")],"asr.cloud.tencent.com/asr/speech_translate/123?source=zh&target=en","/EFnI5OSBTt9h2OGZwtECLUj+xw="),
            (Path::Flash("123"),[("engine_type","16k_zh"),("voice_format","wav")],"POSTasr.cloud.tencent.com/asr/flash/v1/123?engine_type=16k_zh&voice_format=wav","T9nND/ctQX723R6XF+pVLfFN+V4="),
            (Path::Tts,[("Text","测试 +/="),("Action","TextToStreamAudioWS")],"GETtts.cloud.tencent.com/stream_ws?Action=TextToStreamAudioWS&Text=测试 +/=","iachJoM3Ct+n86n0TQcDmCf/2KM="),
            (Path::TtsV2,[("VoiceType","101001"),("Action","TextToStreamAudioWSv2")],"GETtts.cloud.tencent.com/stream_wsv2?Action=TextToStreamAudioWSv2&VoiceType=101001","FZcjqXSlOfWLFXVizqE+ME/mYsg="),
        ];
        for (path, p, raw, sig) in cases {
            let params = p.into_iter().map(|(k, v)| (k, v.to_owned())).collect();
            assert_eq!(path.canonical(&params), raw);
            let (url, actual) = path.signed(&params, "fake-key");
            assert_eq!(actual, sig);
            assert!(!url.contains("%25"));
            match path {
                Path::Flash(_) => assert!(!url.contains("ignature=")),
                Path::Realtime(_) | Path::Translate(_) => assert!(url.contains("&signature=")),
                Path::Tts => {
                    assert!(url.contains("Text=%E6%B5%8B%E8%AF%95%20%2B%2F%3D&Signature="))
                }
                Path::TtsV2 => assert!(url.contains("&Signature=")),
            }
        }
    }
    #[test]
    fn callback_is_byte_sensitive() {
        let sig = "a8f5bfe660e12d3ec22895b9d12bfc1944edf1aaa7b2bfc8ff8d4b6238a036b0";
        let raw = r#"{"TaskId":12, "Result":[{"Text":"测试"}]}"#;
        assert!(check_callback("123", "test-token", raw.as_bytes(), sig));
        assert!(!check_callback(
            "123",
            "test-token",
            raw.replace(' ', "").as_bytes(),
            sig
        ));
        assert!(!check_callback("124", "test-token", raw.as_bytes(), sig));
    }
}
