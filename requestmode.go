package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ---------- 请求模式：批量连通性探测 ----------
// 组合顺序：渠道 -> 模型 -> 协议 -> 客户端伪装；默认顺序执行，可选并发。

type ProbeProviderItem struct {
	ProviderID string   `json:"providerId"`
	Models     []string `json:"models"`
	// 在线模式：接入点内联携带，后端不查库
	Provider *Provider `json:"provider,omitempty"`
}

type ProbeRequest struct {
	Items         []ProbeProviderItem `json:"items"`
	Agents        []string            `json:"agents"`        // 客户端预设；空 = ["none"]。客户端自带原生协议
	NoneProtocols []string            `json:"noneProtocols"` // 不伪装基线的协议：auto 或协议名；空 = ["auto"]
	Prompt        string              `json:"prompt"`
	Prompts       []string            `json:"prompts"` // 随机提问池：非空时每条请求从池中随机取一条
	System        string              `json:"system,omitempty"`
	Stream        bool                `json:"stream"`
	Reasoning     string              `json:"reasoning,omitempty"`
	MaxTokens     int                 `json:"maxTokens,omitempty"`
	Temperature   *float64            `json:"temperature,omitempty"`
	Parallel      bool                `json:"parallel"`
	Concurrency   int                 `json:"concurrency,omitempty"`
	TimeoutSec    int                 `json:"timeoutSec,omitempty"`
	Ephemeral     bool                `json:"ephemeral,omitempty"` // 在线模式：结果不落库
}

type probeCombo struct {
	Index        int    `json:"index"`
	ProviderID   string `json:"providerId"`
	ProviderName string `json:"providerName"`
	Model        string `json:"model"`
	Protocol     string `json:"protocol"`
	AgentPreset  string `json:"agentPreset"`
}

type probeTask struct {
	combo    probeCombo
	provider Provider
	prompt   string // 本条请求实际使用的提示词（随机池取出的或固定的）
}

// pickProbePrompt 从随机池取一条；池空回退固定提示词。
func pickProbePrompt(req *ProbeRequest) string {
	pool := dedupeStrings(req.Prompts)
	if len(pool) == 0 {
		return req.Prompt
	}
	return pool[rand.Intn(len(pool))]
}

