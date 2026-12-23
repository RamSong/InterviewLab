// InterviewLab Manager. Linux only. All production code and the browser UI live here.
// The UI is compiled in as string constants so go build main.go needs no other assets.
package main

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const version = "1.0.3"
const official = "https://api.github.com"
const MB int64 = 1 << 20
const maxArchive int64 = 600 * MB
const maxExpanded int64 = 2048 * MB
const reserve int64 = 512 * MB
const sessionLifetime = 7 * 24 * time.Hour

var china = time.FixedZone("Asia/Shanghai", 8*3600)
var (
	repoMatch     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$`)
	branchMatch   = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$`)
	workflowMatch = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,90}\.ya?ml$`)
	shaMatch      = regexp.MustCompile(`^[0-9a-f]{40}$`)
	digitMatch    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	nameMatch     = regexp.MustCompile(`^InterviewLab-([A-Za-z0-9_.-]+)-linux-x64-([0-9]{8}-[0-9]{6})-([0-9a-f]{7,40})-r([1-9][0-9]*)-a([1-9][0-9]*)$`)
)

func fail(s string) error    { return errors.New(s) }
func digest(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }
func mac(key string, b []byte) string {
	m := hmac.New(sha256.New, []byte(key))
	m.Write(b)
	return hex.EncodeToString(m.Sum(nil))
}
func rnd() string   { return rand.Text() + rand.Text() }
func stamp() string { return time.Now().In(china).Format("2006-01-02 15:04:05") }
func copyJSON(v any) []byte {
	b, e := json.MarshalIndent(v, "", "  ")
	if e != nil {
		panic(e)
	}
	return append(b, '\n')
}
func writeFile(dst string, b []byte) error {
	dir := filepath.Dir(dst)
	tmp, e := os.CreateTemp(dir, ".write-")
	if e != nil {
		return e
	}
	defer os.Remove(tmp.Name())
	if _, e = tmp.Write(b); e == nil {
		e = tmp.Sync()
	}
	ce := tmp.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	if e = os.Rename(tmp.Name(), dst); e != nil {
		return e
	}
	if d, e := os.Open(dir); e == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}
func save(dst string, v any) error { return writeFile(dst, copyJSON(v)) }
func read(dst string, out any) error {
	b, e := os.ReadFile(dst)
	if e != nil {
		return e
	}
	return json.Unmarshal(b, out)
}
func isDir(d string) bool { s, e := os.Lstat(d); return e == nil && s.IsDir() }
func safeDir(d string) error {
	if e := os.MkdirAll(d, 0700); e != nil {
		return e
	}
	if !isDir(d) {
		return fmt.Errorf("不接受符号链接目录: %s", d)
	}
	return nil
}
func fileOK(f string) bool { i, e := os.Lstat(f); return e == nil && i.Mode().IsRegular() }
func sizeFree(d string) int64 {
	var st syscall.Statfs_t
	if syscall.Statfs(d, &st) != nil {
		return -1
	}
	return int64(st.Bavail) * int64(st.Bsize)
}
func enough(d string, n int64) error {
	if sizeFree(d) < n+reserve {
		return fail("磁盘可用空间不足（至少保留 512 MiB），不会清除历史包")
	}
	return nil
}

// Source is an offline trust anchor. New roots of trust cannot be added through the browser.
type Source struct {
	Repository string `json:"repository"`
	Branch     string `json:"branch"`
	Workflow   string `json:"workflow"`
	BuildJob   string `json:"buildJob"`
	SSHJob     string `json:"sshJob"`
}
type Settings struct {
	Source
	API        string `json:"api"`
	Mode       string `json:"mode"`
	Proxy      string `json:"proxy"`
	Relay      string `json:"relay"`
	Refresh    int    `json:"refreshSeconds"`
	Wait       int    `json:"waitSeconds"`
	AutoDeploy bool   `json:"autoDeploy"`
	AutoStart  bool   `json:"autoStart"`
	AutoFill   bool   `json:"autoFill"`
}
type Config struct {
	Settings
	Trusted       []Source `json:"trustedSources"`
	TrustedAPIs   []string `json:"trustedAPIs"`
	SecureCookie  bool     `json:"secureCookie"`
	HealthPath    string   `json:"healthPath"`
	HealthTimeout int      `json:"healthTimeoutSeconds"`
	Persist       []string `json:"persist"`
}

const latestBranch = "latest"

func interviewLabSource(branch string) Source {
	return Source{"RamSong/InterviewLab", branch, "build-deploy.yml", "💿 编译与打包 Linux x64", "📤 SSH 推送至芜湖测试服务器"}
}
func legacyInterviewLabSource() Source {
	return Source{"RamSong/InterviewLab", "dev", "interviewlab.yml", "Build", "SSH"}
}
func defaults() Config {
	return Config{Settings: Settings{Source: interviewLabSource(latestBranch), API: official, Mode: "direct", Refresh: 30, Wait: 120, AutoDeploy: true, AutoStart: true, AutoFill: true}, Trusted: []Source{interviewLabSource("main"), interviewLabSource("dev")}, TrustedAPIs: []string{official}, HealthPath: "/api/v1/health", HealthTimeout: 30, Persist: []string{"data", "storage", "history", "recordings", "uploads", "database", "db", "var", "prisma/dev.db", ".env", ".env.local"}}
}

// "latest" can select only main/dev of the same offline-allowlisted workflow.
func (c Config) scopes(branch string) bool {
	return c.Branch == branch && branch != latestBranch || c.Branch == latestBranch && (branch == "main" || branch == "dev")
}
func containsSource(sources []Source, source Source) bool {
	for _, s := range sources {
		if s == source {
			return true
		}
	}
	return false
}
func (c Config) allowedSource(branch string) bool {
	if !c.scopes(branch) {
		return false
	}
	s := c.Source
	s.Branch = branch
	return containsSource(c.Trusted, s)
}
func (c Config) branches() []string {
	if c.Branch != latestBranch {
		return []string{c.Branch}
	}
	var branches []string
	for _, branch := range []string{"main", "dev"} {
		if c.allowedSource(branch) {
			branches = append(branches, branch)
		}
	}
	return branches
}

func (c Config) valid() error {
	if len(c.branches()) == 0 || c.Branch != latestBranch && !c.allowedSource(c.Branch) {
		return fail("仓库、分支、工作流或 Job 不在 config.json 的 trustedSources 内，请由维护者先确认")
	}
	if !repoMatch.MatchString(c.Repository) || !branchMatch.MatchString(c.Branch) || strings.Contains(c.Branch, "..") || !workflowMatch.MatchString(c.Workflow) || c.BuildJob == "" || c.SSHJob == "" || c.BuildJob == c.SSHJob || strings.ContainsAny(c.BuildJob+c.SSHJob, "\r\n") {
		return fail("仓库或工作流配置无效；分支名仅支持字母、数字、点、下划线及短横线")
	}
	var ok bool
	for _, a := range c.TrustedAPIs {
		if c.API == a {
			ok = true
		}
	}
	u, e := url.Parse(c.API)
	if !ok || e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.HasSuffix(c.API, "/") {
		return fail("API 需为 trustedAPIs 内的 HTTPS 地址，末尾不带 /")
	}
	switch c.Mode {
	case "direct":
	case "http", "socks5":
		p, e := url.Parse(c.Proxy)
		if e != nil || p.Scheme != c.Mode || p.Hostname() == "" || p.Port() == "" || p.Path != "" || p.RawQuery != "" || p.User != nil || p.Fragment != "" {
			return fail("代理应为 http://地址:端口 或 socks5://地址:端口，不填写凭据")
		}
	default:
		return fail("自建中转仅预留地址，尚未开放传输")
	}
	if c.Relay != "" {
		r, e := url.Parse(c.Relay)
		if e != nil || r.Scheme != "https" || r.Host == "" || r.User != nil || r.RawQuery != "" || r.Fragment != "" {
			return fail("中转预留地址应为不含认证信息的 HTTPS 地址")
		}
	}
	if c.Refresh < 15 || c.Refresh > 3600 || c.Wait < 10 || c.Wait > 86400 || c.HealthTimeout < 2 || c.HealthTimeout > 180 || !strings.HasPrefix(c.HealthPath, "/") || strings.HasPrefix(c.HealthPath, "//") {
		return fail("检查刷新间隔 (15–3600 秒)、补齐等待 (10–86400 秒) 和健康检查设置")
	}
	for _, p := range c.Persist {
		if !validPath(p) {
			return fail("persist 仅接受项目内相对路径")
		}
	}
	return nil
}

type Auth struct {
	Salt, Hash string
	Sessions   map[string]int64
}
type proc struct {
	cmd     *exec.Cmd
	done    chan struct{}
	started time.Time
}
type Perf struct {
	CPU       float64 `json:"cpu"`
	RAM       int64   `json:"ram"`
	RAMTotal  int64   `json:"ramTotal"`
	Disk      int64   `json:"disk"`
	DiskTotal int64   `json:"diskTotal"`
}
type Manager struct {
	home, app, addr   string
	port              int
	mu                sync.RWMutex
	cfg               Config
	token, key        string
	auth              Auth
	failures          map[string][]time.Time
	authMu            sync.Mutex
	remote            Cloud
	nextRemote        time.Time
	refreshing        bool
	missingID         string
	missingSince      time.Time
	dlCancel          context.CancelFunc
	dlStatus          string
	dlBytes, dlTotal  int64
	builds            []Build
	deployed          *Build
	warnings          []string
	lastError         string
	running           *proc
	busy              string
	perf              Perf
	prevCPU, prevIdle uint64
	ingestMu          sync.Mutex
	controlMu         sync.Mutex
	logsMu            sync.Mutex
	sshInboxError     string
	scanned           map[string]string
	known             map[string]cached
	lock              *os.File
}

func (m *Manager) at(p ...string) string { return filepath.Join(append([]string{m.home}, p...)...) }
func (m *Manager) config() Config        { m.mu.RLock(); defer m.mu.RUnlock(); return m.cfg }

func (m *Manager) note(s string) {
	m.logsMu.Lock()
	defer m.logsMu.Unlock()
	f, e := os.OpenFile(m.at("logs", "manager.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if e == nil {
		fmt.Fprintln(f, stamp(), strings.ReplaceAll(s, "\n", " "))
		f.Close()
	}
}
func (m *Manager) report(e error) {
	if e == nil {
		return
	}
	m.mu.Lock()
	m.lastError = e.Error()
	m.mu.Unlock()
	m.note("失败：" + e.Error())
}
func (m *Manager) setup() error {
	if m.app == m.home || strings.HasPrefix(m.app, m.home+"/") || strings.HasPrefix(m.home, m.app+"/") || m.app == "/" || m.home == "/" || m.port < 1 || m.port > 65535 {
		return fail("目录必须独立且端口有效")
	}
	for _, p := range []string{"", "logs", "state", "state/receipts", "state/conflicts", "state/backups", "builds", "incoming", "incoming/ssh", "incoming/download"} {
		if e := safeDir(m.at(p)); e != nil {
			return e
		}
	}
	var e error
	m.lock, e = os.OpenFile(m.at("state", "manager.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	if e = syscall.Flock(int(m.lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return fail("此目录已有运行中的 Manager")
	}
	m.failures = map[string][]time.Time{}
	m.scanned = map[string]string{}
	m.known = map[string]cached{}
	m.cfg = defaults()
	if e = read(m.at("config.json"), &m.cfg); errors.Is(e, os.ErrNotExist) {
		e = save(m.at("config.json"), m.cfg)
	}
	if e != nil {
		return e
	}
	if e = m.cfg.valid(); e != nil {
		return e
	}
	if b, e := os.ReadFile(m.at("state", "github.token")); e == nil {
		m.token = strings.TrimSpace(string(b))
	} else if !errors.Is(e, os.ErrNotExist) {
		return e
	}
	// Local only: protects browser CSRF and the admission receipts in state/.
	// Reuse the old on-disk key only to keep existing sessions and receipts valid.
	keyFile := m.at("state", "internal.key")
	key, e := os.ReadFile(keyFile)
	if errors.Is(e, os.ErrNotExist) {
		key, e = os.ReadFile(m.at("state", "upload.key"))
	}
	if errors.Is(e, os.ErrNotExist) {
		m.key = rnd()
		if e = writeFile(keyFile, []byte(m.key+"\n")); e != nil {
			return e
		}
	} else if e != nil {
		return e
	} else {
		m.key = strings.TrimSpace(string(key))
	}
	if len(m.key) < 32 {
		return fail("本机状态密钥无效")
	}
	if e = read(m.at("state", "auth.json"), &m.auth); e != nil && !errors.Is(e, os.ErrNotExist) {
		return e
	}
	if m.auth.Sessions == nil {
		m.auth.Sessions = map[string]int64{}
	}
	return nil
}
func passwordHash(password, salt string) string {
	key, e := pbkdf2.Key(sha256.New, password, []byte(salt), 600000, 32)
	if e != nil {
		panic(e)
	}
	return hex.EncodeToString(key)
}
func (m *Manager) setPassword(pw string) error {
	if strings.TrimSpace(pw) == "" || len(pw) > 1024 {
		return fail("密码不能为空且不超过 1024 字节")
	}
	salt := rnd()
	m.auth = Auth{salt, passwordHash(pw, salt), map[string]int64{}}
	return save(m.at("state", "auth.json"), m.auth)
}
func terminalPassword() (string, error) {
	var t syscall.Termios
	fd := os.Stdin.Fd()
	ioctl := func(op uintptr, p *syscall.Termios) error {
		_, _, e := syscall.Syscall(syscall.SYS_IOCTL, fd, op, uintptr(unsafe.Pointer(p)))
		if e != 0 {
			return e
		}
		return nil
	}
	if ioctl(syscall.TCGETS, &t) != nil {
		return "", fail("首次运行请在交互终端设置密码，或使用 -init-stdin 从私有标准输入初始化")
	}
	old := t
	t.Lflag &^= syscall.ECHO
	if e := ioctl(syscall.TCSETS, &t); e != nil {
		return "", e
	}
	defer ioctl(syscall.TCSETS, &old)
	scanner := bufio.NewScanner(os.Stdin)
	fmt.Print("设置团队共享密码（不回显）：")
	if !scanner.Scan() {
		return "", fail("未输入密码")
	}
	a := scanner.Text()
	fmt.Print("\n再次输入：")
	if !scanner.Scan() || a != scanner.Text() {
		return "", fail("两次密码不一致")
	}
	fmt.Println()
	return a, nil
}
func (m *Manager) login(remote, pw string) (string, error) {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	now := time.Now()
	ip, _, _ := net.SplitHostPort(remote)
	for k, v := range m.failures {
		for len(v) > 0 && now.Sub(v[0]) > time.Minute {
			v = v[1:]
		}
		if len(v) == 0 {
			delete(m.failures, k)
		} else {
			m.failures[k] = v
		}
	}
	if len(m.failures[ip]) >= 8 || len(m.failures["*"]) >= 40 {
		return "", fail("尝试次数过多，一分钟后再试")
	}
	if subtle.ConstantTimeCompare([]byte(passwordHash(pw, m.auth.Salt)), []byte(m.auth.Hash)) != 1 {
		m.failures[ip] = append(m.failures[ip], now)
		m.failures["*"] = append(m.failures["*"], now)
		return "", fail("密码不正确")
	}
	delete(m.failures, ip)
	for id, v := range m.auth.Sessions {
		if v <= now.Unix() {
			delete(m.auth.Sessions, id)
		}
	}
	if len(m.auth.Sessions) >= 128 {
		var oldest string
		for id, v := range m.auth.Sessions {
			if oldest == "" || m.auth.Sessions[oldest] > v {
				oldest = id
			}
		}
		delete(m.auth.Sessions, oldest)
	}
	id := rnd()
	m.auth.Sessions[digest([]byte(id))] = now.Add(sessionLifetime).Unix()
	return id, save(m.at("state", "auth.json"), m.auth)
}
func (m *Manager) session(r *http.Request) (string, bool) {
	c, e := r.Cookie("ilm_session")
	if e != nil || len(c.Value) < 40 {
		return "", false
	}
	m.authMu.Lock()
	defer m.authMu.Unlock()
	return c.Value, m.auth.Sessions[digest([]byte(c.Value))] > time.Now().Unix()
}
func secure(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
}
func respond(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
func reject(w http.ResponseWriter, status int, e error) {
	respond(w, status, map[string]string{"error": e.Error()})
}
func decode(r *http.Request, out any) error {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return fail("请求格式无效")
	}
	return nil
}
func (m *Manager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	secure(w)
	p := r.URL.Path
	if r.Method == "GET" && (p == "/" || p == "/app.js" || p == "/app.css") {
		data, ct := htmlUI, "text/html"
		if p == "/app.js" {
			data, ct = jsUI, "text/javascript"
		}
		if p == "/app.css" {
			data, ct = cssUI, "text/css"
		}
		w.Header().Set("Content-Type", ct+"; charset=utf-8")
		io.WriteString(w, data)
		return
	}
	if !strings.HasPrefix(p, "/api/") {
		http.NotFound(w, r)
		return
	}
	post := r.Method == "POST"
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	if post {
		origin, e := url.Parse(r.Header.Get("Origin"))
		ct := strings.Split(r.Header.Get("Content-Type"), ";")[0]
		if e != nil || origin.Host != r.Host || origin.User != nil || origin.Path != "" || (origin.Scheme != "https" && origin.Scheme != "http") || ct != "application/json" || r.Header.Get("X-Manager") != "1" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			reject(w, 403, fail("仅允许同源请求"))
			return
		}
		if p == "/api/login" {
			var b struct {
				Password string `json:"password"`
			}
			if e := decode(r, &b); e != nil || len(b.Password) > 1024 {
				reject(w, 400, fail("请输入密码"))
				return
			}
			id, e := m.login(r.RemoteAddr, b.Password)
			if e != nil {
				reject(w, 401, e)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "ilm_session", Value: id, Path: "/", HttpOnly: true, Secure: m.config().SecureCookie || r.TLS != nil || origin.Scheme == "https", SameSite: http.SameSiteStrictMode, MaxAge: int(sessionLifetime.Seconds()), Expires: time.Now().Add(sessionLifetime)})
			respond(w, 200, map[string]bool{"ok": true})
			return
		}
	}
	id, valid := m.session(r)
	if !valid {
		reject(w, 401, fail("请登录"))
		return
	}
	csrf := mac(m.key, []byte("csrf:"+id))
	if !post {
		if r.Method != "GET" || p != "/api/status" {
			reject(w, 405, fail("不支持此操作"))
			return
		}
		respond(w, 200, m.snapshot(csrf))
		return
	}
	if !hmac.Equal([]byte(csrf), []byte(r.Header.Get("X-CSRF-Token"))) {
		reject(w, 403, fail("请刷新页面后重试"))
		return
	}
	var err error
	switch p {
	case "/api/logout":
		m.authMu.Lock()
		delete(m.auth.Sessions, digest([]byte(id)))
		err = save(m.at("state", "auth.json"), m.auth)
		m.authMu.Unlock()
		http.SetCookie(w, &http.Cookie{Name: "ilm_session", Path: "/", HttpOnly: true, MaxAge: -1, SameSite: http.SameSiteStrictMode})
	case "/api/settings":
		var b struct {
			Settings
			Token      string `json:"token"`
			ClearToken bool   `json:"clearToken"`
		}
		if err = decode(r, &b); err == nil {
			err = m.changeSettings(b.Settings, b.Token, b.ClearToken)
		}
	case "/api/refresh":
		err = m.refresh()
	case "/api/download":
		err = m.download()
	case "/api/cancel":
		m.mu.Lock()
		if m.dlCancel != nil {
			m.dlCancel()
		}
		m.mu.Unlock()
	case "/api/control":
		var b struct{ Action, Name string }
		if err = decode(r, &b); err == nil {
			err = m.control(b.Action, b.Name, false)
		}
	default:
		reject(w, 404, fail("未知接口"))
		return
	}
	if err != nil {
		reject(w, 409, err)
		return
	}
	respond(w, 200, map[string]bool{"ok": true})
}
func (m *Manager) changeSettings(s Settings, token string, clear bool) error {
	if !m.controlMu.TryLock() {
		return fail("应用操作未结束，请稍后再试")
	}
	defer m.controlMu.Unlock()
	m.ingestMu.Lock()
	defer m.ingestMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.refreshing || m.dlCancel != nil {
		return fail("正在访问 GitHub，请稍后保存")
	}
	if s.Source != m.cfg.Source && s.AutoDeploy {
		return fail("切换来源前请关闭自动部署；手工验证后再开启")
	}
	c := m.cfg
	c.Settings = s
	if e := c.valid(); e != nil {
		return e
	}
	token = strings.TrimSpace(token)
	if strings.ContainsAny(token, "\r\n \t") || len(token) > 1024 {
		return fail("令牌格式无效")
	}
	if token != "" && s.API != official {
		return fail("仅官方 GitHub API 允许配置令牌")
	}
	if token == "" && !clear {
		token = m.token
	}
	if e := save(m.at("config.json"), c); e != nil {
		return e
	}
	if token != m.token {
		if e := writeFile(m.at("state", "github.token"), []byte(token)); e != nil {
			_ = save(m.at("config.json"), m.cfg)
			return e
		}
	}
	changed := c.Source != m.cfg.Source || s.API != m.cfg.API || token != m.token || s.Mode != m.cfg.Mode || s.Proxy != m.cfg.Proxy
	if changed {
		m.remote = Cloud{}
		m.nextRemote = time.Time{}
		m.missingID = ""
	}
	m.cfg = c
	m.token = token
	return nil
}

// Build storage. The three files are the package; server-side receipts attest provenance, not existence.
type Manifest struct {
	SchemaVersion int    `json:"schemaVersion"`
	Project       string `json:"project"`
	Repository    string `json:"repository"`
	Branch        string `json:"branch"`
	Platform      string `json:"platform"`
	CommitSHA     string `json:"commitSha"`
	RunID         int64  `json:"runId"`
	RunNumber     int64  `json:"runNumber"`
	Attempt       int    `json:"runAttempt"`
	BuiltAt       string `json:"builtAt"`
	Name          string `json:"packageName"`
}

var decimalRunID = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

// The original InterviewLab workflow serializes runId as a decimal JSON string.
func readManifestJSON(data []byte, b *Manifest) error {
	type fields Manifest
	wire := struct {
		*fields
		RunID json.Number `json:"runId"`
	}{fields: (*fields)(b)}
	if e := json.Unmarshal(data, &wire); e != nil {
		return e
	}
	if !decimalRunID.MatchString(wire.RunID.String()) {
		return fail("runId 须为正的十进制整数")
	}
	n, e := wire.RunID.Int64()
	if e != nil {
		return e
	}
	b.RunID = n
	return nil
}

func (b Manifest) id() string { return fmt.Sprintf("%s:%d:%d", b.CommitSHA, b.RunID, b.Attempt) }
func (b Manifest) newerThan(old Manifest) bool {
	return b.RunID > old.RunID || b.RunID == old.RunID && b.Attempt > old.Attempt
}
func (b Manifest) file() string { return b.Name + ".tar.gz" }
func (b Manifest) allowed(c Config) bool {
	return b.Repository == c.Repository && c.allowedSource(b.Branch)
}
func (b Manifest) valid() error {
	t, e := time.Parse(time.RFC3339, b.BuiltAt)
	if e != nil {
		return fail("builtAt 须为带时区的 RFC3339 时间")
	}
	x := nameMatch.FindStringSubmatch(b.Name)
	if b.SchemaVersion != 1 || b.Project != "InterviewLab" || b.Platform != "linux-x64" || !repoMatch.MatchString(b.Repository) || !branchMatch.MatchString(b.Branch) || !shaMatch.MatchString(b.CommitSHA) || b.RunID <= 0 || b.RunNumber <= 0 || b.Attempt <= 0 || x == nil || x[1] != b.Branch || x[2] != t.In(china).Format("20060102-150405") || !strings.HasPrefix(b.CommitSHA, x[3]) || x[4] != fmt.Sprint(b.RunID) || x[5] != fmt.Sprint(b.Attempt) {
		return fail("清单字段、平台、北京时间、SHA 或包名不一致")
	}
	return nil
}

type Build struct {
	Manifest
	Hash     string `json:"sha256"`
	Size     int64  `json:"size"`
	Via      string `json:"via"`
	Trusted  bool   `json:"trusted"`
	Conflict bool   `json:"conflict"`
	Tag      string `json:"-"`
}
type cached struct {
	fingerprint string
	b           Build
	err         error
}
type receipt struct{ Via, Tag, Workflow string }

func (m *Manager) receipt(b Build) string { return m.at("state", "receipts", b.Name+".json") }
func (m *Manager) conflict(b Build) string {
	return m.at("state", "conflicts", digest([]byte(b.id()))+".json")
}
func (m *Manager) trust(b *Build, c Config) {
	b.Trusted = false
	b.Via = "本机 · 未认证"
	var r receipt
	if read(m.receipt(*b), &r) == nil && hmac.Equal([]byte(r.Tag), []byte(mac(m.key, []byte("receipt:"+r.Via+":"+r.Workflow+":"+b.Tag)))) {
		b.Via = r.Via
		// Preserve only the issued legacy receipts for the same selected InterviewLab branch.
		b.Trusted = b.allowed(c) && (r.Workflow == c.Workflow ||
			c.Workflow == interviewLabSource(c.Branch).Workflow && b.Repository == "RamSong/InterviewLab" &&
				b.Branch == "dev" && r.Workflow == legacyInterviewLabSource().Workflow && containsSource(c.Trusted, legacyInterviewLabSource()))
	}
	b.Conflict = fileOK(m.conflict(*b))
	if b.Conflict {
		b.Trusted = false
	}
}
func validPath(p string) bool {
	return fs.ValidPath(p) && p != "." && !strings.ContainsAny(p, "\\:\x00\r\n") && len(p) <= 1024
}
func regular(root *os.Root, name string, maxSize int64) (*os.File, int64, error) {
	if !validPath(name) || strings.Contains(name, "/") {
		return nil, 0, fail("文件名不合法")
	}
	f, e := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if e != nil {
		return nil, 0, e
	}
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() || info.Size() > maxSize || info.Sys().(*syscall.Stat_t).Nlink != 1 {
		f.Close()
		return nil, 0, fmt.Errorf("%s 不是单一普通文件或超过上限", name)
	}
	return f, info.Size(), nil
}
func small(root *os.Root, name string, maxSize int64) ([]byte, error) {
	f, _, e := regular(root, name, maxSize)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, maxSize+1))
	if int64(len(b)) > maxSize {
		return nil, fail("文件过大")
	}
	return b, e
}
func manifest(root *os.Root) (Manifest, []byte, []byte, string, error) {
	var v Manifest
	b, e := small(root, "manifest.json", 32768)
	if e != nil {
		return v, nil, nil, "", e
	}
	if readManifestJSON(b, &v) != nil {
		return v, nil, nil, "", fail("无法解析 manifest.json")
	}
	v.Name = strings.TrimSuffix(v.Name, ".tar.gz")
	if e = v.valid(); e != nil {
		return v, nil, nil, "", e
	}
	sums, e := small(root, "SHA256SUMS", 4096)
	if e != nil {
		return v, nil, nil, "", e
	}
	hash := ""
	mh := ""
	for _, line := range strings.Split(strings.TrimSpace(string(sums)), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 || !digitMatch.MatchString(f[0]) {
			return v, nil, nil, "", fail("SHA256SUMS 格式错误")
		}
		switch strings.TrimPrefix(f[1], "*") {
		case v.file():
			if hash != "" {
				return v, nil, nil, "", fail("校验项重复")
			}
			hash = f[0]
		case "manifest.json":
			if mh != "" || digest(b) != f[0] {
				return v, nil, nil, "", fail("清单校验失败")
			}
			mh = f[0]
		default:
			return v, nil, nil, "", fail("校验清单包含其他文件")
		}
	}
	if hash == "" {
		return v, nil, nil, "", fail("缺少运行包校验值")
	}
	return v, b, sums, hash, nil
}
func saveNew(dst string, r io.Reader, maxSize int64, mode os.FileMode) error {
	f, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if e != nil {
		return e
	}
	n, e := io.Copy(f, io.LimitReader(r, maxSize+1))
	if e == nil && n > maxSize {
		e = fail("写入超过限制")
	}
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	return ce
}
func sensitive(p string) bool {
	n := path.Base(p)
	return n == ".env" || strings.HasPrefix(n, ".env.") && !strings.HasSuffix(n, ".example") || n == ".npmrc" || n == ".git" || strings.HasPrefix(p, ".git/") || strings.Contains(p, "/.git/") || strings.HasSuffix(n, ".pem") || strings.HasSuffix(n, ".key")
}

// Never extract into a live tree. Only regular files and directories are accepted.
// Compression, expanded byte count, entry count and paths are all bounded.
func inspectTar(f *os.File, dst string) error {
	if _, e := f.Seek(0, io.SeekStart); e != nil {
		return e
	}
	buf := bufio.NewReader(f)
	gz, e := gzip.NewReader(buf)
	if e != nil {
		return fail("不是 gzip 运行包")
	}
	defer gz.Close()
	gz.Multistream(false)
	expanded := &io.LimitedReader{R: gz, N: maxExpanded + 128*MB}
	tr := tar.NewReader(expanded)
	seen := map[string]bool{}
	count := 0
	var total int64
	hasStart := false
	for {
		h, e := tr.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return fmt.Errorf("运行包损坏: %w", e)
		}
		count++
		if count > 100000 {
			return fail("运行包文件数超过 100000")
		}
		p := strings.TrimPrefix(h.Name, "./")
		if h.Typeflag == tar.TypeDir {
			p = strings.TrimSuffix(p, "/")
			if p == "" || p == "." {
				continue
			}
		}
		if !validPath(p) || sensitive(p) || seen[p] {
			return fmt.Errorf("禁止的文件路径、敏感文件或重复条目：%.160s", p)
		}
		seen[p] = true
		if h.Size < 0 || h.Size > maxArchive || total > maxExpanded-h.Size {
			return fail("运行包解压尺寸超限")
		}
		total += h.Size
		out := filepath.Join(dst, p)
		switch h.Typeflag {
		case tar.TypeDir:
			if dst != "" {
				if e := os.MkdirAll(out, 0750); e != nil {
					return e
				}
			}
		case tar.TypeReg, tar.TypeRegA:
			var src io.Reader = tr
			if p == "package.json" {
				if h.Size > MB {
					return fail("package.json 过大")
				}
				b, e := io.ReadAll(tr)
				if e != nil {
					return e
				}
				var pkg struct {
					Scripts map[string]string `json:"scripts"`
				}
				if json.Unmarshal(b, &pkg) != nil || strings.TrimSpace(pkg.Scripts["start"]) == "" {
					return fail("运行包根目录 package.json 缺少 start 脚本")
				}
				hasStart = true
				src = bytes.NewReader(b)
			}
			if dst != "" {
				if e := enough(dst, h.Size); e != nil {
					return e
				}
				if e := os.MkdirAll(filepath.Dir(out), 0750); e != nil {
					return e
				}
				mode := os.FileMode(0640)
				if h.Mode&0111 != 0 {
					mode = 0750
				}
				f, e := os.OpenFile(out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
				if e != nil {
					return e
				}
				_, e = io.CopyN(f, src, h.Size)
				ce := f.Close()
				if e != nil {
					return e
				}
				if ce != nil {
					return ce
				}
			} else {
				if _, e := io.Copy(io.Discard, src); e != nil {
					return e
				}
			}
		default:
			return fail("运行包禁止链接、设备或特殊条目；请用随附的 CI 打包工具")
		}
	}
	// Consume legal tar padding so gzip CRC and truncation errors are not ignored.
	tail, e := io.ReadAll(io.LimitReader(expanded, MB+1))
	if e != nil || len(tail) > int(MB) || len(bytes.Trim(tail, "\x00")) != 0 || expanded.N <= 0 {
		return fail("gzip 尾部校验失败或解压超限")
	}
	if _, e := buf.Peek(1); e != io.EOF {
		return fail("禁止拼接 gzip 或附加数据")
	}
	if !hasStart {
		return fail("运行包根目录没有 package.json")
	}
	return nil
}
func inspectDir(dir, dst string) (Build, error) {
	var out Build
	if !isDir(dir) {
		return out, fail("无效目录")
	}
	root, e := os.OpenRoot(dir)
	if e != nil {
		return out, e
	}
	defer root.Close()
	v, b, sums, sum, e := manifest(root)
	if e != nil {
		return out, e
	}
	entries, e := os.ReadDir(dir)
	if e != nil || len(entries) != 3 {
		return out, fail("构建目录必须只有运行包、manifest.json、SHA256SUMS")
	}
	f, n, e := regular(root, v.file(), maxArchive)
	if e != nil {
		return out, e
	}
	defer f.Close()
	h := sha256.New()
	count, e := io.Copy(h, io.LimitReader(f, maxArchive+1))
	if e != nil || count != n || hex.EncodeToString(h.Sum(nil)) != sum {
		return out, fail("运行包 SHA256 校验不匹配")
	}
	if e = inspectTar(f, dst); e != nil {
		return out, e
	}
	return Build{Manifest: v, Hash: sum, Size: n, Tag: digest(b) + ":" + digest(sums) + ":" + sum}, nil
}
func fingerprint(dir string) string {
	if !isDir(dir) {
		return ""
	}
	files, e := os.ReadDir(dir)
	if e != nil || len(files) > 5 {
		return ""
	}
	var s strings.Builder
	for _, f := range files {
		i, e := f.Info()
		if e != nil {
			return ""
		}
		st := i.Sys().(*syscall.Stat_t)
		fmt.Fprintf(&s, "%s:%d:%d:%d:%d;", f.Name(), st.Ino, i.Size(), st.Ctim.Sec, st.Ctim.Nsec)
	}
	return s.String()
}
func (m *Manager) inventoryLocked() {
	cfg := m.config()
	dirs, e := os.ReadDir(m.at("builds"))
	if e != nil {
		m.report(e)
		return
	}
	var warnings []string
	items := []Build{}
	ids := map[string]int{}
	next := map[string]cached{}
	for _, ent := range dirs {
		if !ent.IsDir() || !nameMatch.MatchString(ent.Name()) {
			warnings = append(warnings, "忽略未知目录："+ent.Name())
			continue
		}
		dir := m.at("builds", ent.Name())
		fp := fingerprint(dir)
		item, ok := m.known[ent.Name()]
		if !ok || fp == "" || fp != item.fingerprint {
			item.b, item.err = inspectDir(dir, "")
			item.fingerprint = fp
		}
		next[ent.Name()] = item
		if item.err != nil || item.b.Name != ent.Name() {
			detail := "目录名与清单不符"
			if item.err != nil {
				detail = item.err.Error()
			}
			warnings = append(warnings, ent.Name()+": "+detail)
			continue
		}
		b := item.b
		m.trust(&b, cfg)
		if i, ok := ids[b.id()]; ok {
			if items[i].Hash != b.Hash {
				items[i].Conflict = true
				items[i].Trusted = false
				b.Conflict = true
				b.Trusted = false
				warnings = append(warnings, "相同版本内容冲突："+b.Name)
			} else {
				warnings = append(warnings, "重复目录："+b.Name)
				continue
			}
		}
		ids[b.id()] = len(items)
		items = append(items, b)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].newerThan(items[j].Manifest) })
	m.known = next
	m.mu.Lock()
	m.builds = items
	m.warnings = warnings
	m.mu.Unlock()
}
func (m *Manager) importDir(stage, via string, cfg Config, expected *Run) (bool, error) {
	m.ingestMu.Lock()
	defer m.ingestMu.Unlock()
	if m.config().Source != cfg.Source {
		return false, fail("来源设置已变更，请重试")
	}
	b, e := inspectDir(stage, "")
	if e != nil {
		return false, e
	}
	if !b.allowed(cfg) {
		return false, fail("构建来源与受信仓库或分支不一致")
	}
	if expected != nil && (b.id() != expected.id() || b.RunNumber != expected.Number || b.Name != expected.Artifact.Name) {
		return false, fail("Artifact 清单与可信 GitHub Run 不匹配")
	}
	m.inventoryLocked()
	m.mu.RLock()
	current := m.builds
	m.mu.RUnlock()
	if fileOK(m.conflict(b)) {
		return false, fail("该版本已标记冲突，禁止入库与部署")
	}
	for _, prev := range current {
		if prev.id() != b.id() {
			continue
		}
		if b.Hash != prev.Hash {
			if e := save(m.conflict(b), map[string]string{"existing": prev.Hash, "incoming": b.Hash, "time": stamp()}); e != nil {
				return false, e
			}
			m.inventoryLocked()
			return false, fail("同一版本 SHA256 冲突，保留原文件、禁止部署：" + b.Name)
		}
		if prev.Tag == b.Tag && !prev.Trusted {
			if e = m.mark(b, via, cfg); e != nil {
				return false, e
			}
			m.inventoryLocked()
		}
		m.note("重复，未覆盖：" + b.Name)
		return false, nil
	}
	target := m.at("builds", b.Name)
	if _, e = os.Lstat(target); !errors.Is(e, os.ErrNotExist) {
		return false, fail("同名路径已存在，拒绝覆盖")
	}
	if e = m.mark(b, via, cfg); e != nil {
		return false, e
	}
	if e = os.Rename(stage, target); e != nil {
		return false, e
	}
	m.known[b.Name] = cached{fingerprint(target), b, nil}
	m.inventoryLocked()
	m.note("入库 " + via + "：" + b.Name)
	return true, nil
}
func (m *Manager) mark(b Build, via string, c Config) error {
	return save(m.receipt(b), receipt{via, mac(m.key, []byte("receipt:"+via+":"+c.Workflow+":"+b.Tag)), c.Workflow})
}

// SSH provenance is the private local inbox: only the service/upload Unix user can write.
func privateOwner(info fs.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Uid == uint32(os.Geteuid()) && info.Mode().Perm()&0022 == 0
}

func (m *Manager) sshInbox() error {
	for _, dir := range []string{m.home, m.at("incoming"), m.at("incoming", "ssh")} {
		info, e := os.Lstat(dir)
		if e != nil || !info.IsDir() || !privateOwner(info) {
			return fail("SSH 收件目录须由 Manager Unix 账户持有，且禁止组或其他账户写入；未接收 SSH 包")
		}
	}
	return nil
}

func (m *Manager) sshPackage(dir string) error {
	cfg := m.config()
	if filepath.Dir(dir) != m.at("incoming", "ssh") || !isDir(dir) {
		return fail("不是 Manager SSH 收件目录内的普通目录")
	}
	if e := m.sshInbox(); e != nil {
		return e
	}
	root, e := os.OpenRoot(dir)
	if e != nil {
		return e
	}
	defer root.Close()
	info, e := root.Stat(".")
	if e != nil || !info.IsDir() || !privateOwner(info) {
		return fail("上传子目录必须由 Manager Unix 账户持有，且不能被组或其他账户写入")
	}
	checkFile := func(name string) error {
		info, e := root.Lstat(name)
		if e != nil || !info.Mode().IsRegular() || !privateOwner(info) {
			return fmt.Errorf("%s 缺失、不是普通文件或所有者权限不符合", name)
		}
		return nil
	}
	for _, name := range []string{".ready", "manifest.json", "SHA256SUMS"} {
		if e = checkFile(name); e != nil {
			return e
		}
	}
	// The marker denotes completion only; old nonempty markers remain compatible.
	if _, e = small(root, ".ready", 1024); e != nil {
		return fail("SSH 完成标记超过 1 KiB 或不是普通文件")
	}
	v, b, sums, _, e := manifest(root)
	if e != nil {
		return e
	}
	if !v.allowed(cfg) {
		return fail("SSH 包不是当前配置仓库/分支")
	}
	if e = checkFile(v.file()); e != nil {
		return e
	}
	f, n, e := regular(root, v.file(), maxArchive)
	if e != nil {
		return e
	}
	defer f.Close()
	if e = enough(m.home, n); e != nil {
		return e
	}
	stage, e := os.MkdirTemp(m.at("state"), "stage-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(stage)
	if e = writeFile(filepath.Join(stage, "manifest.json"), b); e != nil {
		return e
	}
	if e = writeFile(filepath.Join(stage, "SHA256SUMS"), sums); e != nil {
		return e
	}
	if e = saveNew(filepath.Join(stage, v.file()), f, n, 0600); e != nil {
		return e
	}
	_, e = m.importDir(stage, "SSH", cfg, nil)
	if e == nil {
		// Only remove the four exactly known temporary files after verified admission.
		for _, name := range []string{".ready", v.file(), "manifest.json", "SHA256SUMS"} {
			_ = root.Remove(name)
		}
		_ = os.Remove(dir)
	}
	return e
}
func (m *Manager) scan() {
	m.ingestMu.Lock()
	m.inventoryLocked()
	m.ingestMu.Unlock()
	if e := m.sshInbox(); e != nil {
		if e.Error() != m.sshInboxError {
			m.sshInboxError = e.Error()
			m.report(e)
		}
		return
	}
	m.sshInboxError = ""
	entries, e := os.ReadDir(m.at("incoming", "ssh"))
	if e != nil {
		m.report(e)
		return
	}
	next := map[string]string{}
	for _, ent := range entries {
		if !ent.IsDir() {
			continue
		}
		d := m.at("incoming", "ssh", ent.Name())
		if !fileOK(filepath.Join(d, ".ready")) {
			continue
		}
		fp := fingerprint(d)
		if prev, ok := m.scanned[d]; ok && prev == fp {
			next[d] = fp
			continue
		}
		if e = m.sshPackage(d); e != nil {
			next[d] = fp
			m.report(fmt.Errorf("接收 %.110s: %w", ent.Name(), e))
		}
	}
	m.scanned = next
}

// GitHub: no access tokens in URLs, logs, redirects, public accelerators or JSON replies.
type Artifact struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	Size    int64  `json:"size_in_bytes"`
	Expired bool   `json:"expired"`
	Digest  string `json:"digest"`
}
type Job struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	Attempt    int    `json:"run_attempt"`
	SHA        string `json:"head_sha"`
	RunID      int64  `json:"run_id"`
}
type Run struct {
	ID         int64  `json:"id"`
	Number     int64  `json:"run_number"`
	Attempt    int    `json:"run_attempt"`
	SHA        string `json:"head_sha"`
	Branch     string `json:"head_branch"`
	Event      string `json:"event"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	Created    string `json:"created_at"`
	Updated    string `json:"updated_at"`
	Path       string `json:"path"`
	Name       string `json:"name"`
	Head       struct {
		Full string `json:"full_name"`
	} `json:"head_repository"`
	Repo struct {
		Full string `json:"full_name"`
	} `json:"repository"`
	Jobs     []Job    `json:"jobs"`
	Build    string   `json:"build"`
	SSH      string   `json:"ssh"`
	Artifact Artifact `json:"artifact"`
}

