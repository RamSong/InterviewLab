use std::{ffi::c_void, fmt, ptr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use url::Url;

pub type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;
#[derive(Clone, Debug)]
pub struct Route(Option<String>);
impl fmt::Display for Route {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}",
            match self.0 {
                Some(_) => "系统代理",
                None => "直连",
            }
        )
    }
}
#[derive(Clone)]
pub struct Net {
    system: bool,
    timeout: Duration,
}
impl Net {
    pub fn new(system: bool, timeout: u64) -> Self {
        Self {
            system,
            timeout: Duration::from_secs(timeout.clamp(3, 180)),
        }
    }
    async fn route(&self, u: &Url) -> Result<Route, String> {
        if !self.system || loopback(u) {
            return Ok(Route(None));
        }
        let mut p = u.clone();
        p.set_query(None);
        p.set_fragment(None);
        match u.scheme() {
            "wss" => {
                let _ = p.set_scheme("https");
            }
            "ws" => {
                let _ = p.set_scheme("http");
            }
            _ => {}
        }
        tokio::time::timeout(
            self.timeout,
            tokio::task::spawn_blocking(move || windows_route(&p)),
        )
        .await
        .map_err(|_| "Windows 系统代理解析超时")?
        .map_err(|_| "Windows 系统代理解析失败")?
    }
    pub async fn request(
        &self,
        method: reqwest::Method,
        url: &str,
    ) -> Result<(reqwest::RequestBuilder, Route), String> {
        let u = checked(url, &["http", "https"])?;
        let route = self.route(&u).await?;
        let mut client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(self.timeout.min(Duration::from_secs(15)))
            .timeout(self.timeout)
            .redirect(reqwest::redirect::Policy::none());
        if let Some(p) = &route.0 {
            client = client.proxy(reqwest::Proxy::all(p).map_err(|_| "不支持该系统代理配置")?);
        }
        let client = client.build().map_err(|_| "不能初始化 HTTPS 客户端")?;
        Ok((client.request(method, u), route))
    }
    pub async fn ws(&self, url: &str) -> Result<(Ws, Route), String> {
        let u = checked(url, &["ws", "wss"])?;
        let route = self.route(&u).await?;
        let ws = tokio::time::timeout(self.timeout, async {
            let host = u.host_str().ok_or("缺少主机名")?;
            let port = u.port_or_known_default().ok_or("缺少端口")?;
            let socket = if let Some(p) = &route.0 {
                let proxy = Url::parse(p).map_err(|_| "系统代理格式无效")?;
                let mut sock = TcpStream::connect((
                    proxy.host_str().ok_or("系统代理主机无效")?,
                    proxy.port_or_known_default().ok_or("系统代理端口无效")?,
                ))
                .await
                .map_err(|_| "连接系统代理失败")?;
                let target = format!("{host}:{port}");
                sock.write_all(
                    format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes(),
                )
                .await
                .map_err(|_| "系统代理 CONNECT 发送失败")?;
                let mut buf = Vec::new();
                while !buf.ends_with(b"\r\n\r\n") {
                    if buf.len() >= 16384 {
                        return Err("系统代理响应过长");
                    }
                    buf.push(sock.read_u8().await.map_err(|_| "系统代理提前关闭")?);
                }
                let status = std::str::from_utf8(&buf)
                    .ok()
                    .and_then(|s| s.split_whitespace().nth(1))
                    .unwrap_or("");
                match status {
                    "200" => {}
                    "407" => return Err("系统代理要求鉴权；此工具不转发 Windows 凭据"),
                    _ => return Err("系统代理拒绝 WebSocket CONNECT"),
                }
                sock
            } else {
                TcpStream::connect((host.trim_matches(&['[', ']'][..]), port))
                    .await
                    .map_err(|_| "WebSocket TCP 连接失败")?
            };
            tokio_tungstenite::client_async_tls(url, socket)
                .await
                .map(|(ws, _)| ws)
                .map_err(|e| match e {
                    tokio_tungstenite::tungstenite::Error::Tls(_) => "WebSocket TLS 校验失败",
                    tokio_tungstenite::tungstenite::Error::Http(_) => "WebSocket 服务拒绝升级",
                    _ => "WebSocket 升级失败",
                })
        })
        .await
        .map_err(|_| "WebSocket 建连超时")??;
        Ok((ws, route))
    }
}
pub fn checked(url: &str, schemes: &[&str]) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|_| "地址格式无效")?;
    if !schemes.contains(&u.scheme())
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
    {
        return Err("地址协议或格式无效".into());
    }
    Ok(u)
}
fn loopback(u: &Url) -> bool {
    match u.host() {
        Some(url::Host::Domain(s)) => {
            s.eq_ignore_ascii_case("localhost") || s.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}
fn wildcard(pattern: &str, s: &str) -> bool {
    let (p, s) = (pattern.to_ascii_lowercase(), s.to_ascii_lowercase());
    let (p, s) = (p.as_bytes(), s.as_bytes());
    let (mut i, mut j, mut star, mut back) = (0, 0, None, 0);
    while j < s.len() {
        if i < p.len() && (p[i] == b'?' || p[i] == s[j]) {
            i += 1;
            j += 1
        } else if p.get(i) == Some(&b'*') {
            star = Some(i);
            i += 1;
            back = j
        } else if let Some(k) = star {
            back += 1;
            j = back;
            i = k + 1
        } else {
            return false;
        }
    }
    p[i..].iter().all(|&c| c == b'*')
}
fn parse_proxy(u: &Url, proxy: &str, bypass: &str) -> Result<Route, String> {
    let host = u.host_str().unwrap_or("");
    let authority = format!("{host}:{}", u.port_or_known_default().unwrap_or(0));
    if bypass
        .split(|c| matches!(c, ';' | ' ' | ','))
        .filter(|s| !s.is_empty())
        .any(|p| {
            if p.eq_ignore_ascii_case("<local>") {
                !host.contains('.') && !host.contains(':')
            } else {
                wildcard(p, host) || wildcard(p, &authority)
            }
        })
    {
        return Ok(Route(None));
    }
    let parts: Vec<_> = proxy
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let protocol = u.scheme();
    let p = parts
        .iter()
        .find_map(|s| {
            s.split_once('=')
                .filter(|(k, _)| k.eq_ignore_ascii_case(protocol))
                .map(|(_, v)| v.trim())
        })
        .or_else(|| parts.iter().find(|s| !s.contains('=')).copied());
    let Some(p) = p else {
        return if parts
            .iter()
            .any(|v| v.to_ascii_lowercase().starts_with("socks="))
        {
            Err("不支持 SOCKS 系统代理".into())
        } else {
            Ok(Route(None))
        };
    };
    if p.eq_ignore_ascii_case("DIRECT") {
        return Ok(Route(None));
    }
    let p = if let Some(v) = p.strip_prefix("PROXY ") {
        v
    } else {
        p
    };
    if p.contains(' ') || p.contains(',') {
        return Err("不支持系统代理的复合或回退路由".into());
    }
    let p = if p.contains("://") {
        p.to_owned()
    } else {
        format!("http://{p}")
    };
    let u = checked(&p, &["http"]).map_err(|_| "不支持该系统代理协议或 URL")?;
    if u.query().is_some() || u.path() != "/" {
        return Err("系统代理地址无效".into());
    }
    Ok(Route(Some(u.into())))
}
#[cfg(windows)]
fn windows_route(u: &Url) -> Result<Route, String> {
    type H = *mut c_void;
    #[repr(C)]
    struct Config {
        auto: i32,
        pac: *mut u16,
        proxy: *mut u16,
        bypass: *mut u16,
    }
    #[repr(C)]
    struct Options {
        flags: u32,
        detect: u32,
        pac: *const u16,
        reserved: H,
        pad: u32,
        logon: i32,
    }
    #[repr(C)]
    struct Info {
        access: u32,
        proxy: *mut u16,
        bypass: *mut u16,
    }
    #[link(name = "winhttp")]
    extern "system" {
        fn WinHttpGetIEProxyConfigForCurrentUser(c: *mut Config) -> i32;
        fn WinHttpOpen(
            agent: *const u16,
            access: u32,
            proxy: *const u16,
            bypass: *const u16,
            flags: u32,
        ) -> H;
        fn WinHttpCloseHandle(h: H) -> i32;
        fn WinHttpGetProxyForUrl(h: H, url: *const u16, o: *mut Options, i: *mut Info) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalFree(p: H) -> H;
        fn GetLastError() -> u32;
    }
    unsafe fn read(p: *mut u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while n < 32768 && *p.add(n) != 0 {
            n += 1
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
    }
    unsafe fn free(p: *mut u16) {
        if !p.is_null() {
            GlobalFree(p.cast());
        }
    }
    unsafe {
        let mut c: Config = std::mem::zeroed();
        if WinHttpGetIEProxyConfigForCurrentUser(&mut c) == 0 {
            return Err(format!("无法读取 Windows 系统代理 ({})", GetLastError()));
        }
        let (p, b) = (read(c.proxy), read(c.bypass));
        free(c.proxy);
        free(c.bypass);
        if c.auto == 0 && c.pac.is_null() {
            return parse_proxy(u, &p, &b);
        }
        let h = WinHttpOpen(ptr::null(), 1, ptr::null(), ptr::null(), 0);
        if h.is_null() {
            free(c.pac);
            return Err("不能打开 Windows PAC 解析器".into());
        }
        let mut opts = Options {
            flags: if !c.pac.is_null() { 2 } else { 1 },
            detect: 3,
            pac: c.pac,
            reserved: ptr::null_mut(),
            pad: 0,
            logon: 0,
        };
        let w: Vec<u16> = u
            .as_str()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut i: Info = std::mem::zeroed();
        let ok = WinHttpGetProxyForUrl(h, w.as_ptr(), &mut opts, &mut i);
        let error = if ok == 0 { GetLastError() } else { 0 };
        WinHttpCloseHandle(h);
        free(c.pac);
        let (p, b) = (read(i.proxy), read(i.bypass));
        free(i.proxy);
        free(i.bypass);
        if ok == 0 {
            return Err(format!("Windows PAC / 自动发现失败 ({error})，未回退直连"));
        }
        if i.access == 1 {
            return Ok(Route(None));
        }
        if p.is_empty() {
            return Err("Windows PAC 未返回可用路由".into());
        }
        parse_proxy(u, &p, &b)
    }
}
#[cfg(not(windows))]
fn windows_route(_: &Url) -> Result<Route, String> {
    Err("系统代理仅支持 Windows".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routing_shared() {
        let u = Url::parse("https://api.example.test:443/v1").unwrap();
        assert!(
            parse_proxy(&u, "http=127.0.0.1:8080;https=127.0.0.1:8081", "   ")
                .unwrap()
                .0
                .unwrap()
                .contains("8081")
        );
        assert!(parse_proxy(&u, "127.0.0.1:8080", "*.example.test")
            .unwrap()
            .0
            .is_none());
        assert!(loopback(&Url::parse("http://[::1]").unwrap()));
        assert!(parse_proxy(&u, "socks=127.0.0.1:1080", "").is_err());
    }
}
