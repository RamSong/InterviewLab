use crate::{net::Net, settings::strval};
use futures_util::StreamExt;
use serde_json::{json, Value};
fn endpoint(config: &Value, tail: &str) -> Result<String, String> {
    let root = strval(config, "base_url").trim_end_matches('/');
    let u = crate::net::checked(root, &["http", "https"])?;
    if u.query().is_some() {
        return Err("模型 API 根地址不可含查询参数".into());
    }
    Ok(format!("{root}/{tail}"))
}
pub fn configured(v: &Value) -> bool {
    !strval(v, "base_url").is_empty() && !strval(v, "model").is_empty()
}
fn network(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "模型请求超时"
    } else if e.is_connect() {
        "模型网关连接失败；检查服务、路由与证书"
    } else {
        "模型响应读取失败"
    }
    .into()
}
fn status(s: reqwest::StatusCode) -> String {
    format!(
        "模型网关 HTTP {}：{}",
        s.as_u16(),
        match s.as_u16() {
            401 | 403 => "检查认证与权限",
            404 => "检查根路径和模型 ID",
            429 => "检查网关限流或额度",
            400 | 422 => "检查模型和可选参数",
            500..=599 => "网关或上游错误",
            300..=399 => "未跟随重定向，避免凭据外传",
            _ => "请求未通过",
        }
    )
}
fn auth(req: reqwest::RequestBuilder, cfg: &Value) -> reqwest::RequestBuilder {
    let key = strval(cfg, "api_key");
    if key.is_empty() {
        req
    } else {
        req.bearer_auth(key)
    }
}
pub async fn models(net: &Net, cfg: &Value) -> Result<Vec<String>, String> {
    let (req, _) = net
        .request(reqwest::Method::GET, &endpoint(cfg, "models")?)
        .await?;
    let resp = auth(req, cfg).send().await.map_err(network)?;
    if !resp.status().is_success() {
        return Err(status(resp.status()));
    }
    let v: Value = resp.json().await.map_err(|_| "模型列表不是有效 JSON")?;
    let d = v["data"]
        .as_array()
        .ok_or("模型列表格式不受支持；仍可手工填入模型 ID")?;
    Ok(d.iter()
        .filter_map(|v| v["id"].as_str().map(str::to_owned))
        .take(500)
        .collect())
}
pub async fn stream<F, G>(
    net: &Net,
    cfg: &Value,
    mut messages: Vec<Value>,
    mut ev: F,
    mut out: G,
) -> Result<String, String>
where
    F: FnMut(&str, Value),
    G: FnMut(&str),
{
    if !configured(cfg) {
        return Err("未配置模型的 Base URL 或模型 ID".into());
    }
    let prompt = strval(cfg, "system_prompt");
    if !prompt.is_empty() {
        messages.insert(0, json!({"role":"system","content":prompt}));
    }
    let mut body = json!({"model":strval(cfg,"model"),"messages":messages,"stream":true});
    if let Some(n) = cfg["max_tokens"].as_u64().filter(|&n| n > 0) {
        body[if cfg["token_field"] == "max_completion_tokens" {
            "max_completion_tokens"
        } else {
            "max_tokens"
        }] = json!(n);
    }
    if let v @ ("minimal" | "low" | "medium" | "high" | "xhigh" | "none") =
        strval(cfg, "reasoning_effort")
    {
        body["reasoning_effort"] = json!(v);
    }
    let (req, route) = net
        .request(reqwest::Method::POST, &endpoint(cfg, "chat/completions")?)
        .await?;
    ev("model_req", json!({"route":route.to_string()}));
    let resp = auth(req, cfg).json(&body).send().await.map_err(network)?;
    ev("model_headers", json!({"http":resp.status().as_u16()}));
    if !resp.status().is_success() {
        return Err(status(resp.status()));
    }
    let is_sse = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.to_ascii_lowercase().contains("text/event-stream"));
    if !is_sse {
        let v: Value = resp
            .json()
            .await
            .map_err(|_| "未收到 SSE 或有效的非流式 JSON")?;
        let s = v["choices"][0]["message"]["content"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("非流式响应没有可见正文")?;
        ev("model_first", json!({"streaming":false}));
        out(s);
        ev(
            "model_done",
            json!({"streaming":false,"tokens":v["usage"]["completion_tokens"]}),
        );
        return Ok(s.into());
    }
    let mut stream = resp.bytes_stream();
    let mut raw = Vec::new();
    let mut data = Vec::<String>::new();
    let mut total = String::new();
    let (mut event_seen, mut finish, mut done_marker, mut tokens) = (false, false, false, None);
    fn handle<F: FnMut(&str, Value), G: FnMut(&str)>(
        data: &mut Vec<String>,
        total: &mut String,
        event_seen: &mut bool,
        finish: &mut bool,
        done_marker: &mut bool,
        tokens: &mut Option<u64>,
        ev: &mut F,
        out: &mut G,
    ) -> Result<(), String> {
        if data.is_empty() {
            return Ok(());
        }
        let s = data.join("\n");
        data.clear();
        if !*event_seen {
            ev("model_event", json!({}));
            *event_seen = true;
        }
        if s.trim() == "[DONE]" {
            *finish = true;
            *done_marker = true;
            return Ok(());
        }
        let v: Value = serde_json::from_str(&s).map_err(|_| "模型 SSE 事件不是有效 JSON")?;
        if !v["error"].is_null() {
            return Err("模型以 SSE 返回了业务错误".into());
        }
        if let Some(t) = v["usage"]["completion_tokens"].as_u64() {
            *tokens = Some(t);
        }
        if !v["choices"][0]["finish_reason"].is_null() {
            *finish = true;
        }
        if let Some(s) = v["choices"][0]["delta"]["content"].as_str() {
            if total.trim().is_empty() && !s.trim().is_empty() {
                ev("model_first", json!({"streaming":true}));
            }
            if total.len() + s.len() > 256_000 {
                return Err("模型正文超出本地上限".into());
            }
            total.push_str(s);
            out(s);
        }
        Ok(())
    }
    while let Some(chunk) = stream.next().await {
        raw.extend_from_slice(&chunk.map_err(network)?);
        if raw.len() > 2_100_000 {
            return Err("单条 SSE 事件过大".into());
        }
        let mut start = 0;
        while let Some(n) = raw[start..].iter().position(|&c| c == b'\n') {
            let end = start + n;
            let line = std::str::from_utf8(&raw[start..end])
                .map_err(|_| "模型 SSE 不是 UTF-8")?
                .trim_end_matches('\r');
            if line.is_empty() {
                handle(
                    &mut data,
                    &mut total,
                    &mut event_seen,
                    &mut finish,
                    &mut done_marker,
                    &mut tokens,
                    &mut ev,
                    &mut out,
                )?;
            } else if let Some(d) = line.strip_prefix("data:") {
                if data.len() >= 1024 {
                    return Err("模型 SSE 事件行数超限".into());
                }
                data.push(d.strip_prefix(' ').unwrap_or(d).to_owned());
            }
            start = end + 1;
        }
        if start > 0 {
            raw.drain(..start);
        }
        if done_marker && raw.is_empty() && data.is_empty() {
            break;
        }
    }
    if let Ok(line) = std::str::from_utf8(&raw) {
        if let Some(d) = line.trim_end_matches('\r').strip_prefix("data:") {
            data.push(d.to_owned());
        }
    }
    handle(
        &mut data,
        &mut total,
        &mut event_seen,
        &mut finish,
        &mut done_marker,
        &mut tokens,
        &mut ev,
        &mut out,
    )?;
    if total.trim().is_empty() {
        return Err("模型没有返回可见正文".into());
    }
    if !finish {
        return Err("模型流提前断开；上面的可见文本已保留".into());
    }
    ev(
        "model_done",
        json!({"streaming":true,"tokens":tokens,"characters":total.chars().count()}),
    );
    Ok(total)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefix_preserved() {
        assert_eq!(
            endpoint(
                &json!({"base_url":"http://localhost:3425/custom/v1/"}),
                "chat/completions"
            )
            .unwrap(),
            "http://localhost:3425/custom/v1/chat/completions"
        );
    }
    #[tokio::test]
    async fn sse_keeps_split_utf8_ignores_reasoning_counts_usage() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;
        let srv = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = srv.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.unwrap();
            let mut req = [0u8; 4096];
            let n = s.read(&mut req).await.unwrap();
            assert!(String::from_utf8_lossy(&req[..n])
                .starts_with("POST /custom/v1/chat/completions HTTP/1.1"));
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").await.unwrap();
            let messages=concat!(
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"reasoning_content\":\"hidden\"}}]}\r\n\r\n",
                ": ping\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\r\n\r\n",
                "data: {\"choices\":[],\"usage\":{\"completion_tokens\":2}}\r\n\r\n",
                "data: [DONE]\r\n\r\n").as_bytes();
            let x = messages.iter().position(|&b| b >= 128).unwrap() + 1;
            for part in [&messages[..x], &messages[x..]] {
                s.write_all(format!("{:X}\r\n", part.len()).as_bytes())
                    .await
                    .unwrap();
                s.write_all(part).await.unwrap();
                s.write_all(b"\r\n").await.unwrap();
                tokio::time::sleep(std::time::Duration::from_millis(8)).await;
            }
            let _ = s.write_all(b"0\r\n\r\n").await;
        });
        let mut output = String::new();
        let mut events = Vec::new();
        let cfg = json!({"base_url":format!("http://{addr}/custom/v1"),"model":"synthetic"});
        let answer = stream(
            &Net::new(false, 5),
            &cfg,
            vec![json!({"role":"user","content":"fixture"})],
            |k, v| events.push((k.to_owned(), v)),
            |v| output.push_str(v),
        )
        .await
        .unwrap();
        assert_eq!(answer, "你好");
        assert_eq!(output, "你好");
        assert_eq!(events.iter().filter(|(k, _)| k == "model_first").count(), 1);
        assert_eq!(events.last().unwrap().1["tokens"], 2);
        server.await.unwrap();
    }
}
