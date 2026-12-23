package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func fixture(t *testing.T) *Manager {
	t.Helper()
	root := t.TempDir()
	m := &Manager{home: filepath.Join(root, "mgr"), app: filepath.Join(root, "app"), addr: "127.0.0.1:0", port: 19168}
	must(t, m.setup())
	t.Cleanup(func() { m.lock.Close() })
	return m
}

type entry struct {
	name, body string
	kind       byte
}

func archive(t *testing.T, files ...entry) []byte {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	if len(files) == 0 {
		files = []entry{{"package.json", `{"scripts":{"start":"node index.js"}}`, tar.TypeReg}, {"index.js", "console.log('hello')", tar.TypeReg}}
	}
	for _, f := range files {
		h := &tar.Header{Name: f.name, Size: int64(len(f.body)), Typeflag: f.kind, Mode: 0644}
		if f.kind == tar.TypeSymlink || f.kind == tar.TypeLink {
			h.Linkname = "../outside"
		}
		must(t, tw.WriteHeader(h))
		_, e := tw.Write([]byte(f.body))
		must(t, e)
	}
	must(t, tw.Close())
	must(t, gz.Close())
	return buf.Bytes()
}
func fixtureManifest(run int64) Manifest {
	return Manifest{SchemaVersion: 1, Project: "InterviewLab", Repository: "RamSong/InterviewLab", Branch: "dev", Platform: "linux-x64", CommitSHA: strings.Repeat("a", 40), RunID: run, RunNumber: 3, Attempt: 2, BuiltAt: "2026-12-15T11:30:00Z", Name: fmt.Sprintf("InterviewLab-dev-linux-x64-20261215-193000-aaaaaaaa-r%d-a2", run)}
}
func packageDir(t *testing.T, m *Manager, b Manifest, data []byte, ssh bool) string {
	t.Helper()
	p := m.at("incoming", "download")
	if ssh {
		p = m.at("incoming", "ssh")
	}
	d, e := os.MkdirTemp(p, "unit-")
	must(t, e)
	left := copyJSON(b)
	sum := []byte(digest(data) + "  " + b.file() + "\n")
	must(t, writeFile(filepath.Join(d, "manifest.json"), left))
	must(t, writeFile(filepath.Join(d, "SHA256SUMS"), sum))
	must(t, writeFile(filepath.Join(d, b.file()), data))
	if ssh {
		must(t, writeFile(filepath.Join(d, ".ready"), nil))
	}
	return d
}
func TestMetadata(t *testing.T) {
	good := fixtureManifest(44)
	must(t, good.valid())
	for _, change := range []func(*Manifest){
		func(b *Manifest) { b.Branch = "pr" }, func(b *Manifest) { b.Name = "../bad" }, func(b *Manifest) { b.RunID++ }, func(b *Manifest) { b.CommitSHA = "123" }, func(b *Manifest) { b.Project = "other" }, func(b *Manifest) { b.BuiltAt = "2026-12-15T11:30:01Z" }, func(b *Manifest) { b.Platform = "windows" }, func(b *Manifest) { b.Attempt = 1 },
	} {
		b := good
		change(&b)
		if b.valid() == nil {
			t.Fatal("invalid manifest accepted", b)
		}
	}
}
func TestSSHStagingAndRestart(t *testing.T) {
	m := fixture(t)
	b := fixtureManifest(81)
	p := packageDir(t, m, b, archive(t), true)
	marker := filepath.Join(p, ".ready")
	must(t, os.Rename(marker, marker+".tmp"))
	m.scan()
	if len(m.builds) != 0 {
		t.Fatal("accepted incomplete")
	}
	must(t, os.Rename(marker+".tmp", marker))
	must(t, os.Chmod(marker, 0660))
	m.scan()
	if len(m.builds) != 0 {
		t.Fatal("accepted group-writable marker")
	}
	must(t, os.Chmod(marker, 0600))
	m.scan()
	if len(m.builds) != 1 || !m.builds[0].Trusted {
		t.Fatal(m.lastError, m.builds)
	}
	if isDir(p) {
		t.Fatal("did not finish stage")
	}
	m.lock.Close()
	other := &Manager{home: m.home, app: m.app, port: m.port}
	must(t, other.setup())
	defer other.lock.Close()
	other.scan()
	if len(other.builds) != 1 || !other.builds[0].Trusted {
		t.Fatal("restart inventory")
	}
	must(t, writeFile(other.at("builds", b.Name, b.file()), []byte("truncated")))
	other.scan()
	if len(other.builds) != 0 || len(other.warnings) == 0 {
		t.Fatal("tamper not detected")
	}
}
func TestSSHInboxPermissionsAndLegacyMarker(t *testing.T) {
	m := fixture(t)
	b := fixtureManifest(101)
	p := packageDir(t, m, b, archive(t), true)
	dir := m.at("incoming", "ssh")
	must(t, os.Chmod(dir, 0777))
	m.scan()
	if len(m.builds) != 0 || m.sshInboxError == "" {
		t.Fatal("unsafe inbox accepted")
	}
	must(t, os.Chmod(dir, 0700))
	f := filepath.Join(p, ".ready")
	must(t, os.Remove(f))
	must(t, os.Symlink("manifest.json", f))
	if m.sshPackage(p) == nil {
		t.Fatal("accepted symlink marker")
	}
	must(t, os.Remove(f))
	must(t, writeFile(f, []byte(strings.Repeat("a", 64))))
	m.scan()
	if len(m.builds) != 1 || m.builds[0].Via != "SSH" || !m.builds[0].Trusted {
		t.Fatal("pending legacy marker did not migrate")
	}
}
func TestRetainExistingReceiptKey(t *testing.T) {
	m := fixture(t)
	key := m.key
	must(t, os.Rename(m.at("state", "internal.key"), m.at("state", "upload.key")))
	b := fixtureManifest(104)
	must(t, m.sshPackage(packageDir(t, m, b, archive(t), true)))
	must(t, m.lock.Close())
	n := &Manager{home: m.home, app: m.app, port: m.port}
	must(t, n.setup())
	defer n.lock.Close()
	n.scan()
	if n.key != key || len(n.builds) != 1 || !n.builds[0].Trusted || fileOK(n.at("state", "internal.key")) {
		t.Fatal("legacy receipt authentication was not preserved")
	}
}
func TestConcurrentDedupAndConflict(t *testing.T) {
	m := fixture(t)
	b := fixtureManifest(51)
	a := archive(t)
	dirs := []string{packageDir(t, m, b, a, false), packageDir(t, m, b, a, false)}
	var wg sync.WaitGroup
	result := make(chan bool, 2)
	for i, via := range []string{"SSH", "GitHub"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			added, e := m.importDir(dirs[i], via, m.cfg, nil)
			if e != nil {
				t.Error(e)
			}
			result <- added
		}()
	}
	wg.Wait()
	if (<-result) == (<-result) || len(m.builds) != 1 {
		t.Fatal("did not deduplicate")
	}
	conflict := archive(t, entry{"package.json", `{"scripts":{"start":"other"}}`, tar.TypeReg})
	if _, e := m.importDir(packageDir(t, m, b, conflict, false), "SSH", m.cfg, nil); e == nil {
		t.Fatal("missed conflict")
	}
	if _, e := m.selectBuild(b.Name); e == nil {
		t.Fatal("conflict deployable")
	}
	data, e := os.ReadFile(m.at("builds", b.Name, b.file()))
	must(t, e)
	if !bytes.Equal(data, a) {
		t.Fatal("overwrote history")
	}
}
func TestRejectArchivePaths(t *testing.T) {
	for _, bad := range []entry{{"../outside", "x", tar.TypeReg}, {"/tmp/x", "x", tar.TypeReg}, {"dir/link", "", tar.TypeSymlink}, {"dir/hard", "", tar.TypeLink}, {".env", "x", tar.TypeReg}, {"dir/.env.production", "x", tar.TypeReg}, {"bad\\file", "x", tar.TypeReg}} {
		m := fixture(t)
		d := packageDir(t, m, fixtureManifest(15), archive(t, entry{"package.json", `{"scripts":{"start":"node index.js"}}`, tar.TypeReg}, bad), false)
		if _, e := inspectDir(d, t.TempDir()); e == nil {
			t.Fatal("accepted", bad.name)
		}
	}
}
func TestAuthAndOrigin(t *testing.T) {
	m := fixture(t)
	must(t, m.setPassword("合成测试"))
	send := func(path, body, origin, csrf string, c *http.Cookie) *httptest.ResponseRecorder {
		method := "POST"
		if body == "" {
			method = "GET"
		}
		r := httptest.NewRequest(method, "http://localhost:3001"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Manager", "1")
		r.Header.Set("Origin", origin)
		r.Header.Set("X-CSRF-Token", csrf)
		if c != nil {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		m.ServeHTTP(w, r)
		return w
	}
	home := "http://localhost:3001"
	if send("/api/status", "", "", "", nil).Code != 401 {
		t.Fatal("anonymous data")
	}
	if send("/api/login", `{"password":"test"}`, "http://other", "", nil).Code != 403 {
		t.Fatal("cross-origin")
	}
	w := send("/api/login", `{"password":"合成测试"}`, home, "", nil)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	c := w.Result().Cookies()[0]
	if !c.HttpOnly || c.MaxAge != 604800 || c.SameSite != http.SameSiteStrictMode {
		t.Fatal("cookie")
	}
	m.token = "never-expose-this-token"
	res := send("/api/status", "", "", "", c)
	if res.Code != 200 || strings.Contains(res.Body.String(), m.token) || strings.Contains(res.Body.String(), m.key) {
		t.Fatal("status leak")
	}
	var s struct{ CSRF string }
	must(t, json.Unmarshal(res.Body.Bytes(), &s))
	if send("/api/logout", "{}", home, "", c).Code != 403 {
		t.Fatal("csrf")
	}
	if send("/api/control", `{"action":"arbitrary"}`, home, s.CSRF, c).Code != 409 {
		t.Fatal("command")
	}
	if send("/api/logout", "{}", home, s.CSRF, c).Code != 200 || send("/api/status", "", "", "", c).Code != 401 {
		t.Fatal("logout")
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func response(status int, value any) *http.Response {
	data, ok := value.([]byte)
	if !ok {
		data = copyJSON(value)
	}
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(data))}
}
func trustedRun(b Manifest) Run {
	r := Run{ID: b.RunID, Number: b.RunNumber, Attempt: b.Attempt, SHA: b.CommitSHA, Branch: b.Branch, Event: "push", Path: ".github/workflows/" + interviewLabSource(b.Branch).Workflow, Conclusion: "failure", Status: "completed"}
	r.Repo.Full = b.Repository
	r.Head.Full = b.Repository
	return r
}
func TestGitHubSeparateJobTrust(t *testing.T) {
	b := fixtureManifest(91)
	r := trustedRun(b)
	bad := r
	bad.Event = "pull_request"
	fork := r
	fork.Head.Full = "someone/InterviewLab"
	wrong := r
	wrong.Path = ".github/workflows/untrusted.yml"
	g := newGit(defaults(), "pretend")
	if bad.trusted(g.cfg) || fork.trusted(g.cfg) || wrong.trusted(g.cfg) {
		t.Fatal("trusted non-push")
	}
	jobs := []Job{{1, g.cfg.BuildJob, "completed", "success", 2, b.CommitSHA, b.RunID}, {2, g.cfg.SSHJob, "completed", "failure", 2, b.CommitSHA, b.RunID}}
	g.client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(req.URL.Path, "/branches/main"):
			return response(404, nil), nil
		case strings.HasSuffix(req.URL.Path, "/branches/dev"):
			return response(200, map[string]any{"commit": map[string]string{"sha": b.CommitSHA}}), nil
		case strings.HasSuffix(req.URL.Path, "/runs"):
			return response(200, map[string]any{"workflow_runs": []Run{bad, fork, wrong, r}}), nil
		case strings.HasSuffix(req.URL.Path, "/attempts/2/jobs"):
			return response(200, map[string]any{"jobs": jobs}), nil
		case strings.HasSuffix(req.URL.Path, "/artifacts"):
			return response(200, map[string]any{"artifacts": []Artifact{{ID: 12, Name: b.Name, Size: 100}}}), nil
		default:
			t.Fatal(req.URL.Path)
			return nil, nil
		}
	})
	state, e := g.status(context.Background())
	must(t, e)
	if state.Success == nil || !state.Success.downloadable() || state.Success.SSH != "failure" || state.Success.Conclusion != "failure" {
		t.Fatal("conflated workflow and job")
	}
	jobs[0].Attempt = 1
	state, e = g.status(context.Background())
	must(t, e)
	if state.Success != nil {
		t.Fatal("stale attempt")
	}
}
func TestArtifactRedirectAndIntegrity(t *testing.T) {
	m := fixture(t)
	b := fixtureManifest(99)
	stage := packageDir(t, m, b, archive(t), false)
	var zipbuf bytes.Buffer
	zw := zip.NewWriter(&zipbuf)
	for _, name := range []string{"manifest.json", "SHA256SUMS", b.file()} {
		d, e := os.ReadFile(filepath.Join(stage, name))
		must(t, e)
		w, e := zw.Create(name)
		must(t, e)
		_, e = w.Write(d)
		must(t, e)
	}
	must(t, zw.Close())
	g := newGit(m.cfg, "fake")
	run := trustedRun(b)
	run.Build = "success"
	run.Artifact = Artifact{ID: 88, Name: b.Name, Size: int64(zipbuf.Len()), Digest: "sha256:" + digest(zipbuf.Bytes())}
	g.client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "api.github.com" {
			if req.Header.Get("Authorization") != "Bearer fake" {
				t.Fatal("missing token")
			}
			resp := response(302, nil)
			resp.Header.Set("Location", "https://fixture.blob.core.windows.net/signed?sample")
			resp.Request = req
			return resp, nil
		}
		if req.Header.Get("Authorization") != "" {
			t.Fatal("token leak to redirect")
		}
		return response(200, zipbuf.Bytes()), nil
	})
	must(t, m.fetch(context.Background(), g, run))
	if len(m.builds) != 1 || !m.builds[0].Trusted {
		t.Fatal("wrong inventory")
	}
	run.Artifact.Digest = "sha256:abc"
	if m.fetch(context.Background(), g, run) == nil {
		t.Fatal("incorrect digest")
	}
	if safeRedirect("https://github.com.attacker.example/path") || safeRedirect("http://github.com/") || safeRedirect("https://one.blob.core.windows.net@attacker.example/") {
		t.Fatal("unsafe redirection")
	}
}
func TestBackoffAndCancel(t *testing.T) {
	g := newGit(defaults(), "")
	g.client.Transport = roundTrip(func(*http.Request) (*http.Response, error) {
		r := response(429, nil)
		r.Header.Set("Retry-After", "90")
		return r, nil
	})
	if _, e := g.status(context.Background()); e == nil || g.retryAt < time.Now().Unix()+85 {
		t.Fatal("rate limit")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if waitContext(ctx, time.Hour) == nil {
		t.Fatal("cancel")
	}
}
func TestPersistentCopy(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "old")
	b := filepath.Join(root, "new")
	must(t, os.MkdirAll(a, 0700))
	must(t, os.MkdirAll(b, 0700))
	for _, n := range []string{".env", "apps/server/.env.local", "apps/api/state.sqlite-wal", "uploads/a", "data/notes.json", "recordings/file.wav", "web/history/u", "public/code.js"} {
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(a, n)), 0700))
		must(t, os.WriteFile(filepath.Join(a, n), []byte("ok"), 0600))
	}
	must(t, preserve(a, b, defaults()))
	for _, n := range []string{".env", "apps/server/.env.local", "apps/api/state.sqlite-wal", "uploads/a", "data/notes.json", "recordings/file.wav", "web/history/u"} {
		if !fileOK(filepath.Join(b, n)) {
			t.Fatal("missing", n)
		}
	}
	if fileOK(filepath.Join(b, "public/code.js")) {
		t.Fatal("copied stale application code")
	}
}
func TestTrustAnchor(t *testing.T) {
	m := fixture(t)
	v := m.cfg.Settings
	v.Repository = "other/untrusted"
	if m.changeSettings(v, "", false) == nil {
		t.Fatal("trusted new repo")
	}
	v = m.cfg.Settings
	v.API = "https://not-approved.example"
	if m.changeSettings(v, "fake", false) == nil {
		t.Fatal("untrusted api")
	}
}

