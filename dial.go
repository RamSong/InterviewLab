package main

import (
	"crypto/tls"
	"net"
	"net/http"
	"sync"
	"time"
)

// 连接延迟：对目标 host 建 TCP(+TLS) 连接并计时，缓存 60 秒。
var (
	dialMu    sync.Mutex
	dialCache = map[string]struct {
		at time.Time
		ms float64
	}{}
)

var tlsDialer = &net.Dialer{Timeout: 10 * time.Second}

func splitHostPort(hostport string) (string, string) {
	host, port, err := net.SplitHostPort(hostport)
	if err != nil {
		host = hostport
		port = "443"
	}
	return host, port
}

// dialTLS: 带 TLS 握手的连接延迟测量
var dialTLSOnce sync.Once

func ensureDialTLS() {
	dialTLSOnce.Do(func() {})
}

var _ = tls.Dial // keep import used
var _ = http.DefaultClient
