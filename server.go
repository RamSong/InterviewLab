package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

// ---------- API: providers ----------

func handleProviders(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var ps []Provider
		db.Order("created_at desc").Find(&ps)
		writeJSON(w, ps)
	case http.MethodPost:
		var p Provider
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if p.Protocol == "" {
			p.Protocol = "openai"
		}
		p.ID = NewID()
		if err := db.Create(&p).Error; err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, p)
	case http.MethodPut:
		var p Provider
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		var old Provider
		if err := db.First(&old, "id = ?", p.ID).Error; err != nil {
			http.Error(w, "not found", 404)
			return
		}
		// 不传 key 则保留旧 key
		if p.APIKey == "" {
			p.APIKey = old.APIKey
		}
		db.Model(&old).Updates(map[string]interface{}{
			"name": p.Name, "base_url": p.BaseURL, "api_key": p.APIKey,
			"protocol": p.Protocol, "note": p.Note,
		})
		writeJSON(w, old)
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		db.Delete(&Provider{}, "id = ?", id)
		writeJSON(w, map[string]bool{"ok": true})
	}
}

// ---------- API: prompts ----------

func handlePrompts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var ps []Prompt
		db.Order("created_at desc").Find(&ps)
		writeJSON(w, ps)
	case http.MethodPost:
		var p Prompt
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		p.ID = NewID()
		db.Create(&p)
		writeJSON(w, p)
	case http.MethodDelete:
		db.Delete(&Prompt{}, "id = ?", r.URL.Query().Get("id"))
		writeJSON(w, map[string]bool{"ok": true})
	}
}

// ---------- API: models（从远端拉取模型列表） ----------

// resolveProvider 先看请求内联的接入点（在线模式），否则按 id 查库。
func resolveProvider(inline *Provider, id string) (Provider, error) {
	if inline != nil && inline.BaseURL != "" {
		p := *inline
		if p.ID == "" {
			p.ID = NewID()
		}
		if p.Protocol == "" {
			p.Protocol = "openai"
		}
		return p, nil
	}
	var p Provider
	if err := db.First(&p, "id = ?", id).Error; err != nil {
		return p, err
	}
	return p, nil
}

