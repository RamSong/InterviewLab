use serde_json::{json, Value};
use std::{fs, path::Path};
pub fn defaults() -> Value {
    json!({
        "app_id":"","secret_id":"","secret_key":"",
        "base_url":"","api_key":"","model":"",
        "asr_mode":"realtime","engine":"16k_zh","silence_ms":650,"voice_type":101001,
        "speed":0,"volume":0,"sample_rate":16000,"auto_read":false,"auto_interrupt":false,
        "source":"zh","target":"en","trans_model":"hunyuan-translation-lite",
        "proxy":"direct","timeout_s":45,"max_tokens":0,"remember":false
    })
}
pub fn is_private(k: &str) -> bool {
    [
        "secret_id",
        "secret_key",
        "api_key",
        "stream_url",
        "callback_url",
        "sign_token",
        "base_url",
        "system_prompt",
    ]
    .iter()
    .any(|s| k == *s || k.ends_with(&format!("_{s}")))
}
pub fn public(v: &Value) -> Value {
    let mut out = v.clone();
    if let Some(o) = out.as_object_mut() {
        let keys: Vec<_> = o.keys().filter(|k| is_private(k)).cloned().collect();
        for k in keys {
            let x = o
                .remove(&k)
                .and_then(|x| x.as_str().map(str::to_owned))
                .unwrap_or_default();
            o.insert(format!("has_{k}"), json!(!x.is_empty()));
            if k == "base_url" && !x.is_empty() {
                o.insert("insecure_url".into(), json!(x.starts_with("http://")));
            }
        }
    }
    out
}
pub fn merge(v: &mut Value, input: &Value) -> Result<(), String> {
    let Some(obj) = input.as_object() else {
        return Err("设置格式无效".into());
    };
    let mut next = v.clone();
    for (k, x) in obj {
        if k.starts_with("has_") || k == "insecure_url" {
            continue;
        }
        if k.len() > 64
            || x.is_array()
            || x.is_object()
            || x.as_str().map_or(false, |s| s.len() > 16000)
        {
            return Err("设置字段超出限制".into());
        }
        next[k] = x.clone();
    }
    let url = strval(&next, "base_url");
    if !url.is_empty() {
        let u = crate::net::checked(url, &["http", "https"])?;
        if u.query().is_some() {
            return Err("模型 API 根地址不能包含查询参数".into());
        }
    }
    if !["", "direct", "system"].contains(&strval(&next, "proxy")) {
        return Err("无效网络模式".into());
    }
    *v = next;
    Ok(())
}
pub fn strval<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
pub fn credentials(v: &Value, scope: &str) -> crate::tencent::Credentials {
    let prefix = if v[format!("{scope}_override")].as_bool() == Some(true) {
        format!("{scope}_")
    } else {
        String::new()
    };
    let get = |k: &str| strval(v, &format!("{prefix}{k}")).to_owned();
    crate::tencent::Credentials {
        app_id: get("app_id"),
        secret_id: get("secret_id"),
        secret_key: get("secret_key"),
    }
}
pub fn configured(v: &Value, scope: &str, app: bool) -> bool {
    let c = credentials(v, scope);
    !c.secret_id.is_empty()
        && !c.secret_key.is_empty()
        && (!app || (!c.app_id.is_empty() && c.app_id.bytes().all(|c| c.is_ascii_digit())))
}
pub fn import(path: &Path, v: &mut Value) -> Result<(), String> {
    let raw =
        fs::read_to_string(path).map_err(|_| "找不到项目旁的 模型和腾讯云.txt，或不是 UTF-8")?;
    let raw = raw.trim_start_matches('\u{feff}');
    let mut data = json!({});
    for line in raw.lines() {
        if let Some((k, x)) = line.split_once('=') {
            let k = k.trim().to_ascii_lowercase();
            if [
                "app_id",
                "secret_id",
                "secret_key",
                "base_url",
                "api_key",
                "model",
            ]
            .contains(&k.as_str())
            {
                data[k] = json!(x.trim());
            }
        }
    }
    let lines: Vec<_> = raw.lines().map(str::trim).collect();
    let first = lines.first().copied().unwrap_or("");
    let clean = |s: &str| -> String {
        s.split(|c: char| c.is_whitespace() || "，；。".contains(c))
            .next()
            .unwrap_or("")
            .trim()
            .to_owned()
    };
    if let Some(i) = first.find("http") {
        data["base_url"] = json!(clean(&first[i..]));
    }
    if let Some((_, k)) = first.split_once("密钥是") {
        data["api_key"] = json!(clean(k));
    }
    if let Some((_, k)) = first.split_once("模型先用") {
        data["model"] = json!(clean(k));
    }
    for pair in lines.windows(2) {
        let key = match pair[0].to_ascii_lowercase().as_str() {
            "secretid" => "secret_id",
            "secretkey" => "secret_key",
            "appid" => "app_id",
            _ => continue,
        };
        if !pair[1].is_empty()
            && pair[1]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            data[key] = json!(pair[1]);
        }
    }
    if data.as_object().is_none_or(|o| o.is_empty()) {
        return Err("本地配置未发现可导入字段".into());
    }
    merge(v, &data)
}
pub fn load(dir: &Path) -> Result<Value, String> {
    let file = dir.join("settings.dpapi");
    if !file.exists() {
        return Ok(defaults());
    }
    let bytes = fs::read(file).map_err(|_| "读取已保存设置失败")?;
    let raw = dpapi(&bytes, false)?;
    let mut v = defaults();
    merge(
        &mut v,
        &serde_json::from_slice(&raw).map_err(|_| "已保存设置格式无效")?,
    )?;
    Ok(v)
}
pub fn save(dir: &Path, v: &Value) -> Result<(), String> {
    if !v["remember"].as_bool().unwrap_or(false) {
        let mut disk = v.clone();
        if let Some(o) = disk.as_object_mut() {
            o.retain(|k, _| !is_private(k));
        }
        return write(dir, &disk);
    }
    write(dir, v)
}
fn write(dir: &Path, v: &Value) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| "无法创建当前用户设置目录")?;
    let enc = dpapi(&serde_json::to_vec(v).map_err(|_| "设置无法序列化")?, true)?;
    let path = dir.join("settings.dpapi");
    let temp = dir.join(format!("settings-{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&temp, enc).map_err(|_| "无法写入已加密设置")?;
    if fs::rename(&temp, &path).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("无法替换已加密设置".into());
    }
    Ok(())
}
#[cfg(windows)]
fn dpapi(src: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use std::{ffi::c_void, ptr};
    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            i: *const Blob,
            desc: *const u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            o: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            i: *const Blob,
            desc: *mut *mut u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            o: *mut Blob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(p: *mut c_void) -> *mut c_void;
    }
    let input = Blob {
        len: u32::try_from(src.len()).map_err(|_| "设置过大")?,
        data: src.as_ptr() as *mut u8,
    };
    let mut out = Blob {
        len: 0,
        data: ptr::null_mut(),
    };
    unsafe {
        let success = if protect {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                1,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                1,
                &mut out,
            )
        };
        if success == 0 || out.data.is_null() {
            return Err("当前 Windows 用户无法读写 DPAPI 设置".into());
        }
        let result = std::slice::from_raw_parts(out.data, out.len as usize).to_vec();
        if !protect {
            for i in 0..out.len as usize {
                ptr::write_volatile(out.data.add(i), 0);
            }
        }
        LocalFree(out.data.cast());
        Ok(result)
    }
}
#[cfg(not(windows))]
fn dpapi(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("加密持久设置仅支持 Windows".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_every_secret() {
        let p = public(
            &json!({"base_url":"http://host/path","secret_id":"dummy-123","secret_key":"dummy-123","tts_secret_key":"dummy-123","api_key":"dummy-123","callback_url":"http://host/dummy-123","system_prompt":"dummy-123"}),
        );
        assert!(p["has_tts_secret_key"].as_bool().unwrap());
        assert!(!p.to_string().contains("dummy-123"));
        assert!(!p.to_string().contains("host/path"));
    }
}