type probeRunSummary struct {
	ID               string  `json:"id"`
	OK               bool    `json:"ok"`
	StatusCode       int     `json:"statusCode"`
	ErrorText        string  `json:"errorText"`
	ConnectMS        float64 `json:"connectMs"`
	FirstByteMS      float64 `json:"firstByteMs"`
	TotalMS          float64 `json:"totalMs"`
	TPS              float64 `json:"tps"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	Chunks           int     `json:"chunks"`
	ReasoningMS      float64 `json:"reasoningMs"`
}

var validProtocols = map[string]bool{
	"openai": true, "openai_responses": true, "anthropic": true, "gemini": true,
}

func dedupeStrings(in []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func handleRequestMode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req ProbeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
		return
	}
	req.Prompt = strings.TrimSpace(req.Prompt)
	req.Prompts = dedupeStrings(req.Prompts)
	if req.Prompt == "" && len(req.Prompts) == 0 {
		http.Error(w, "提示词不能为空", http.StatusBadRequest)
		return
	}
	if len(req.Prompts) > 0 {
		req.Prompt = req.Prompts[0]
	}
	if len(req.Items) == 0 {
		http.Error(w, "请至少选择一个渠道", http.StatusBadRequest)
		return
	}
	if req.MaxTokens <= 0 {
		req.MaxTokens = 512
	}
	if req.MaxTokens > 16384 {
		req.MaxTokens = 16384
	}
	if req.TimeoutSec <= 0 {
		req.TimeoutSec = 60
	}
	if req.TimeoutSec > 600 {
		req.TimeoutSec = 600
	}
	if req.Concurrency <= 0 {
		req.Concurrency = 4
	}
	if req.Concurrency > 32 {
		req.Concurrency = 32
	}
	if !req.Parallel {
		req.Concurrency = 1
	}

	// 组合生成：客户端是主轴。每个客户端预设自带原生协议；
	// 只有「不伪装」基线需要单独选协议（默认跟随渠道）。
	noneProtos := dedupeStrings(req.NoneProtocols)
	if len(noneProtos) == 0 {
		noneProtos = []string{"auto"}
	}
	for _, pr := range noneProtos {
		if pr != "auto" && !validProtocols[pr] {
			http.Error(w, "未知协议: "+pr, http.StatusBadRequest)
			return
		}
	}
	agents := dedupeStrings(req.Agents)
	if len(agents) == 0 {
		agents = []string{"none"}
	}
	noneSelected := false
	for _, ag := range agents {
		if findPreset(ag) == nil {
			http.Error(w, "未知客户端预设: "+ag, http.StatusBadRequest)
			return
		}
		if ag == "none" {
			noneSelected = true
		}
	}

	tasks := []probeTask{}
	for _, it := range req.Items {
		p, perr := resolveProvider(it.Provider, it.ProviderID)
		if perr != nil {
			http.Error(w, "接入点不存在: "+it.ProviderID, http.StatusBadRequest)
			return
		}
		models := dedupeStrings(it.Models)
		if len(models) == 0 {
			continue
		}
		for _, m := range models {
			// 不伪装基线：按勾选的协议各测一条
			if noneSelected {
				for _, pr := range noneProtos {
					tasks = append(tasks, probeTask{
						combo: probeCombo{
							Index: len(tasks), ProviderID: p.ID, ProviderName: p.Name,
							Model: m, Protocol: resolveProtocol(pr, p.Protocol), AgentPreset: "none",
						},
						provider: p,
						prompt:   pickProbePrompt(&req),
					})
				}
			}
			// 伪装客户端：协议取预设声明的原生协议，一个客户端一条
			for _, ag := range agents {
				if ag == "none" {
					continue
				}
				tasks = append(tasks, probeTask{
					combo: probeCombo{
						Index: len(tasks), ProviderID: p.ID, ProviderName: p.Name,
						Model: m, Protocol: presetProtocol(ag), AgentPreset: ag,
					},
					provider: p,
					prompt:   pickProbePrompt(&req),
				})
			}
		}
	}
	if len(tasks) == 0 {
		http.Error(w, "没有可执行的组合：请为选中的渠道填写模型名", http.StatusBadRequest)
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, _ := w.(http.Flusher)
	var writeMu sync.Mutex
	emit := func(v interface{}) {
		b, err := json.Marshal(v)
		if err != nil {
			return
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		w.Write(append(b, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}

	comboList := make([]probeCombo, len(tasks))
	for i := range tasks {
		comboList[i] = tasks[i].combo
	}
	emit(map[string]interface{}{"type": "start", "total": len(tasks), "combos": comboList})

	parent := r.Context()
	var statsMu sync.Mutex
	doneN, okN, failN := 0, 0, 0

	runOne := func(t probeTask) {
		if parent.Err() != nil {
			return
		}
		emit(map[string]interface{}{"type": "begin", "index": t.combo.Index})
		ctx, cancel := context.WithTimeout(parent, time.Duration(req.TimeoutSec)*time.Second)
		run, aborted := executeProbe(ctx, parent, t, &req)
		cancel()
		if aborted || parent.Err() != nil {
			return
		}
		statsMu.Lock()
		doneN++
		if run.OK {
			okN++
		} else {
			failN++
		}
		d, o, f := doneN, okN, failN
		statsMu.Unlock()
		ev := map[string]interface{}{
			"type": "result", "index": t.combo.Index, "run": runSummary(run),
			"done": d, "ok": o, "fail": f,
		}
		// 在线模式：前端要自己保存完整记录用于详情弹窗
		if req.Ephemeral {
			ev["full"] = run
		}
		emit(ev)
	}

	if req.Parallel && req.Concurrency > 1 {
		sem := make(chan struct{}, req.Concurrency)
		var wg sync.WaitGroup
		for _, t := range tasks {
			if parent.Err() != nil {
				break
			}
			wg.Add(1)
			sem <- struct{}{}
			go func(t probeTask) {
				defer wg.Done()
				defer func() { <-sem }()
				runOne(t)
			}(t)
		}
		wg.Wait()
	} else {
		for _, t := range tasks {
			if parent.Err() != nil {
				break
			}
			runOne(t)
		}
	}

	statsMu.Lock()
	d, o, f := doneN, okN, failN
	statsMu.Unlock()
	emit(map[string]interface{}{"type": "done", "total": len(tasks), "done": d, "ok": o, "fail": f})
}

// executeProbe 执行单个组合并落库；返回 aborted=true 表示客户端已断开，未落库。
func executeProbe(ctx, parent context.Context, t probeTask, r *ProbeRequest) (TestRun, bool) {
	p := t.provider
	p.Protocol = t.combo.Protocol
	treq := &TestRequest{
		ProviderID:  p.ID,
		Model:       t.combo.Model,
		Stream:      r.Stream,
		Messages:    []ChatMessage{{Role: "user", Content: t.prompt}},
		System:      r.System,
		MaxTokens:   r.MaxTokens,
		Temperature: r.Temperature,
		AgentPreset: t.combo.AgentPreset,
		Reasoning:   r.Reasoning,
		Ctx:         ctx,
	}
	mode := "probe"
	if r.Stream {
		mode = "probe_stream"
	}
	var final StreamEvent
	adapter, err := getAdapter(p)
	if err != nil {
		final = StreamEvent{Type: "error", ErrorText: err.Error()}
	} else {
		final = adapter.Run(treq, func(StreamEvent) {})
	}

	// 超时 / 取消统一标记为失败
	if ctx.Err() == context.DeadlineExceeded {
		msg := fmt.Sprintf("请求超时（%ds）", r.TimeoutSec)
		if final.Type == "error" && final.ErrorText != "" {
			msg += "：" + final.ErrorText
		}
		final.Type = "error"
		final.ErrorText = msg
	} else if ctx.Err() == context.Canceled {
		final.Type = "error"
		final.ErrorText = "已取消"
	}

	run := TestRun{
		ID: NewID(), ProviderID: p.ID, ProviderName: p.Name,
		Model: t.combo.Model, Protocol: t.combo.Protocol,
		Mode: mode, Stream: r.Stream, Reasoning: r.Reasoning,
		AgentPreset: t.combo.AgentPreset,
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
	} else {
		run.OK = true
		if len(final.ToolCalls) > 0 {
			b, _ := json.Marshal(final.ToolCalls)
			run.ToolCallsJSON = string(b)
		}
	}

	if parent.Err() != nil {
		return run, true
	}
	// 在线模式：结果不落库，只回给前端
	if !r.Ephemeral {
		dbMu.Lock()
		db.Create(&run)
		dbMu.Unlock()
	}
	return run, false
}

func runSummary(run TestRun) probeRunSummary {
	return probeRunSummary{
		ID: run.ID, OK: run.OK, StatusCode: run.StatusCode, ErrorText: run.ErrorText,
		ConnectMS: run.ConnectMS, FirstByteMS: run.FirstByteMS, TotalMS: run.TotalMS,
		TPS: run.TPS, PromptTokens: run.PromptTokens, CompletionTokens: run.CompletionTokens,
		TotalTokens: run.TotalTokens, Chunks: run.Chunks, ReasoningMS: run.ReasoningMS,
	}
}