func handleModels(w http.ResponseWriter, r *http.Request) {
	var p Provider
	if r.Method == http.MethodPost {
		var body struct {
			ProviderID string    `json:"providerId"`
			Provider   *Provider `json:"provider"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
			return
		}
		var err error
		if p, err = resolveProvider(body.Provider, body.ProviderID); err != nil {
			http.Error(w, "provider not found", 404)
			return
		}
	} else {
		var err error
		if p, err = resolveProvider(nil, r.URL.Query().Get("providerId")); err != nil {
			http.Error(w, "provider not found", 404)
			return
		}
	}
	switch p.Protocol {
	case "openai", "openai_responses":
		url := strings.TrimRight(p.BaseURL, "/") + "/models"
		req, _ := http.NewRequest("GET", url, nil)
		req.Header.Set("Authorization", "Bearer "+p.APIKey)
		resp, err := httpClient.Do(req)
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		defer resp.Body.Close()
		var out struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			http.Error(w, "bad response: "+err.Error(), 502)
			return
		}
		ids := []string{}
		for _, m := range out.Data {
			ids = append(ids, m.ID)
		}
		sort.Strings(ids)
		writeJSON(w, ids)
	case "anthropic":
		url := strings.TrimRight(p.BaseURL, "/") + "/models"
		req, _ := http.NewRequest("GET", url, nil)
		req.Header.Set("x-api-key", p.APIKey)
		req.Header.Set("anthropic-version", "2023-06-01")
		resp, err := httpClient.Do(req)
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		defer resp.Body.Close()
		var out struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		json.NewDecoder(resp.Body).Decode(&out)
		ids := []string{}
		for _, m := range out.Data {
			ids = append(ids, m.ID)
		}
		sort.Strings(ids)
		writeJSON(w, ids)
	case "gemini":
		base := strings.TrimRight(p.BaseURL, "/")
		if !strings.Contains(base, "/v1beta") && !strings.Contains(base, "/v1") {
			base += "/v1beta"
		}
		url := base + "/models?key=" + p.APIKey
		resp, err := httpClient.Get(url)
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		defer resp.Body.Close()
		var out struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		json.NewDecoder(resp.Body).Decode(&out)
		ids := []string{}
		for _, m := range out.Models {
			ids = append(ids, strings.TrimPrefix(m.Name, "models/"))
		}
		sort.Strings(ids)
		writeJSON(w, ids)
	default:
		http.Error(w, "unknown protocol", 400)
	}
}

// ---------- API: history ----------

func handleHistory(w http.ResponseWriter, r *http.Request) {
	var runs []TestRun
	q := db.Order("created_at desc").Limit(300)
	if pid := r.URL.Query().Get("providerId"); pid != "" {
		q = q.Where("provider_id = ?", pid)
	}
	q.Find(&runs)
	writeJSON(w, runs)
}

func handleRunDetail(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	var run TestRun
	if err := db.First(&run, "id = ?", id).Error; err != nil {
		http.Error(w, "not found", 404)
		return
	}
	writeJSON(w, run)
}

func handleStats(w http.ResponseWriter, r *http.Request) {
	var runs []TestRun
	db.Order("created_at desc").Limit(500).Find(&runs)
	// 聚合: 按 provider+model+mode
	type agg struct {
		Key      string  `json:"key"`
		Count    int     `json:"count"`
		OkCount  int     `json:"okCount"`
		AvgFirst float64 `json:"avgFirst"`
		AvgTotal float64 `json:"avgTotal"`
		AvgTPS   float64 `json:"avgTps"`
		MinFirst float64 `json:"minFirst"`
		MaxFirst float64 `json:"maxFirst"`
	}
	m := map[string]*agg{}
	for _, run := range runs {
		key := run.ProviderName + " · " + run.Model + " · " + run.Mode
		a := m[key]
		if a == nil {
			a = &agg{Key: key, MinFirst: 1e18}
			m[key] = a
		}
		a.Count++
		if run.OK {
			a.OkCount++
			a.AvgFirst += run.FirstByteMS
			a.AvgTotal += run.TotalMS
			a.AvgTPS += run.TPS
			if run.FirstByteMS < a.MinFirst {
				a.MinFirst = run.FirstByteMS
			}
			if run.FirstByteMS > a.MaxFirst {
				a.MaxFirst = run.FirstByteMS
			}
		}
	}
	out := []*agg{}
	for _, a := range m {
		if a.OkCount > 0 {
			a.AvgFirst /= float64(a.OkCount)
			a.AvgTotal /= float64(a.OkCount)
			a.AvgTPS /= float64(a.OkCount)
		}
		if a.MinFirst == 1e18 {
			a.MinFirst = 0
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	writeJSON(w, out)
}

// ---------- WebSocket: 实时测试 ----------

type wsClient struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (c *wsClient) sendEvent(ev StreamEvent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.conn.WriteJSON(ev)
}

func handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	client := &wsClient{conn: conn}

	for {
		var req TestRequest
		if err := conn.ReadJSON(&req); err != nil {
			return
		}
		go func(req TestRequest) {
			runID := NewID()
			p, perr := resolveProvider(req.Provider, req.ProviderID)
			if perr != nil {
				client.sendEvent(StreamEvent{Type: "error", ErrorText: "provider not found"})
				return
			}
			adapter, err := getAdapter(p)
			if err != nil {
				client.sendEvent(StreamEvent{Type: "error", ErrorText: err.Error()})
				return
			}
			mode := detectMode(req)
			client.sendEvent(StreamEvent{Type: "status", Text: "正在请求 " + p.Name + " (" + p.Protocol + ") …"})

			final := adapter.Run(&req, func(ev StreamEvent) {
				client.sendEvent(ev)
			})

			run := TestRun{
				ID: runID, ProviderID: p.ID, ProviderName: p.Name,
				Model: req.Model, Protocol: p.Protocol,
				Mode: mode, Stream: req.Stream, Reasoning: req.Reasoning,
				AgentPreset: req.AgentPreset,
				StatusCode:  final.StatusCode, ConnectMS: final.ConnectMS,
				FirstByteMS: final.FirstByteMS, TotalMS: final.TotalMS,
				PromptTokens: final.PromptTokens, CompletionTokens: final.CompletionTokens,
				TotalTokens: final.TotalTokens, TPS: final.TPS, Chunks: final.Chunks,
				ReasoningMS: final.ReasoningMS,
				RequestJSON: final.RequestJSON, ResponseText: final.ResponseText,
			}
			if final.Type == "error" {
				run.ErrorText = final.ErrorText
				run.ResponseText = ""
				if final.StatusCode == 0 {
					run.StatusCode = final.StatusCode
				}
			} else {
				run.OK = true
				if len(final.ToolCalls) > 0 {
					b, _ := json.Marshal(final.ToolCalls)
					run.ToolCallsJSON = string(b)
				}
			}
			// 在线模式：结果不落库，只回给前端
			if !req.Ephemeral {
				dbMu.Lock()
				db.Create(&run)
				dbMu.Unlock()
			}
			client.sendEvent(StreamEvent{Type: "metrics", RunID: runID,
				ConnectMS: run.ConnectMS, FirstByteMS: run.FirstByteMS,
				TotalMS: run.TotalMS, TPS: run.TPS,
				PromptTokens: run.PromptTokens, CompletionTokens: run.CompletionTokens,
				TotalTokens: run.TotalTokens, Chunks: run.Chunks,
				ReasoningMS: run.ReasoningMS, StatusCode: run.StatusCode,
				ErrorText: run.ErrorText, ResponseText: run.ResponseText,
			})
			client.sendEvent(final)
		}(req)
	}
}

func detectMode(req TestRequest) string {
	if len(req.Tools) > 0 {
		if req.Stream {
			return "tool_stream"
		}
		return "tool"
	}
	hasImg := false
	for _, m := range req.Messages {
		if len(m.Images) > 0 {
			hasImg = true
		}
	}
	if hasImg {
		return "vision"
	}
	if req.Stream {
		return "chat_stream"
	}
	return "chat"
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}

// ---------- 默认数据 ----------

// seedDefaults 按标题补种内置提示词：老库没有的标题才插入，
// 后续版本新增题目时升级即得，不覆盖用户改过的内容。
func seedDefaults() {
	defaults := []Prompt{
		{Title: "推理：逻辑题", Content: "一个房间里有3个开关，分别控制隔壁房间的3盏灯。你只能进隔壁房间一次。如何确定每个开关对应哪盏灯？请给出完整推理过程。"},
		{Title: "写作：简洁回复", Content: "用不超过150字解释 TCP 三次握手为什么不能是两次，并指出两次握手的失败场景。"},
		{Title: "代码审查", Content: "下面这段 Go 代码有一个并发 bug，请指出并给出修复:\n\nfunc counter() int {\n\tvar n int\n\tvar wg sync.WaitGroup\n\tfor i := 0; i < 100; i++ {\n\t\twg.Add(1)\n\t\tgo func() { n++; wg.Done() }()\n\t}\n\twg.Wait()\n\treturn n\n}"},
		{Title: "工具调用验证", Content: "请帮我查询北京现在的天气。"},
		{Title: "数学: 逐步计算", Content: "计算 (17! + 1) mod 19 的值，请展示完整推导。"},
		{Title: "推理：排名逻辑", Content: "5 人短跑 A–E，已知：A 在 B 之前，B 在 C 之前，C 在 D 之前，D 在 E 之前；另外 E 不在第 5 名。列出所有可能的名次排列并说明推理过程。"},
		{Title: "数学：级数收敛", Content: "判断级数 Σ(n≥1) (2n)! / (n!·n!·4^n) 的收敛性，用比值判别法给出完整推导，并说明比值极限等于多少。"},
		{Title: "代码审查：迭代陷阱", Content: "这段 Python 在什么输入下会漏删元素？解释原因并给出两种修复:\n\nnums = [1, 2, 2, 3, 4, 2, 5]\nfor x in nums:\n    if x == 2:\n        nums.remove(x)\nprint(nums)"},
		{Title: "调试：闭包与提升", Content: "下面 JS 打印什么？为什么？给出用 let 的最小修复，并解释每一轮 setTimeout 回调读到的 i:\n\nfor (var i = 0; i < 3; i++) {\n  setTimeout(() => console.log(i), 0);\n}"},
		{Title: "网络：星号跳", Content: "traceroute 到目标域名，从第 3 跳开始全是 * * *，但最后一跳和域名本身都有回包。给出至少三种可能的解释，并说明每种怎么进一步验证。"},
		{Title: "写作：CAP 压缩", Content: "用不超过 200 字讲清 CAP 定理，必须给出一个真实系统在 P 发生时二选一的例子（注册中心、数据库或缓存均可）。"},
	}
	var titles []string
	db.Model(&Prompt{}).Pluck("title", &titles)
	existing := map[string]bool{}
	for _, t := range titles {
		existing[t] = true
	}
	for _, p := range defaults {
		if existing[p.Title] {
			continue
		}
		p.ID = NewID()
		db.Create(&p)
	}
}

var startTime = time.Now()

// 静态页在编译期内置进二进制：发布包只需要一个 exe，不再依赖同级 static/ 目录。
//
//go:embed static
var staticFS embed.FS

func staticHandler() http.Handler {
	sub, err := fs.Sub(staticFS, "static")
	if err != nil {
		panic(err)
	}
	return http.FileServer(http.FS(sub))
}

func runServer(addr string) {
	InitDB()
	seedDefaults()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/providers", handleProviders)
	mux.HandleFunc("/api/prompts", handlePrompts)
	mux.HandleFunc("/api/models", handleModels)
	mux.HandleFunc("/api/history", handleHistory)
	mux.HandleFunc("/api/run", handleRunDetail)
	mux.HandleFunc("/api/stats", handleStats)
	mux.HandleFunc("/api/agents", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, agentPresets)
	})
	mux.HandleFunc("/api/request-mode", handleRequestMode)
	mux.HandleFunc("/api/fingerprint", handleFingerprint)
	mux.HandleFunc("/api/decision-providers", handleDecisionProviders)
	mux.HandleFunc("/api/decision-models", handleDecisionModels)
	mux.HandleFunc("/api/decision", handleDecision)
	mux.HandleFunc("/ws", handleWS)
	mux.Handle("/", staticHandler())
	fmt.Printf("model-test listening on http://%s  (data: %s)\n", addr, DataDir)
	if err := http.ListenAndServe(addr, mux); err != nil {
		must(err)
	}
}