func (r Run) id() string { return fmt.Sprintf("%s:%d:%d", r.SHA, r.ID, r.Attempt) }
func (r Run) trusted(c Config) bool {
	return r.ID > 0 && r.Number > 0 && r.Attempt > 0 && r.Event == "push" && c.allowedSource(r.Branch) && (r.Path == ".github/workflows/"+c.Workflow || r.Path == ".github/workflows/"+c.Workflow+"@refs/heads/"+r.Branch) && r.Head.Full == c.Repository && r.Repo.Full == c.Repository && shaMatch.MatchString(r.SHA)
}
func (r Run) downloadable() bool {
	return r.Build == "success" && r.Artifact.ID > 0 && !r.Artifact.Expired && r.Artifact.Size > 0 && r.Artifact.Size <= maxArchive+MB
}

func (r Run) laterThan(other Run) bool {
	return r.ID > other.ID || r.ID == other.ID && r.Attempt > other.Attempt
}

type GitBranch struct {
	Branch    string `json:"branch"`
	SHA       string `json:"sha,omitempty"`
	Protected bool   `json:"protected"`
}
type Cloud struct {
	Commit   string      `json:"commit"`
	Branches []GitBranch `json:"branches"`
	Latest   *Run        `json:"latest"`
	Success  *Run        `json:"success"`
	Download *Run        `json:"download"`
	Reached  bool        `json:"reached"`
	Error    string      `json:"error"`
	Info     string      `json:"info"`
	Checked  int64       `json:"checked"`
	Updated  int64       `json:"updated"`
	Latency  int64       `json:"latency"`
	RetryAt  int64       `json:"retryAt"`
}
type Git struct {
	cfg     Config
	token   string
	client  *http.Client
	retryAt int64
	reached bool
}