func TestQuotedRunIDFromActualWorkflow(t *testing.T) {
	v := map[string]any{
		"schemaVersion": 1, "project": "InterviewLab", "repository": "RamSong/InterviewLab",
		"branch": "main", "platform": "linux-x64", "commitSha": "2a83f326e47ad0d76c18d36483fb91f29f47f2db",
		"runId": "49543712150", "runNumber": 1, "runAttempt": 1, "builtAt": "2026-12-15T20:49:34+08:00",
		"packageName": "InterviewLab-main-linux-x64-20261215-204934-2a83f32-r49543712150-a1.tar.gz",
	}
	var b Manifest
	must(t, readManifestJSON(copyJSON(v), &b))
	b.Name = strings.TrimSuffix(b.Name, ".tar.gz")
	must(t, b.valid())
	if b.RunID != 49543712150 {
		t.Fatal("wrong Run ID", b.RunID)
	}
	for _, bad := range []any{" 49543712150", "1e2", 1.5, nil, "9223372036854775808", "0", "-1", true, "001", "+1"} {
		v["runId"] = bad
		if readManifestJSON(copyJSON(v), &b) == nil {
			t.Fatal("accepted invalid decimal Run ID", bad)
		}
	}
}
func fixturesWithBranch(id int64, branch string) Manifest {
	b := fixtureManifest(id)
	b.Branch = branch
	b.Name = strings.Replace(b.Name, "InterviewLab-dev-", "InterviewLab-"+branch+"-", 1)
	return b
}
func TestLatestBranchesAndFallbackArtifact(t *testing.T) {
	main := fixturesWithBranch(100, "main")
	dev := fixturesWithBranch(99, "dev")
	latestPR := fixturesWithBranch(102, "main")
	untrusted := fixturesWithBranch(101, "topic")
	pull := trustedRun(latestPR)
	pull.Event = "pull_request"
	g := newGit(defaults(), "synthetic")
	missingDev := false
	missingMain := false
	g.client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(req.URL.Path, "/branches/main"):
			if missingMain {
				return response(404, nil), nil
			}
			return response(200, map[string]any{"protected": true, "commit": map[string]string{"sha": main.CommitSHA}}), nil
		case strings.HasSuffix(req.URL.Path, "/branches/dev"):
			if missingDev {
				return response(404, nil), nil
			}
			return response(200, map[string]any{"commit": map[string]string{"sha": dev.CommitSHA}}), nil
		case strings.HasSuffix(req.URL.Path, "/runs"):
			return response(200, map[string]any{"workflow_runs": []Run{trustedRun(dev), pull, trustedRun(untrusted), trustedRun(main)}}), nil
		case strings.HasSuffix(req.URL.Path, "/jobs"):
			v := dev
			if strings.Contains(req.URL.Path, "/runs/100/") {
				v = main
			} else if !strings.Contains(req.URL.Path, "/runs/99/") {
				t.Fatalf("queried jobs for untrusted branch/event: %s", req.URL.Path)
			}
			jobs := []Job{{1, g.cfg.BuildJob, "completed", "success", 2, v.CommitSHA, v.RunID}, {2, g.cfg.SSHJob, "completed", "failure", 2, v.CommitSHA, v.RunID}}
			return response(200, map[string]any{"jobs": jobs}), nil
		case strings.HasSuffix(req.URL.Path, "/runs/100/artifacts"):
			return response(200, map[string]any{"artifacts": []Artifact{{ID: 1, Name: main.Name, Size: 200, Expired: true}}}), nil
		case strings.HasSuffix(req.URL.Path, "/runs/99/artifacts"):
			return response(200, map[string]any{"artifacts": []Artifact{{ID: 2, Name: dev.Name, Size: 200}}}), nil
		default:
			t.Fatalf("unexpected API call: %s", req.URL.Path)
			return nil, nil
		}
	})
	out, e := g.status(context.Background())
	must(t, e)
	if out.Latest == nil || out.Latest.ID != 100 || out.Success == nil || out.Success.Branch != "main" || out.Download == nil || out.Download.Branch != "dev" || len(out.Branches) != 2 || !out.Branches[0].Protected {
		t.Fatalf("wrong branch/artifact selection: %+v", out)
	}
	missingDev = true
	out, e = g.status(context.Background())
	must(t, e)
	if out.Success == nil || out.Success.Branch != "main" || out.Download != nil || out.Branches[1].SHA != "" {
		t.Fatal("nonexistent dev should not block main or be selected")
	}
	missingDev = false
	missingMain = true
	out, e = g.status(context.Background())
	must(t, e)
	if out.Download == nil || out.Download.Branch != "dev" {
		t.Fatal("dev-only should work without main")
	}
	g.cfg.Branch = "dev"
	missingMain = false
	out, e = g.status(context.Background())
	must(t, e)
	if out.Success == nil || out.Success.Branch != "dev" || len(out.Branches) != 1 {
		t.Fatal("single branch selection ignored")
	}
}
func TestLegacyProfileAndReceipts(t *testing.T) {
	m := fixture(t)
	m.cfg.Source = legacyInterviewLabSource()
	m.cfg.Trusted = []Source{m.cfg.Source}
	m.cfg.AutoStart = true
	m.cfg.AutoDeploy = true
	m.cfg.AutoFill = true
	m.cfg.Mode = "http"
	m.cfg.Proxy = "http://127.0.0.1:7890"
	m.cfg.HealthPath = "/custom"
	m.cfg.Persist = append(m.cfg.Persist, "sessions")
	must(t, m.cfg.valid())
	orig := m.cfg
	b := fixtureManifest(421)
	must(t, m.sshPackage(packageDir(t, m, b, archive(t), true)))
	if len(m.builds) != 1 || !m.builds[0].Trusted {
		t.Fatal("1.0.0 receipt not trusted")
	}
	next, e := updateProfile(m.cfg, latestBranch)
	must(t, e)
	if next.Source != interviewLabSource(latestBranch) || !next.AutoStart || !next.AutoFill || next.AutoDeploy || next.Mode != orig.Mode || next.Proxy != orig.Proxy || next.HealthPath != orig.HealthPath || len(next.Persist) != len(orig.Persist) {
		t.Fatalf("unsafe or lossy profile change: %+v", next)
	}
	m.cfg = next
	m.scan()
	if len(m.builds) != 1 || !m.builds[0].Trusted {
		t.Fatal("1.0.0 receipt was lost")
	}
	m.cfg.Branch = "main"
	m.scan()
	if m.builds[0].Trusted {
		t.Fatal("dev package trusted when main selected")
	}
	m.cfg.Branch = latestBranch
	m.cfg.AutoDeploy = true
	again, e := updateProfile(m.cfg, latestBranch)
	must(t, e)
	if !again.AutoDeploy {
		t.Fatal("idempotent profile changed preferences")
	}
}
func TestCrossBranchHighWater(t *testing.T) {
	hi := fixturesWithBranch(101, "dev")
	lo := fixturesWithBranch(100, "main")
	current := Build{Manifest: lo}
	d := deployment{High: hi, Current: &current}
	newer := fixturesWithBranch(102, "main")
	if d.canAutoDeploy(lo) || d.canAutoDeploy(hi) || !d.canAutoDeploy(newer) {
		t.Fatal("cross-branch rollback barrier")
	}
	newer.Repository = "Other/InterviewLab"
	if d.canAutoDeploy(newer) {
		t.Fatal("new repository unexpectedly deployed")
	}
}