func newGit(c Config, token string) *Git {
	tr := &http.Transport{MaxIdleConns: 3, IdleConnTimeout: 15 * time.Second, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 18 * time.Second, DialContext: (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}).DialContext}
	if c.Mode == "socks5" || c.Mode == "http" {
		p, _ := url.Parse(c.Proxy)
		tr.Proxy = http.ProxyURL(p)
	}
	return &Git{cfg: c, token: token, client: &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func safeRedirect(raw string) bool {
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" && u.Port() != "443" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "github.com" || strings.HasSuffix(host, ".githubusercontent.com") || strings.HasSuffix(host, ".blob.core.windows.net") || strings.HasSuffix(host, ".actions.githubusercontent.com")
}
func waitContext(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

type apiFailure struct{ code int }

func (e apiFailure) Error() string {
	switch e.code {
	case 401:
		return "GitHub 令牌无效（401）"
	case 403:
		return "GitHub 拒绝访问或已限流（403）"
	case 404:
		return "GitHub 资源不存在或无读取权限（404）"
	case 410:
		return "Artifact 已过期（410）"
	case 429:
		return "GitHub 已限流（429）"
	}
	return fmt.Sprintf("GitHub 请求失败（HTTP %d）", e.code)
}
func (g *Git) get(ctx context.Context, suffix string, download bool) (*http.Response, error) {
	full := g.cfg.API + "/repos/" + g.cfg.Repository + suffix
	for n := 0; n < 3; n++ {
		if n > 0 {
			if e := waitContext(ctx, time.Duration(n)*time.Second); e != nil {
				return nil, e
			}
		}
		target := full
		for hops := 0; hops <= 4; hops++ {
			req, e := http.NewRequestWithContext(ctx, "GET", target, nil)
			if e != nil {
				return nil, fail("GitHub 地址无效")
			}
			req.Header.Set("User-Agent", "InterviewLab-Manager/"+version)
			if hops == 0 {
				req.Header.Set("Accept", "application/vnd.github+json")
				if g.token != "" && g.cfg.API == official {
					req.Header.Set("Authorization", "Bearer "+g.token)
				}
			}
			r, e := g.client.Do(req)
			if e != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				if n == 2 {
					return nil, fail("无法连接 GitHub，请检查网络、代理或 TLS 证书")
				}
				break
			}
			status := r.StatusCode
			if hops == 0 {
				g.reached = true
			}
			if status == 200 {
				return r, nil
			}
			r.Body.Close()
			if download && (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
				loc, e := r.Location()
				if e != nil || !safeRedirect(loc.String()) || hops == 4 {
					return nil, fail("拒绝非官方或过多的下载重定向")
				}
				target = loc.String()
				continue
			}
			if status == 429 || status == 403 && r.Header.Get("X-RateLimit-Remaining") == "0" || status == 403 && r.Header.Get("Retry-After") != "" {
				now := time.Now().Unix()
				secs, _ := strconv.ParseInt(r.Header.Get("Retry-After"), 10, 64)
				until, _ := strconv.ParseInt(r.Header.Get("X-RateLimit-Reset"), 10, 64)
				if secs > 0 {
					until = now + secs
				}
				if until <= now {
					until = now + 60
				}
				g.retryAt = until
				return nil, fail("GitHub 限流，将在 " + time.Unix(until, 0).In(china).Format("15:04:05") + " 后允许重试")
			}
			if status >= 500 && n < 2 {
				break
			}
			return nil, apiFailure{status}
		}
	}
	return nil, fail("GitHub 下载未完成")
}
func (g *Git) json(ctx context.Context, p string, v any) error {
	r, e := g.get(ctx, p, false)
	if e != nil {
		return e
	}
	defer r.Body.Close()
	if json.NewDecoder(io.LimitReader(r.Body, 8*MB)).Decode(v) != nil {
		return fail("无法解析 GitHub 响应")
	}
	return nil
}
func (g *Git) jobs(ctx context.Context, run *Run) error {
	var j struct {
		Total int   `json:"total_count"`
		Jobs  []Job `json:"jobs"`
	}
	if e := g.json(ctx, fmt.Sprintf("/actions/runs/%d/attempts/%d/jobs?per_page=100", run.ID, run.Attempt), &j); e != nil {
		return e
	}
	if j.Total > len(j.Jobs) {
		return fail("Job 超过 100 项，不能唯一确认构建来源")
	}
	run.Jobs = j.Jobs
	run.Build = "missing"
	run.SSH = "missing"
	for _, item := range j.Jobs {
		if item.Attempt != run.Attempt || item.RunID != run.ID || item.SHA != run.SHA {
			continue
		}
		value := item.Conclusion
		if value == "" {
			value = item.Status
		}
		if item.Name == g.cfg.BuildJob {
			if run.Build != "missing" {
				return fail("Build Job 名称不唯一")
			}
			run.Build = value
		}
		if item.Name == g.cfg.SSHJob {
			if run.SSH != "missing" {
				return fail("SSH Job 名称不唯一")
			}
			run.SSH = value
		}
	}
	return nil
}
func (g *Git) artifact(ctx context.Context, r *Run) error {
	var v struct {
		Total     int        `json:"total_count"`
		Artifacts []Artifact `json:"artifacts"`
	}
	if e := g.json(ctx, fmt.Sprintf("/actions/runs/%d/artifacts?per_page=100", r.ID), &v); e != nil {
		return e
	}
	if v.Total > len(v.Artifacts) {
		return fail("Artifact 超过 100 项，无法安全选择")
	}
	for _, a := range v.Artifacts {
		x := nameMatch.FindStringSubmatch(a.Name)
		if x == nil || x[1] != r.Branch || !strings.HasPrefix(r.SHA, x[3]) || x[4] != fmt.Sprint(r.ID) || x[5] != fmt.Sprint(r.Attempt) {
			continue
		}
		if r.Artifact.ID != 0 {
			return fail("同一 Run 存在多个匹配的 Artifact，拒绝选择")
		}
		r.Artifact = a
	}
	return nil
}
func httpCode(e error, code int) bool {
	var a apiFailure
	return errors.As(e, &a) && a.code == code
}

func (g *Git) status(ctx context.Context) (Cloud, error) {
	var out Cloud
	branches := g.cfg.branches()
	for _, branch := range branches {
		b := GitBranch{Branch: branch}
		var v struct {
			Protected bool `json:"protected"`
			Commit    struct {
				SHA string `json:"sha"`
			} `json:"commit"`
		}
		e := g.json(ctx, "/branches/"+url.PathEscape(branch), &v)
		if e != nil && !httpCode(e, 404) {
			return out, e
		}
		if e == nil {
			if !shaMatch.MatchString(v.Commit.SHA) {
				return out, fail("GitHub 未返回完整的分支 Commit SHA")
			}
			b.SHA = v.Commit.SHA
			b.Protected = v.Protected
			if out.Commit == "" {
				out.Commit = v.Commit.SHA
			}
		}
		out.Branches = append(out.Branches, b)
	}
	var runs struct {
		Runs []Run `json:"workflow_runs"`
	}
	q := "/actions/workflows/" + g.cfg.Workflow + "/runs?event=push&per_page=30"
	if len(branches) == 1 {
		q += "&branch=" + url.QueryEscape(branches[0])
	}
	if e := g.json(ctx, q, &runs); e != nil {
		if httpCode(e, 404) {
			return out, fail("HTTP 404：找不到配置的工作流 " + g.cfg.Workflow + "，请核对仓库、工作流文件名和 Actions 读取权限")
		}
		return out, e
	}
	if out.Commit == "" {
		out.Info = "未找到所选分支；请确认分支存在且令牌有 Contents 读取权限"
		return out, nil
	}
	sort.SliceStable(runs.Runs, func(i, j int) bool { return runs.Runs[i].laterThan(runs.Runs[j]) })
	for i := range runs.Runs {
		run := &runs.Runs[i]
		if !run.trusted(g.cfg) || !branchPresent(out.Branches, run.Branch) {
			continue
		}
		if e := g.jobs(ctx, run); e != nil {
			return out, e
		}
		if out.Latest == nil {
			out.Latest = run
			for _, branch := range out.Branches {
				if branch.Branch == run.Branch {
					out.Commit = branch.SHA
					break
				}
			}
		}
		if run.Build != "success" {
			continue
		}
		if e := g.artifact(ctx, run); e != nil {
			return out, e
		}
		if out.Success == nil {
			out.Success = run
		}
		if run.downloadable() {
			out.Download = run
			break
		}
	}
	if out.Latest == nil {
		out.Info = "未发现配置工作流的受信 push 运行；请确认文件、分支及触发方式"
	} else if out.Success == nil {
		out.Info = "最近 30 次 push 未找到成功的 Build Job；请检查设置中的 Job 显示名和运行日志"
	} else if out.Download == nil {
		out.Info = "Build 成功，但未找到匹配、未过期且尺寸合规的 Artifact"
	} else if out.Download.id() != out.Success.id() {
		out.Info = "最新成功构建的 Artifact 不可用；可下载的是较早一版，请确认分支与 SHA"
	}
	return out, nil
}

func branchPresent(branches []GitBranch, branch string) bool {
	for _, b := range branches {
		if b.Branch == branch && b.SHA != "" {
			return true
		}
	}
	return false
}
func (m *Manager) refresh() error {
	m.mu.Lock()
	if m.refreshing {
		m.mu.Unlock()
		return nil
	}
	if time.Now().Before(m.nextRemote) {
		m.mu.Unlock()
		return fail("刷新过于频繁或 GitHub 正在限流，请稍后重试")
	}
	c, t := m.cfg, m.token
	m.refreshing = true
	m.nextRemote = time.Now().Add(5 * time.Second)
	m.mu.Unlock()
	go func() {
		start := time.Now()
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		g := newGit(c, t)
		defer g.client.CloseIdleConnections()
		update, e := g.status(ctx)
		now := time.Now()
		m.mu.Lock()
		defer m.mu.Unlock()
		m.refreshing = false
		if g.retryAt > 0 {
			m.nextRemote = time.Unix(g.retryAt, 0)
		}
		if e == nil {
			update.Updated = now.Unix()
			m.remote = update
		} else {
			m.remote.Error = e.Error()
			m.remote.RetryAt = g.retryAt
			if m.remote.Updated == 0 && len(update.Branches) > 0 {
				m.remote.Commit = update.Commit
				m.remote.Branches = update.Branches
			}
		}
		m.remote.Reached = g.reached
		m.remote.Checked = now.Unix()
		m.remote.Latency = now.Sub(start).Milliseconds()
	}()
	return nil
}
func unpackZIP(filename, dst, name string) error {
	z, e := zip.OpenReader(filename)
	if e != nil {
		return fail("Artifact ZIP 无法打开")
	}
	defer z.Close()
	if len(z.File) < 3 || len(z.File) > 4 {
		return fail("Artifact ZIP 只允许一个完整构建目录")
	}
	if !nameMatch.MatchString(name) {
		return fail("Artifact 包名无效")
	}
	seen := map[string]bool{}
	prefix := ""
	for _, f := range z.File {
		if f.FileInfo().IsDir() && f.Name == name+"/" {
			continue
		}
		base := path.Base(f.Name)
		if !f.Mode().IsRegular() || seen[base] || !validPath(f.Name) || (f.Name != base && f.Name != name+"/"+base) {
			return fail("Artifact ZIP 含链接、越界路径或重复文件")
		}
		if len(seen) > 0 && prefix != path.Dir(f.Name) {
			return fail("Artifact ZIP 路径不统一")
		}
		prefix = path.Dir(f.Name)
		seen[base] = true
		limit := int64(32768)
		switch base {
		case "manifest.json", "SHA256SUMS":
		case name + ".tar.gz":
			limit = maxArchive
		default:
			return fail("Artifact 含额外文件")
		}
		if f.UncompressedSize64 > uint64(limit) {
			return fail("Artifact 解包尺寸超限")
		}
		if e = enough(dst, int64(f.UncompressedSize64)); e != nil {
			return e
		}
		in, e := f.Open()
		if e != nil {
			return e
		}
		e = saveNew(filepath.Join(dst, base), in, limit, 0600)
		in.Close()
		if e != nil {
			return e
		}
	}
	if len(seen) != 3 {
		return fail("Artifact 缺少必要文件")
	}
	return nil
}

type progressWriter struct{ m *Manager }

func (p progressWriter) Write(b []byte) (int, error) {
	p.m.mu.Lock()
	p.m.dlBytes += int64(len(b))
	p.m.mu.Unlock()
	return len(b), nil
}
func (m *Manager) fetch(ctx context.Context, g *Git, run Run) error {
	if !run.trusted(g.cfg) || !run.downloadable() {
		return fail("无可信构建可下载")
	}
	a := run.Artifact
	if a.Size <= 0 || a.Size > maxArchive+MB {
		return fail("Artifact 太大或尺寸无效")
	}
	if e := enough(m.home, a.Size); e != nil {
		return e
	}
	tmp, e := os.MkdirTemp(m.at("incoming", "download"), "run-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	out := filepath.Join(tmp, "verified")
	if e = os.Mkdir(out, 0700); e != nil {
		return e
	}
	z := filepath.Join(tmp, "artifact.zip")
	r, e := g.get(ctx, fmt.Sprintf("/actions/artifacts/%d/zip", a.ID), true)
	if e != nil {
		return e
	}
	h := sha256.New()
	e = saveNew(z, io.TeeReader(r.Body, io.MultiWriter(h, progressWriter{m})), a.Size, 0600)
	r.Body.Close()
	if e != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fail("Artifact 下载中断或尺寸不符，请重试")
	}
	info, e := os.Stat(z)
	if e != nil || info.Size() != a.Size {
		return fail("下载长度与 Artifact 元数据不一致")
	}
	if a.Digest != "" && "sha256:"+hex.EncodeToString(h.Sum(nil)) != a.Digest {
		return fail("GitHub Artifact ZIP 摘要校验失败")
	}
	if e = unpackZIP(z, out, a.Name); e != nil {
		return e
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	_, e = m.importDir(out, "GitHub", g.cfg, &run)
	return e
}
func (m *Manager) download() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.dlCancel != nil {
		return fail("已有下载进行中")
	}
	if m.remote.RetryAt > time.Now().Unix() {
		return fail("GitHub 限流中，请稍后再试")
	}
	if m.remote.Download == nil || !m.remote.Download.downloadable() {
		return fail("没有可下载的成功构建，请先刷新 GitHub")
	}
	run, c, t := *m.remote.Download, m.cfg, m.token
	if c.API != official {
		return fail("自建 API 仅支持查询，构建下载仅信任 GitHub 官方 API")
	}
	if t == "" {
		return fail("GitHub Artifact 下载需要令牌，请在设置添加 Actions 只读令牌")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	m.dlCancel = cancel
	m.dlStatus = "下载中"
	m.dlBytes = 0
	m.dlTotal = run.Artifact.Size
	go func() {
		defer cancel()
		g := newGit(c, t)
		defer g.client.CloseIdleConnections()
		e := m.fetch(ctx, g, run)
		m.mu.Lock()
		m.dlCancel = nil
		if g.retryAt > 0 {
			m.remote.RetryAt = g.retryAt
			m.nextRemote = time.Unix(g.retryAt, 0)
		}
		if e == nil {
			m.dlStatus = "已校验并入库"
		} else if errors.Is(e, context.Canceled) {
			m.dlStatus = "已取消"
		} else {
			m.dlStatus = "下载失败：" + e.Error()
		}
		status := m.dlStatus
		m.mu.Unlock()
		m.note(status + " · " + run.Artifact.Name)
	}()
	return nil
}
func (m *Manager) fill() {
	m.mu.Lock()
	c, r := m.cfg, m.remote.Download
	if !c.AutoFill || r == nil || !r.downloadable() || m.remote.Error != "" || m.dlCancel != nil || m.token == "" {
		m.mu.Unlock()
		return
	}
	for _, b := range m.builds {
		if b.id() == r.id() && (b.Trusted || b.Conflict) {
			m.missingID = ""
			m.mu.Unlock()
			return
		}
	}
	if m.missingID != r.id() {
		m.missingID = r.id()
		m.missingSince = time.Now()
	}
	due := time.Since(m.missingSince) >= time.Duration(c.Wait)*time.Second
	if due {
		m.missingSince = time.Now()
	}
	m.mu.Unlock()
	if due {
		if e := m.download(); e != nil {
			m.report(e)
		}
	}
}

// Only a fixed "pnpm start" process group is controlled. No HTTP shell, paths, signals or arbitrary args.
func (m *Manager) appEndpoint() string { return net.JoinHostPort("127.0.0.1", strconv.Itoa(m.port)) }
func (m *Manager) portFree() bool {
	ln, e := net.Listen("tcp4", m.appEndpoint())
	if e != nil {
		return false
	}
	ln.Close()
	return true
}
func (m *Manager) proc() *proc { m.mu.RLock(); defer m.mu.RUnlock(); return m.running }
func (m *Manager) health() bool {
	c := m.config()
	cl := http.Client{Timeout: 1200 * time.Millisecond, Transport: &http.Transport{DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	r, e := cl.Get("http://" + m.appEndpoint() + c.HealthPath)
	if e != nil {
		return false
	}
	r.Body.Close()
	return r.StatusCode >= 200 && r.StatusCode < 400
}
func (m *Manager) start() error {
	if m.proc() != nil {
		return fail("主项目已在运行")
	}
	if !isDir(m.app) || !fileOK(filepath.Join(m.app, "package.json")) {
		return fail("未找到主项目 package.json，请先部署或准备现有项目")
	}
	if !m.portFree() {
		return fail("主项目端口已被占用；不会接管或停止其他进程")
	}
	pnpm, e := exec.LookPath("pnpm")
	if e != nil || !filepath.IsAbs(pnpm) {
		return fail("找不到 pnpm，请在启动 Manager 的环境中配置好 PATH")
	}
	lf, e := os.OpenFile(m.at("logs", "app.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer lf.Close()
	cmd := exec.Command(pnpm, "start")
	cmd.Dir = m.app
	cmd.Stdout = lf
	cmd.Stderr = lf
	cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8", "NODE_ENV=production", "HOST=127.0.0.1", "PORT=" + strconv.Itoa(m.port), "COREPACK_ENABLE_DOWNLOAD_PROMPT=0", "COREPACK_ENABLE_NETWORK=0", "npm_config_offline=true", "PNPM_CONFIG_OFFLINE=true", "PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false", "PNPM_CONFIG_PM_ON_FAIL=ignore", "pnpm_config_pm_on_fail=ignore", "npm_config_manage_package_manager_versions=false", "pnpm_config_verify_deps_before_run=false"}
	for _, key := range []string{"PNPM_HOME", "COREPACK_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "TMPDIR", "NVM_BIN"} {
		if v := os.Getenv(key); v != "" {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGTERM}
	if e = cmd.Start(); e != nil {
		return e
	}
	p := &proc{cmd: cmd, started: time.Now(), done: make(chan struct{})}
	m.mu.Lock()
	m.running = p
	m.mu.Unlock()
	go func() {
		e := cmd.Wait()
		m.mu.Lock()
		if m.running == p {
			m.running = nil
		}
		m.mu.Unlock()
		close(p.done)
		if e != nil {
			m.note("主项目进程退出：" + e.Error())
		} else {
			m.note("主项目进程已结束")
		}
	}()
	m.note(fmt.Sprintf("pnpm start · PID %d", cmd.Process.Pid))
	deadline := time.Now().Add(time.Duration(m.config().HealthTimeout) * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-p.done:
			return fail("启动进程提前退出，请查看应用日志")
		case <-time.After(250 * time.Millisecond):
		}
		if m.health() && m.proc() == p {
			return nil
		}
	}
	if e = m.stop(); e != nil {
		return e
	}
	return fail("主项目健康检查超时，已停止本次启动")
}
func (m *Manager) stop() error {
	p := m.proc()
	if p == nil {
		if !m.portFree() {
			return fail("端口由其他进程占用，拒绝操作")
		}
		return nil
	}
	id := -p.cmd.Process.Pid
	if e := syscall.Kill(id, syscall.SIGTERM); e != nil && !errors.Is(e, syscall.ESRCH) {
		return e
	}
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if m.proc() == nil && m.portFree() {
			m.note("已停止主项目")
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	if m.proc() == p {
		_ = syscall.Kill(id, syscall.SIGKILL)
	}
	select {
	case <-p.done:
	case <-time.After(3 * time.Second):
		return fail("停止超时，未继续部署")
	}
	if !m.portFree() {
		return fail("主项目端口未释放，未继续部署")
	}
	return nil
}
func persistName(p string, c Config) bool {
	n := strings.ToLower(path.Base(p))
	if n == ".env" || strings.HasPrefix(n, ".env.") || n == "uploads" || n == "recordings" || n == "data" || n == "storage" || n == "history" {
		return true
	}
	for _, s := range []string{".sqlite", ".sqlite3", ".db"} {
		if strings.HasSuffix(n, s) || strings.Contains(n, s+"-") {
			return true
		}
	}
	for _, a := range c.Persist {
		if p == a {
			return true
		}
	}
	return false
}
func preserve(old, new string, c Config) error {
	var selected []string
	return filepath.WalkDir(old, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if p == old {
			return nil
		}
		rel, e := filepath.Rel(old, p)
		if e != nil || !validPath(rel) {
			return fail("数据目录存在非法路径")
		}
		keep := persistName(rel, c)
		inside := false
		for _, s := range selected {
			if strings.HasPrefix(rel, s+"/") {
				inside = true
				keep = true
				break
			}
		}
		if !keep {
			if d.IsDir() && (d.Name() == "node_modules" || d.Name() == ".git" || d.Name() == ".pnpm-store") {
				return filepath.SkipDir
			}
			return nil
		}
		out := filepath.Join(new, rel)
		if d.IsDir() {
			if !inside {
				selected = append(selected, rel)
			}
			return os.MkdirAll(out, 0700)
		}
		st, e := d.Info()
		if e != nil {
			return e
		}
		if !st.Mode().IsRegular() {
			return fmt.Errorf("持久数据包含链接或特殊条目 %s，请先整理", rel)
		}
		if e = enough(new, st.Size()); e != nil {
			return e
		}
		if e = os.MkdirAll(filepath.Dir(out), 0700); e != nil {
			return e
		}
		src, e := os.Open(p)
		if e != nil {
			return e
		}
		defer src.Close()
		temp, e := os.CreateTemp(filepath.Dir(out), ".persist-")
		if e != nil {
			return e
		}
		defer os.Remove(temp.Name())
		n, e := io.Copy(temp, src)
		if e == nil {
			e = temp.Sync()
		}
		ce := temp.Close()
		if e != nil {
			return e
		}
		if ce != nil {
			return ce
		}
		if n != st.Size() {
			return fail("数据文件在备份期间发生变化")
		}
		return os.Rename(temp.Name(), out)
	})
}

type deployment struct {
	Transaction string
	Current     *Build
	Previous    *Build
	High        Manifest
	At          string
}
type journal struct {
	ID         string
	HadOld     bool
	WasRunning bool
}

func (d deployment) canAutoDeploy(candidate Manifest) bool {
	for _, ref := range []*Manifest{&d.High, currentManifest(d.Current)} {
		if ref != nil && ref.RunID > 0 && (candidate.Repository != ref.Repository || !candidate.newerThan(*ref)) {
			return false
		}
	}
	return true
}
func currentManifest(b *Build) *Manifest {
	if b == nil {
		return nil
	}
	return &b.Manifest
}

func (m *Manager) record() (deployment, error) {
	var d deployment
	e := read(m.at("state", "current.json"), &d)
	if errors.Is(e, os.ErrNotExist) {
		e = nil
	}
	return d, e
}
func (m *Manager) recoverChange() error {
	d, e := m.record()
	if e != nil {
		return fmt.Errorf("部署记录损坏，拒绝自动覆盖：%w", e)
	}
	var j journal
	file := m.at("state", "transaction.json")
	e = read(file, &j)
	if e == nil {
		if !regexp.MustCompile(`^[A-Z2-7]{40,100}$`).MatchString(j.ID) {
			return fail("中断部署记录无效，需人工检查")
		}
		if d.Transaction != j.ID {
			backup := m.at("state", "backups", j.ID)
			if isDir(backup) || !j.HadOld {
				if !m.portFree() {
					return fail("部署中断且端口仍在使用，需先停止残留主项目再启动 Manager")
				}
				if isDir(m.app) {
					if e = os.Rename(m.app, m.at("state", "backups", "failed-"+j.ID)); e != nil {
						return e
					}
				}
				if j.HadOld {
					if e = os.Rename(backup, m.app); e != nil {
						return e
					}
				}
				m.note("恢复中断的部署，未切换当前版本记录")
			} else if !isDir(m.app) {
				return fail("部署中断且找不到旧程序，需人工恢复")
			}
		}
		if e = os.Remove(file); e != nil {
			return e
		}
	} else if !errors.Is(e, os.ErrNotExist) {
		return e
	}
	m.mu.Lock()
	m.deployed = d.Current
	m.mu.Unlock()
	return nil
}
func (m *Manager) selectBuild(name string) (Build, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, b := range m.builds {
		if (name == "" || name == b.Name) && b.Trusted && !b.Conflict && b.allowed(m.cfg) {
			return b, nil
		}
	}
	return Build{}, fail("没有匹配且可信的构建包，请检查来源或冲突标记")
}
func (m *Manager) deploy(name string, auto bool) error {
	m.ingestMu.Lock()
	defer m.ingestMu.Unlock()
	m.inventoryLocked()
	b, e := m.selectBuild(name)
	if e != nil {
		return e
	}
	d, e := m.record()
	if e != nil {
		return e
	}
	if auto && !d.canAutoDeploy(b.Manifest) {
		return fail("自动部署已忽略较旧、已部署或不同仓库的版本；需要时可手动切换")
	}
	if d.Current != nil && d.Current.id() == b.id() && d.Current.Hash == b.Hash && isDir(m.app) {
		return fail("此版本已经部署，若仅需启动请选择启动")
	}
	if !isDir(filepath.Dir(m.app)) {
		return fail("主项目父目录不存在")
	}
	if _, e = os.Lstat(m.app); !errors.Is(e, os.ErrNotExist) && !isDir(m.app) {
		return fail("项目目录不是普通目录，拒绝替换")
	}
	if m.proc() == nil && !m.portFree() {
		return fail("端口由其他进程占用，拒绝部署")
	}
	j := journal{rnd(), isDir(m.app), m.proc() != nil}
	work, e := os.MkdirTemp(filepath.Dir(m.app), ".ilm-release-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(work)
	checked, e := inspectDir(m.at("builds", b.Name), work)
	if e != nil {
		return fmt.Errorf("部署前检查失败: %w", e)
	}
	if checked.Tag != b.Tag || checked.Hash != b.Hash {
		return fail("构建包已变化，拒绝部署")
	}
	m.note("开始部署：" + b.Name)
	if e = m.stop(); e != nil {
		return e
	}
	rollback := func(cause error) error {
		if e := m.stop(); e != nil {
			return fmt.Errorf("%v；恢复前停止失败：%w", cause, e)
		}
		if e := m.recoverChange(); e != nil {
			return fmt.Errorf("%v；恢复失败：%w", cause, e)
		}
		if j.WasRunning {
			if e := m.start(); e != nil {
				return fmt.Errorf("%v；已还原旧程序但重启失败：%w", cause, e)
			}
		}
		return fmt.Errorf("%v；未应用新版本，已恢复原状态", cause)
	}
	if j.HadOld {
		if e = preserve(m.app, work, m.config()); e != nil {
			return rollback(e)
		}
	}
	if e = save(m.at("state", "transaction.json"), j); e != nil {
		return rollback(e)
	}
	if j.HadOld {
		if e = os.Rename(m.app, m.at("state", "backups", j.ID)); e != nil {
			return rollback(e)
		}
	}
	if e = os.Rename(work, m.app); e != nil {
		return rollback(e)
	}
	if e = m.start(); e != nil {
		return rollback(e)
	}
	if d.High.RunID == 0 || b.newerThan(d.High) && d.High.Repository == b.Repository {
		d.High = b.Manifest
	} else if d.High.Repository != b.Repository {
		// A manually chosen new repository starts a new high-water line.
		d.High = b.Manifest
	}
	d.Previous = d.Current
	d.Current = &b
	d.Transaction = j.ID
	d.At = stamp()
	if e = save(m.at("state", "current.json"), d); e != nil {
		return rollback(e)
	}
	m.mu.Lock()
	m.deployed = &b
	m.mu.Unlock()
	if e = os.Remove(m.at("state", "transaction.json")); e != nil {
		m.note("保留已提交部署日志，重启时复核")
	}
	m.note("健康检查通过，已部署：" + b.Name)
	return nil
}
func (m *Manager) control(action, name string, auto bool) error {
	switch action {
	case "start", "stop", "restart", "deploy", "rollback":
	default:
		return fail("只允许启动、停止、重启、部署和回滚")
	}
	if !m.controlMu.TryLock() {
		return fail("另一个操作尚未完成")
	}
	if action == "rollback" && name == "" {
		d, e := m.record()
		if e != nil || d.Previous == nil {
			m.controlMu.Unlock()
			return fail("尚无上一部署版本")
		}
		name = d.Previous.Name
	}
	if action == "deploy" || action == "rollback" {
		b, e := m.selectBuild(name)
		if e != nil {
			m.controlMu.Unlock()
			return e
		}
		name = b.Name
	}
	m.mu.Lock()
	m.busy = action
	m.lastError = ""
	m.mu.Unlock()
	go func() {
		defer m.controlMu.Unlock()
		var e error
		switch action {
		case "start":
			e = m.start()
		case "stop":
			e = m.stop()
		case "restart":
			if e = m.stop(); e == nil {
				e = m.start()
			}
		case "deploy", "rollback":
			e = m.deploy(name, auto)
		}
		if e != nil {
			m.report(e)
		}
		m.mu.Lock()
		m.busy = ""
		m.mu.Unlock()
	}()
	return nil
}
func (m *Manager) automatic() {
	if !m.config().AutoDeploy {
		return
	}
	b, e := m.selectBuild("")
	if e != nil {
		return
	}
	d, e := m.record()
	if e != nil {
		return
	}
	if !d.canAutoDeploy(b.Manifest) {
		return
	}
	marker := m.at("state", "auto-"+digest([]byte(b.id())))
	if fileOK(marker) {
		return
	}
	if e = m.control("deploy", b.Name, true); e == nil {
		if e = writeFile(marker, []byte(stamp())); e != nil {
			m.report(e)
		}
	}
}
func (m *Manager) sample() {
	perf := Perf{CPU: -1}
	if b, e := os.ReadFile("/proc/stat"); e == nil {
		f := strings.Fields(strings.SplitN(string(b), "\n", 2)[0])
		var total, idle uint64
		if len(f) >= 9 {
			for i := 1; i <= 8; i++ {
				v, _ := strconv.ParseUint(f[i], 10, 64)
				total += v
				if i == 4 || i == 5 {
					idle += v
				}
			}
			if total > m.prevCPU && m.prevCPU != 0 && idle >= m.prevIdle {
				perf.CPU = max(0, 100-100*float64(idle-m.prevIdle)/float64(total-m.prevCPU))
			}
			m.prevCPU, m.prevIdle = total, idle
		}
	}
	if b, e := os.ReadFile("/proc/meminfo"); e == nil {
		for _, line := range strings.Split(string(b), "\n") {
			var key string
			var v int64
			if _, e = fmt.Sscan(line, &key, &v); e == nil {
				switch key {
				case "MemTotal:":
					perf.RAMTotal = v * 1024
				case "MemAvailable:":
					perf.RAM = perf.RAMTotal - v*1024
				}
			}
		}
	}
	var st syscall.Statfs_t
	if syscall.Statfs(m.home, &st) == nil {
		perf.Disk = int64(st.Bavail) * int64(st.Bsize)
		perf.DiskTotal = int64(st.Blocks) * int64(st.Bsize)
	}
	m.mu.Lock()
	m.perf = perf
	m.mu.Unlock()
}

var hide = regexp.MustCompile(`(?i)(bearer\s+|(?:password|secret|api[_-]?key|token|authorization|private[_-]?key)\s*["']?\s*[:=]\s*["']?)[^\s,"']+|(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKID[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,})`)

func tail(filename string, secret ...string) string {
	f, e := os.Open(filename)
	if e != nil {
		return ""
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		return ""
	}
	if info.Size() > 8192 {
		f.Seek(-8192, io.SeekEnd)
	}
	b, _ := io.ReadAll(io.LimitReader(f, 8192))
	s := string(b)
	for _, v := range secret {
		if v != "" {
			s = strings.ReplaceAll(s, v, "[已隐藏]")
		}
	}
	return hide.ReplaceAllString(s, "[已隐藏]")
}
func (m *Manager) snapshot(csrf string) map[string]any {
	m.mu.RLock()
	token := m.token
	running := m.running != nil
	pid := 0
	var since int64
	if running {
		pid = m.running.cmd.Process.Pid
		since = m.running.started.Unix()
	}
	out := map[string]any{"csrf": csrf, "version": version, "listen": m.addr, "appPort": m.port, "settings": m.cfg.Settings, "hasToken": token != "", "cloud": m.remote, "refreshing": m.refreshing, "builds": m.builds, "warnings": m.warnings, "deployed": m.deployed, "running": running, "pid": pid, "since": since, "busy": m.busy, "error": m.lastError, "perf": m.perf, "downloading": m.dlCancel != nil, "download": m.dlStatus, "received": m.dlBytes, "total": m.dlTotal}
	m.mu.RUnlock()
	out["appLog"] = tail(m.at("logs", "app.log"), token, m.key)
	out["managerLog"] = tail(m.at("logs", "manager.log"), token, m.key)
	out["appReady"] = isDir(m.app) && fileOK(filepath.Join(m.app, "package.json"))
	return out
}
func (m *Manager) run() error {
	if e := m.recoverChange(); e != nil {
		return e
	}
	ln, e := net.Listen("tcp4", m.addr)
	if e != nil {
		return e
	}
	m.addr = ln.Addr().String()
	server := &http.Server{Handler: m, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 16384}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() {
		<-ctx.Done()
		m.mu.Lock()
		if m.dlCancel != nil {
			m.dlCancel()
		}
		m.mu.Unlock()
		end, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		server.Shutdown(end)
	}()
	m.sample()
	tickDone := make(chan struct{})
	go func() {
		defer close(tickDone)
		if m.config().AutoStart && fileOK(filepath.Join(m.app, "package.json")) {
			_ = m.control("start", "", true)
		}
		t := time.NewTicker(3 * time.Second)
		defer t.Stop()
		for {
			m.scan()
			m.fill()
			m.automatic()
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				m.sample()
			}
		}
	}()
	fmt.Printf("InterviewLab Manager %s  http://%s  (仅限可信网络或受保护映射)\n", version, m.addr)
	m.note("Manager 已启动 " + m.addr)
	e = server.Serve(ln)
	cancel()
	<-tickDone
	m.controlMu.Lock()
	defer m.controlMu.Unlock()
	if m.proc() != nil {
		if e := m.stop(); e != nil {
			m.note(e.Error())
		}
	}
	if errors.Is(e, http.ErrServerClosed) {
		return nil
	}
	return e
}

// updateProfile is opt-in: upgrading the binary alone keeps all original settings.
func updateProfile(c Config, branch string) (Config, error) {
	if branch != latestBranch && branch != "main" && branch != "dev" {
		return c, fail("请选择 -github-profile latest、main 或 dev")
	}
	if c.Repository != interviewLabSource(branch).Repository {
		return c, fail("当前不是 RamSong/InterviewLab；不覆盖自定义仓库配置")
	}
	next := interviewLabSource(branch)
	if c.Source != next {
		c.AutoDeploy = false
	}
	c.Source = next
	c.Trusted = append([]Source(nil), c.Trusted...)
	for _, candidate := range []Source{interviewLabSource("main"), interviewLabSource("dev")} {
		if !containsSource(c.Trusted, candidate) {
			c.Trusted = append(c.Trusted, candidate)
		}
	}
	return c, c.valid()
}

func cli() error {
	syscall.Umask(0077)
	home := flag.String("home", "/root/InterviewLab-Manager", "Manager 数据目录")
	app := flag.String("app", "/root/InterviewLab", "InterviewLab 主项目目录")
	listen := flag.String("listen", "0.0.0.0:3001", "管理面板 IPv4 监听地址")
	port := flag.Int("app-port", 3000, "InterviewLab 本机端口")
	initStdin := flag.Bool("init-stdin", false, "从标准输入读取一行初始密码后退出；拒绝覆盖")
	reset := flag.Bool("reset-password", false, "终端设置新密码并使所有会话失效（先停止 Manager）")
	ver := flag.Bool("version", false, "打印版本")
	sample := flag.Bool("print-config", false, "打印配置模板")
	profile := flag.String("github-profile", "", "保留现有配置，显式切换到实际 InterviewLab 工作流：latest、main 或 dev")
	flag.Parse()
	if *ver {
		fmt.Println("InterviewLab Manager", version, "linux/amd64")
		return nil
	}
	if *sample {
		fmt.Print(string(copyJSON(defaults())))
		return nil
	}
	h, e := filepath.Abs(*home)
	if e != nil {
		return e
	}
	a, e := filepath.Abs(*app)
	if e != nil {
		return e
	}
	m := &Manager{home: h, app: a, addr: *listen, port: *port}
	if e = m.setup(); e != nil {
		return e
	}
	defer m.lock.Close()
	if *profile != "" {
		if *initStdin || *reset {
			return fail("-github-profile 请单独执行")
		}
		c, e := updateProfile(m.cfg, *profile)
		if e != nil {
			return e
		}
		if e = save(m.at("config.json"), c); e != nil {
			return e
		}
		fmt.Printf("已设置 %s / %s / %s，已保留令牌和历史包；重新启动后生效。\n", c.Repository, c.Branch, c.Workflow)
		if m.cfg.AutoDeploy && !c.AutoDeploy {
			fmt.Println("来源已改变，已暂停自动部署；请手工核对一次后再启用。")
		}
		return nil
	}
	if *initStdin {
		if m.auth.Hash != "" || *reset {
			return fail("已设密码或参数冲突，请改用 -reset-password")
		}
		s := bufio.NewScanner(io.LimitReader(os.Stdin, 2048))
		if !s.Scan() {
			return fail("未提供密码")
		}
		return m.setPassword(s.Text())
	}
	if m.auth.Hash == "" || *reset {
		pw, e := terminalPassword()
		if e != nil {
			return e
		}
		if e = m.setPassword(pw); e != nil {
			return e
		}
		if *reset {
			fmt.Println("已更新密码并清除旧会话")
			return nil
		}
	}
	return m.run()
}
func main() {
	if e := cli(); e != nil {
		log.Fatal(e)
	}
}

// Raw literals are deliberately embedded at compile time. The executable has no working-directory asset dependency.
const htmlUI = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>InterviewLab Manager</title><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" class="sprites" aria-hidden="true"><defs>
<symbol id="server" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.1M7 17.5h.1M11 6.5h6M11 17.5h6"/></symbol>
<symbol id="box" viewBox="0 0 24 24"><path d="m3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/></symbol>
<symbol id="code" viewBox="0 0 24 24"><circle cx="6" cy="5" r="3"/><circle cx="6" cy="19" r="3"/><circle cx="18" cy="7" r="3"/><path d="M6 8v8m12-6c0 7-12 0-12 6"/></symbol>
<symbol id="repeat" viewBox="0 0 24 24"><path d="M20 4v6h-6M4 20v-6h6m-6-5a8.5 8.5 0 0 1 16 1M4 14a8.5 8.5 0 0 0 16 1"/></symbol>
<symbol id="down" viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></symbol>
<symbol id="play" viewBox="0 0 24 24"><path d="M6 4v16l14-8z"/></symbol>
<symbol id="stop" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/></symbol>
<symbol id="deploy" viewBox="0 0 24 24"><path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5"/></symbol>
<symbol id="gear" viewBox="0 0 24 24"><path d="M4 7h7m5 0h4M4 17h4m5 0h7"/><circle cx="13.5" cy="7" r="2.5"/><circle cx="10.5" cy="17" r="2.5"/></symbol>
<symbol id="exit" viewBox="0 0 24 24"><path d="M11 4H4v16h7M9 12h12m-4-4 4 4-4 4"/></symbol>
<symbol id="arrow" viewBox="0 0 24 24"><path d="M4 12h16m-6-6 6 6-6 6"/></symbol>
</defs></svg>
<main id="login" hidden>
<form id="login-form" class="card"><div class="brand"><span class="logo"><svg><use href="#server"/></svg></span><div><h1>InterviewLab</h1><p>MANAGER</p></div></div>
<h2>进入测试控制台</h2><p>输入团队共享密码。本设备可保持登录 7 天。</p>
<label for="pwd">访问密码</label><input type="password" id="pwd" required autocomplete="current-password" placeholder="输入共享密码"><div class="notice" role="alert" id="login-error"></div>
<button id="signin" class="primary">登录 <svg><use href="#arrow"/></svg></button><small>首次运行请在服务器终端设置密码。</small></form>
</main>
<main id="panel" hidden>
<header><div class="brand"><span class="logo"><svg><use href="#server"/></svg></span><div><h1>InterviewLab <span>Manager</span></h1><p id="host"></p></div></div>
<div class="actions"><span id="online" class="badge">连接中</span><button id="logout" class="quiet"><svg><use href="#exit"/></svg>退出</button></div></header>
<nav aria-label="主导航"><button data-page="home"><svg><use href="#server"/></svg>控制台</button><button data-page="builds"><svg><use href="#box"/></svg>构建包</button><button data-page="actions"><svg><use href="#code"/></svg>GitHub Actions</button><button data-page="settings"><svg><use href="#gear"/></svg>设置</button></nav>
<div id="alert" role="status" hidden></div><div id="localError" class="warn" hidden></div>
<section id="p-home" hidden>
<div class="card">
<div class="row main-status"><div><div class="kicker">主项目运行状态</div><div class="running"><b id="run"></b><span id="pid"></span></div></div>
<div class="actions"><button data-action="start" class="primary"><svg><use href="#play"/></svg>启动</button><button data-action="stop"><svg><use href="#stop"/></svg>停止</button><button data-action="restart"><svg><use href="#repeat"/></svg>重启</button></div></div>
<div id="versions"></div>
<div class="strip"><div><strong id="sync"></strong><p id="dl"></p></div><div class="actions"><button data-do="download"><svg><use href="#down"/></svg>立即下载</button><button data-do="cancel" hidden>取消下载</button><button class="primary" data-action="deploy">部署本地最新版</button></div></div>
</div>
<div id="meters" class="meters"></div>
<div class="card"><div class="row"><h2>运行日志</h2><div class="actions"><button data-log="appLog">应用</button><button data-log="managerLog">部署</button></div></div><pre id="log"></pre></div>
</section>
<section id="p-builds" hidden>
<div class="card"><div class="row"><div><h2>本地构建包 <span id="count"></span></h2><p>以 builds 为准，按 Run ID 和尝试次数倒序。不会自动清除历史。</p></div><button data-action="rollback">回滚到上一版</button></div>
<div id="warnings"></div><div id="inventory"></div></div>
</section>
<section id="p-actions" hidden>
<div class="card"><div class="row"><div><h2>GitHub Actions</h2><p id="repo"></p></div><button data-do="refresh"><svg><use href="#repeat"/></svg><span id="refreshtxt">刷新状态</span></button></div>
<div id="connection"></div><div id="workflow"></div>
<div class="strip"><div><strong id="art"></strong><p id="progress"></p></div><div class="actions"><button data-do="download">下载 / 重试下载</button><button data-do="cancel" hidden>取消下载</button><a id="runsurl" rel="noopener noreferrer" target="_blank">查看工作流 ↗</a></div></div>
</div>
</section>
<section id="p-settings" hidden>
<form id="settings"><div class="card"><div class="row"><h2>GitHub 连接</h2><span id="cred" class="badge"></span></div>
<p>只使用服务端 config.json 已批准的来源。新仓库、分支或工作流需先在服务器确认。</p>
<div class="fields">
<label>仓库<input name="repository" required placeholder="RamSong/InterviewLab"></label>
<label>分支选择<select name="branch" required><option value="latest">main / dev 取最新</option><option value="main">仅 main</option><option value="dev">仅 dev</option></select></label>
<label>工作流文件<input name="workflow" required></label>
<label>API 地址<input type="url" name="api" required></label>
<label>构建 Job 名称<input name="buildJob" required></label>
<label>SSH Job 名称<input name="sshJob" required></label>
<label>GitHub Token<input type="password" name="token" autocomplete="new-password" placeholder="留空保留原值，仅发往官方 API"></label>
<label class="check"><input type="checkbox" name="clearToken">清除已保存的令牌</label>
</div></div>
<div class="card"><h2>网络与同步</h2><div class="fields">
<label>连接方式<select name="mode"><option value="direct">直接连接</option><option value="http">HTTP 代理</option><option value="socks5">SOCKS5 代理</option></select></label>
<label>本机或可信代理地址<input type="url" name="proxy" placeholder="http://127.0.0.1:7890"></label>
<label class="wide">自建可信中转（仅预留，不发送请求）<input name="relay" type="url" placeholder="https://…"></label>
<label>页面刷新间隔（秒）<input type="number" name="refreshSeconds" min="15" max="3600" required></label>
<label>SSH 补齐等待（秒）<input type="number" name="waitSeconds" min="10" max="86400" required></label>
</div>
<div class="checks">
<label><span><b>自动补齐下载</b><small>发现缺失后先等 SSH；关闭页面不再发现远端新版本。</small></span><input type="checkbox" name="autoFill"></label>
<label><span><b>自动部署</b><small>立即应用较新的受信版本并启动，可能中断其他人的测试。</small></span><input type="checkbox" name="autoDeploy"></label>
<label><span><b>自动启动</b><small>Manager 启动时一并启动已安装的主项目。</small></span><input type="checkbox" name="autoStart"></label>
</div>
<div class="row"><span class="muted">四人共用同一密码，不区分角色。</span><button class="primary" id="save">保存设置</button></div>
</div></form>
</section>
<footer><span id="tick"></span><span>北京时间 · UTC+8</span></footer>
</main>
<noscript>请启用 JavaScript 使用管理面板。</noscript>
</body></html>`
const cssUI = `
:root{font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;color:#192b31;background:#f3f6f7;--faint:#e3e9ec;--muted:#53696e;--ink:#122d31;--green:#137861;--mint:#e6f7f0}
*{box-sizing:border-box}body{margin:0}button,input,select{font:inherit;color:inherit}button,a,input,select{touch-action:manipulation}a{color:#116859;text-decoration:none}a:hover{text-decoration:underline}svg{width:18px;height:18px;stroke:currentColor;stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round;flex:none}.sprites{position:absolute;width:0;height:0}
h1,h2,p{margin:0}h1{font-size:23px;line-height:1.25;letter-spacing:-.8px}h1 span{font-weight:500;color:var(--muted)}h2{font-size:18px;line-height:1.5}p,.muted,small,.kicker,footer,#pid{color:var(--muted);font-size:13px;overflow-wrap:anywhere}small{display:block;font-weight:400}.kicker{font-size:14px}b,strong,h2{font-weight:650}[hidden]{display:none!important}
#panel{max-width:1030px;margin:auto;padding:30px 32px}header,.row,.brand,.actions,.running,.strip,.badge,button,nav,.vrow,.check,.checks label,.job,footer{display:flex;align-items:center}.row,header,.strip,.job,footer,.checks label{justify-content:space-between;gap:14px}.brand{gap:13px}.brand p{margin-top:3px;font-size:12px}.logo{display:grid;place-items:center;width:47px;height:47px;border-radius:15px;color:#defff0;background:var(--ink);flex:none}.logo svg{width:26px;height:26px}.actions{gap:8px;flex-wrap:wrap}
button{cursor:pointer;justify-content:center;font-weight:550;gap:7px;background:white;border:1px solid #cfdadd;border-radius:10px;padding:9px 15px;line-height:1.4;font-size:14px;white-space:nowrap}button:hover:not(:disabled){border-color:#789596;background:#f6fafa}.primary{background:var(--ink);color:#fff;border-color:var(--ink)}.primary:hover:not(:disabled){background:#205452;color:white}.quiet{border-color:transparent;background:transparent;color:var(--muted)}button:disabled{opacity:.46;cursor:not-allowed}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #50ab9d;outline-offset:3px}
.badge{display:inline-flex;gap:6px;white-space:nowrap;font-size:12px;font-weight:600;border-radius:999px;background:#edf2f4;color:#445b61;padding:4px 10px}.badge.good{color:#11644c;background:var(--mint)}.badge.bad{background:#fff0e7;color:#964622}.badge.wait{background:#fff5d7;color:#805a12}#online::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
nav{gap:7px;margin:24px 0 18px;overflow:auto;scrollbar-width:thin}nav button{border:0;background:transparent;color:#4f6369;border-radius:12px;padding:10px 16px}nav .selected,nav .selected:hover:not(:disabled){background:#dce9e7;color:#134e45}.card,.meters article{background:#fff;border:1px solid var(--faint);border-radius:20px;padding:24px 27px;margin-bottom:16px;box-shadow:0 2px 3px #15373b03}
.running{gap:12px;flex-wrap:wrap}.running b{font-size:26px;letter-spacing:-.6px}#run.good{color:var(--green)}.main-status{padding-bottom:18px}.vrow{gap:15px;border-top:1px solid var(--faint);padding:19px 0;min-width:0}.glyph{display:grid;place-items:center;color:#43626b;background:#eef4f4;border-radius:12px;width:40px;height:40px;flex:none}.vrow>div{min-width:0}.vrow>div:nth-child(2){width:190px;flex-shrink:0;color:var(--muted)}.vrow>div:nth-child(3){flex:1;overflow-wrap:anywhere}.sha{font-size:18px;font-weight:650;letter-spacing:.4px;font-family:ui-monospace,consolas,monospace}.vrow .sha{margin-right:14px}.meta{font-size:13px;color:var(--muted)}.strip{padding:16px;border-radius:13px;background:#f0f6f5;margin-top:9px;flex-wrap:wrap}.strip p:empty{display:none}.strip>div{min-width:0;overflow-wrap:anywhere}
.meters{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.meters article{padding:17px 22px}.meters b{display:block;font-size:22px;letter-spacing:-.4px;margin:4px 0}.meters progress{height:5px;display:block;border:0;width:100%;border-radius:8px;accent-color:#4a968a;background:#e6eeee;overflow:hidden}.meters progress::-webkit-progress-bar{background:#e6eeee}.meters progress::-webkit-progress-value{background:#4a968a;border-radius:8px}pre{font:13px/1.7 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;height:170px;overflow:auto;background:#f4f7f8;color:#344c55;padding:16px;border-radius:12px;margin-bottom:0}button.active{background:#e7f2ee;color:#205947;border-color:#b4d4cd}footer{margin-top:15px}
#alert,.warn,.notice{font-size:14px;color:#824216;overflow-wrap:anywhere}.warn,#alert{background:#fff4e7;border-radius:12px;padding:12px 16px;margin-bottom:15px}#alert.ok{color:#11644c;background:var(--mint)}.notice:empty{display:none}.empty{padding:32px 15px;text-align:center;background:#f5f8f9;border-radius:12px;color:var(--muted);margin-top:18px}
#inventory article,#workflow article,.job,#connection,.checks label{border-top:1px solid var(--faint);padding:16px 0}#inventory article{display:flex;justify-content:space-between;gap:14px;align-items:center;flex-wrap:wrap}#inventory article>div{min-width:0;overflow-wrap:anywhere}#inventory,#connection,#workflow,.checks{margin-top:18px}#inventory b{display:block;font-size:15px}.mono{font:13px/1.6 ui-monospace,Consolas,monospace;color:#526a70;overflow-wrap:anywhere}.job{padding:11px 0;flex-wrap:wrap}.job a{overflow-wrap:anywhere}.job .badge{margin-left:auto}#connection{overflow-wrap:anywhere}#workflow p{margin:4px 0 12px}#repo{margin-top:4px}
input:not([type="checkbox"]),select{width:100%;height:43px;border:1px solid #cfdadd;background:white;border-radius:10px;padding:9px 12px;font-size:14px;margin-top:5px}input::placeholder{color:#7d9298}input[type="checkbox"]{height:19px;width:19px;flex:none;accent-color:var(--green)}label{font-size:14px;color:#344f55}.fields{display:grid;grid-template-columns:1fr 1fr;gap:18px 24px;margin-top:18px}.wide{grid-column:1/-1}.checks label{cursor:pointer}.check{gap:8px;align-self:end;min-height:43px}.checks{margin-bottom:15px}
#login{display:grid;min-height:100vh;place-items:center;padding:20px;background:radial-gradient(ellipse at top,#dfede9,transparent 75%)}#login-form{width:min(410px,100%);padding:36px;border:1px solid #deebe8;box-shadow:0 16px 50px #243e3f0a}#login h2{font-size:24px;margin-top:31px}.brand h1{line-height:1.3}#login .brand p{font:600 11px/1.5 ui-monospace,monospace;letter-spacing:2px}#login label{display:block;margin:23px 0 4px}#login button{margin:18px 0 14px;width:100%;height:45px}#login small{text-align:center}.notice{margin-top:9px}
@media(max-width:780px){#panel{padding:20px 16px}.card{padding:20px}.row,.main-status{flex-wrap:wrap}.vrow{flex-wrap:wrap;gap:8px 12px}.vrow>div:nth-child(2){width:auto}.vrow>div:nth-child(3){flex:1 1 100%;padding-left:52px}.vrow .badge{margin-left:auto}.meters article{padding:14px}.meters b{font-size:18px}.strip .actions{width:100%}.strip .actions button{flex:1}header{flex-wrap:wrap}.fields{gap:14px}.job a{max-width:70%}}
@media(max-width:570px){#panel{padding:16px 12px}h1{font-size:19px}.brand{gap:10px}.brand p{font-size:11px}header>.actions{width:100%;justify-content:space-between}.quiet{padding:5px 7px}nav{gap:3px;justify-content:space-between;margin:13px 0}nav button{font-size:13px;padding:9px 10px}nav svg{display:none}button{font-size:13px;padding:9px 11px}.row{gap:10px}.card{padding:16px;border-radius:16px}.main-status .actions{width:100%}.main-status .actions button{flex:1}.vrow{padding:14px 0}.vrow>div:nth-child(3){padding-left:0}.vrow .sha,.vrow .meta{display:block}.vrow .sha{font-size:16px}.glyph{width:29px;height:29px;border-radius:8px}.strip{padding:12px}.meters{gap:7px}.meters article{border-radius:13px;padding:11px 9px}.meters b{font-size:16px}.meters small,footer{font-size:11px}.fields{grid-template-columns:1fr}#login-form{padding:25px}#inventory article .actions{width:100%}.job{gap:5px}#panel p{font-size:12px}}
`
const jsUI = `'use strict';
const $=id=>document.getElementById(id), many=s=>Array.from(document.querySelectorAll(s));
const text=(id,t)=>$(id).textContent=t??'', show=(id,visible)=>$(id).hidden=!visible;
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const E=escapeHtml,ip=(id,html)=>{if($(id).innerHTML!==html)$(id).innerHTML=html};
const fmt=v=>v?new Date(typeof v==='number'?v*1000:v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
const size=n=>n==null?'—':n>=1073741824?(n/1073741824).toFixed(1)+' GiB':n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
const tiny=s=>s?s.slice(0,8):'—',icon=id=>'<svg aria-hidden="true"><use href="#'+id+'"/></svg>';
const id=b=>b?[b.commitSha||b.head_sha,b.runId||b.id,b.runAttempt||b.run_attempt].join(':'):'';
const stamp=b=>'Run #'+(b.runNumber||b.run_number)+' · 尝试 '+(b.runAttempt||b.run_attempt);
const badge=(s,k='')=>'<span class="badge '+k+'">'+E(s)+'</span>';
const result=(s)=>badge(({success:'成功',failure:'失败',cancelled:'已取消',skipped:'已跳过',pending:'等待中',queued:'排队中',in_progress:'进行中',waiting:'等待中',missing:'未发现',timed_out:'超时',completed:'已结束'})[s]||s||'未知',s==='success'?'good':['failure','timed_out'].includes(s)?'bad':['queued','in_progress','waiting'].includes(s)?'wait':'');
const ops={start:'启动',stop:'停止',restart:'重启',deploy:'部署',rollback:'回滚'};
let S=null,page='home',activeLog='appLog',loaded=false,polling=false,pending=false,offline=false,remoteDue=0,notifyTimer=0,auth=false,previousBusy='';
function notify(msg,ok=false){
 clearTimeout(notifyTimer);$('alert').className=ok?'ok':'';text('alert',msg);show('alert',!!msg);
 if(msg)notifyTimer=setTimeout(()=>show('alert',false),6500)
}
function gate(open){auth=open;show('login',!open);show('panel',open);if(!open){S=null;loaded=false;remoteDue=0;$('settings').reset();text('log','');ip('inventory','');ip('workflow','');ip('versions','');text('login-error','');$('pwd').focus()}}
async function api(name,body){
 const headers={'X-Manager':'1'};if(body){headers['Content-Type']='application/json';if(S)headers['X-CSRF-Token']=S.csrf}
 const r=await fetch('/api/'+name,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,cache:'no-store',signal:AbortSignal.timeout(15000)});
 const v=await r.json();if(!r.ok){if(r.status===401&&name!=='login')gate(false);throw Error(v.error||'操作失败')};return v
}
function choose(next){
 page=next;many('[data-page]').forEach(b=>{const yes=b.dataset.page===page;b.classList.toggle('selected',yes);b.setAttribute('aria-current',yes?'page':'false');show('p-'+b.dataset.page,yes)});
 if(S)render()
}
function showLog(){
 many('[data-log]').forEach(b=>b.classList.toggle('active',b.dataset.log===activeLog));
 const n=$('log'),s=S[activeLog]||'暂无日志。';if(n.textContent!==s){const atEnd=n.scrollHeight-n.scrollTop-n.clientHeight<24||!n.textContent;n.textContent=s;if(atEnd)n.scrollTop=n.scrollHeight}
}
function versionRow(title,kind,b,empty){
 const hash=b?.commitSha||b?.head_sha;
 return '<div class="vrow"><span class="glyph">'+icon(kind)+'</span><div>'+E(title)+'</div><div>'+(b?'<span class="sha" title="'+E(hash)+'">'+tiny(hash)+'</span><span class="meta">'+E((b.branch||b.head_branch)+' · '+fmt(b.builtAt||b.updated_at||b.created_at))+' · '+E(stamp(b))+'</span>':'<span class="muted">'+E(empty)+'</span>')+'</div></div>'
}
function render(){
 const s=S,c=s.cloud||{},r=c.success,a=c.download,b=s.builds.find(x=>x.trusted&&!x.conflict),d=s.deployed,p=s.perf;
 const canDownload=!!a&&s.hasToken&&s.settings.api==='https://api.github.com';
 const status=offline?'管理器断线':s.refreshing?'GitHub 检查中':c.error?(c.reached?'GitHub 可达 · 需检查设置':'GitHub 连接异常'):c.updated?'GitHub 已连接 · '+c.latency+' ms':'GitHub 未检查';
 $('online').className='badge '+(offline||c.error?'bad':c.updated?'good':'');text('online',status);
 text('host','Linux AMD64 · '+s.listen+' · v'+s.version);
 text('tick',offline?'本地状态可能已过期':'本地状态每 3 秒更新');
 const warnings=[s.error,offline?'管理器连接中断，保留上次状态。':'',p.diskTotal&&p.disk<536870912?'磁盘剩余不足 512 MiB，请人工检查；不会清除历史包。':'',s.warnings?.length?'部分构建包未通过校验，详见构建包页。':'',s.builds.some(v=>v.conflict)?'存在同版本校验冲突，已禁止部署。':''].filter(Boolean);
 text('localError',warnings.join(' · '));show('localError',!!warnings.length);
 if(!loaded){
  for(const [k,v] of Object.entries(s.settings)){
   const el=$('settings').elements.namedItem(k);if(!el)continue;
   if(k==='branch'&&!Array.from(el.options).some(o=>o.value===v))el.add(new Option('仅 '+v,v));
   if(el.type==='checkbox')el.checked=v;else el.value=v
  }
  loaded=true
 }
 text('cred',s.hasToken?'已存令牌':'未配置令牌');
 if(previousBusy&&!s.busy&&!s.error)notify(ops[previousBusy]+'操作已完成',true);previousBusy=s.busy;
 text('run',s.busy?(ops[s.busy]+'中…'):s.running?'运行中':s.appReady?'已停止':'尚未安装');
 $('run').className=s.running&&!s.busy?'good':'';
 text('pid',s.running?'PID '+s.pid+' · 127.0.0.1:'+s.appPort:'127.0.0.1:'+s.appPort);
 ip('versions',versionRow('GitHub 最新成功构建','code',r,c.error?'查看 Actions 诊断':c.updated?'暂无成功构建':'等待首次检查')+versionRow('本地最新受信构建包','box',b,'等待已校验的构建包')+versionRow('当前实际部署版本','deploy',d,s.appReady?'现有项目未关联版本':'尚未部署'));
 let sync;
 if(c.error)sync='本次远程检查未完成，保留上次成功记录';else if(r&&id(r)===id(b)&&id(b)===id(d))sync='GitHub、本地与部署版本一致';
 else if(r&&id(r)!==id(b))sync=(!b||r.id>b.runId||r.id===b.runId&&r.run_attempt>b.runAttempt)?'GitHub 上有本地尚未同步的构建':'本地与远端构建不同，请核对版本';
 else if(b&&id(b)!==id(d))sync='本地已就绪，可在合适时部署';else if(b)sync='本地与部署版本一致';else sync='等待构建包 · 默认由 SSH 推送';
 text('sync',sync);
 const dl=s.downloading?'下载中 '+size(s.received)+' / '+size(s.total):s.download;
 text('dl',dl||(a&&!s.hasToken?'要下载 GitHub 构建包，请先配置 Actions 只读令牌。':!s.settings.autoDeploy?'收包后不会自动中断正在进行的测试。':'已启用自动部署'));
 function meter(title,value,ratio){return '<article><small>'+title+'</small><b>'+value+'</b><progress aria-label="'+title+'" max="100" value="'+Math.min(100,Math.max(0,ratio||0))+'"></progress></article>'}
 ip('meters',meter('CPU 使用率',p.cpu>=0?p.cpu.toFixed(1)+'%':'采样中',p.cpu)+meter('内存已用',p.ramTotal?size(p.ram):'—',p.ram/p.ramTotal*100)+meter('磁盘剩余',p.diskTotal?size(p.disk):'—',p.disk/p.diskTotal*100));
 if(page==='home')showLog();
 if(page==='builds'){
  text('count','('+s.builds.length+')');ip('warnings',(s.warnings||[]).map(v=>'<p class="warn">'+E(v)+'</p>').join(''));
  ip('inventory',s.builds.length?s.builds.map(v=>{
   const isCurrent=id(v)===id(d),isOlder=d&&(v.runId<d.runId||v.runId===d.runId&&v.runAttempt<d.runAttempt);
   const op=isOlder?'rollback':'deploy';
   return '<article><div><b>'+E(v.packageName)+'</b><p>'+E(v.branch)+' · '+E(fmt(v.builtAt))+' · Run '+v.runId+' · '+E(stamp(v))+' · '+size(v.size)+' · '+E(v.via)+'</p><div class="mono">'+E(v.commitSha)+'</div></div><div class="actions">'+(v.conflict?badge('校验冲突','bad'):!v.trusted?badge('非当前可信来源','wait'):isCurrent?badge('当前部署','good'):'<button data-action="'+op+'" data-name="'+E(v.packageName)+'">'+(isOlder?'回滚至此版':'部署此版')+'</button>')+'</div></article>'
  }).join(''):'<div class="empty">暂无构建包。SSH 上传完成并通过校验后会在这里显示。</div>')
 }
 if(page==='actions'){
  const base='https://github.com/'+s.settings.repository+'/actions';
  text('repo',s.settings.repository+' · '+(s.settings.branch==='latest'?'main / dev 取最新':s.settings.branch)+' / '+s.settings.workflow);$('runsurl').href=base;text('refreshtxt',s.refreshing?'检查中…':c.error?'重试连接':'刷新状态');
  ip('connection',badge(status,c.error?'bad':c.updated?'good':'')+((c.branches||[]).map(x=>'<p>'+E(x.branch)+' · '+(x.sha?'<span class="mono">'+E(x.sha)+'</span>'+(x.protected?' · 已保护':''):'未创建或无访问权限')+'</p>').join('')||'<p>分支尚未检查</p>')+'<p>最近检查 '+fmt(c.checked)+' · 最近成功同步 '+fmt(c.updated)+'</p>'+(c.error?'<div class="notice">'+E(c.error)+'</div>':'')+'<p>'+E(c.info||'')+'</p>');
  const w=c.latest;
  ip('workflow',w?'<article><div class="row"><h2>'+E(w.name)+' · '+E(w.head_branch)+' · #'+w.run_number+'</h2>'+result(w.conclusion||w.status)+'</div><p>'+E(w.head_sha)+' · '+fmt(w.created_at)+'</p><div class="actions">构建 '+result(w.build)+' SSH 推送 '+result(w.ssh)+'</div><p><a href="'+base+'/runs/'+w.id+'/attempts/'+w.run_attempt+'" target="_blank" rel="noopener noreferrer">打开本次运行与日志 ↗</a></p>'+(w.jobs||[]).map(j=>'<div class="job"><a href="'+base+'/runs/'+w.id+'/job/'+j.id+'" target="_blank" rel="noopener noreferrer">'+E(j.name)+' ↗</a>'+result(j.conclusion||j.status)+'</div>').join('')+'</article>':'<div class="empty">尚无可展示的工作流。确认默认分支已配置工作流，并有受信分支的 push 记录。</div>');
  text('art',a?('可下载版本 · '+a.head_branch+' · '+tiny(a.head_sha)+' · '+stamp(a)+' · '+size(a.artifact.size)):!r?'未发现成功构建':r.artifact?.expired?'最新成功构建的 Artifact 已过期':'成功构建暂无可用 Artifact');
  text('progress',dl||(a&&!s.hasToken?'请先在设置添加只读 GitHub Token，公开仓库下载 Artifact 也需授权。':'重试仅重新连接或下载，不会触发 GitHub 重新构建。'))
 }
 many('[data-action]').forEach(n=>{const a=n.dataset.action;n.disabled=offline||pending||!!s.busy||(a==='start'&&(s.running||!s.appReady))||(['stop','restart'].includes(a)&&!s.running)||(a==='deploy'&&!n.dataset.name&&(!b||id(b)===id(d)))||(a==='rollback'&&!n.dataset.name&&!d)});
 many('[data-do="download"]').forEach(n=>{n.disabled=offline||pending||!canDownload||s.downloading;n.hidden=s.downloading});
 many('[data-do="cancel"]').forEach(n=>{n.hidden=!s.downloading;n.disabled=offline||pending});
 many('[data-do="refresh"]').forEach(n=>n.disabled=offline||pending||s.refreshing);
 $('save').disabled=offline||pending||s.downloading||s.refreshing||!!s.busy
}
async function refreshRemote(){
 if(!auth||!S||document.hidden||offline||pending||S.refreshing)return;
 remoteDue=Date.now()+S.settings.refreshSeconds*1000;
 try{await api('refresh',{});S.refreshing=true;render()}catch(e){notify(e.message)}
}
async function poll(force=false){
 if(polling||(!auth&&!force)||document.hidden&&!force)return;
 polling=true;
 try{
  const status=await api('status');if(!auth&&!force)return;S=status;offline=false;
  if(!auth)gate(true);render();
  if(Date.now()>=remoteDue)await refreshRemote()
 }catch(e){if(S&&auth){offline=true;render()}else if(force&&e.message!=='请登录'){gate(false);text('login-error','无法连接 Manager，请刷新页面。')}}
 finally{polling=false}
}
$('login-form').onsubmit=async e=>{
 e.preventDefault();$('signin').disabled=true;
 try{await api('login',{password:$('pwd').value});$('pwd').value='';await poll(true)}
 catch(e){text('login-error',e.message)}
 finally{$('signin').disabled=false}
};
$('logout').onclick=async()=>{try{await api('logout',{});gate(false)}catch(e){notify(e.message)}};
$('settings').onsubmit=async e=>{
 e.preventDefault();const form=e.currentTarget,b={};
 for(const el of form.elements)if(el.name)b[el.name]=el.type==='checkbox'?el.checked:el.type==='number'?el.valueAsNumber:el.value.trim();
 if(b.autoDeploy&&!S.settings.autoDeploy&&!confirm('自动部署将启动较新的受信版本，可能打断团队测试。确认启用？'))return;
 if(b.clearToken&&b.token){notify('请勿同时填写和清除令牌');return}
 pending=true;render();
 try{await api('settings',b);form.elements.token.value='';form.elements.clearToken.checked=false;loaded=false;remoteDue=0;notify('配置已保存',true)}
 catch(e){notify(e.message)}finally{pending=false;await poll()}
};
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b||b.disabled)return;
 const {action,do:op,page:target,log}=b.dataset;
 if(target){choose(target);return}
 if(log){activeLog=log;showLog();return}
 if(op==='refresh'){await refreshRemote();return}
 if(!action&&!op)return;
 if(action&&action!=='start'&&!confirm('确认'+ops[action]+(b.dataset.name?' '+b.dataset.name:'')+'？\\n这可能中断其他成员的测试。'.replace('\\n','\n')))return;
 pending=true;render();
 try{
  if(action){await api('control',{action,name:b.dataset.name||''});previousBusy=action;notify('已提交，正在'+ops[action]+'…',true)}
  else await api(op,{})
 }catch(e){notify(e.message)}
 finally{pending=false;await poll()}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll()});
choose('home');poll(true);setInterval(()=>poll(),3000);
`
