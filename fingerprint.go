package main

// 指纹检测：接 dubias（lmfpd Go SDK）。
// 让渠道背后的模型随机报一串 1–355 的整数，和参考库比对，
// 排名出「实际路由到的是哪个模型」——渠道宣称一个模型、路由到另一个的场景用它揭盖。

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
)

var (
	fpMu       sync.Mutex
	fpDetector *lmfpd.Detector
	fpLoadErr  string
)

// fingerprintDetector 懒加载参考库（首次约 7.5MB，缓存在 OS cache dir/lmfpd/data.bin，24h TTL）。
func fingerprintDetector(ctx context.Context) (*lmfpd.Detector, error) {
	fpMu.Lock()
	defer fpMu.Unlock()
	if fpDetector != nil {
		return fpDetector, nil
	}
	if fpLoadErr != "" {
		return nil, &fpLoadError{msg: fpLoadErr}
	}
	loadCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	d, err := lmfpd.Load(loadCtx, lmfpd.LoadOptions{})
	if err != nil {
		fpLoadErr = err.Error()
		return nil, err
	}
	fpDetector = d
	return d, nil
}

type fpLoadError struct{ msg string }

func (e *fpLoadError) Error() string { return e.msg }

type fingerprintRequest struct {
	ProviderID  string    `json:"providerId"`
	Provider    *Provider `json:"provider,omitempty"` // 在线模式：内联接入点
	Model       string    `json:"model"`
	Protocol    string    `json:"protocol"`
	AgentPreset string    `json:"agentPreset"`
	Count       int       `json:"count"`
	TimeoutSec  int       `json:"timeoutSec"`
}

type fpSampleResult struct {
	State         string  `json:"state"`
	Text          string  `json:"text"`
	Count         int     `json:"count"`
	ExpectedCount int     `json:"expected_count"`
	FirstByteMs   *int64  `json:"first_byte_ms"`
	ResponseModel *string `json:"response_model"`
	Error         *string `json:"error"`
}

func fpPtr[T any](v T) *T { return &v }

// extractText 从四种协议的非流式 JSON 响应里取出回复文本和回包 model。
func extractText(protocol string, raw []byte) (text string, respModel string) {
	var generic struct {
		Model string `json:"model"`
	}
	_ = json.Unmarshal(raw, &generic)
	respModel = generic.Model
	var v map[string]interface{}
	if err := json.Unmarshal(raw, &v); err != nil {
		return "", respModel
	}
	switch protocol {
	case "openai_responses":
		if outs, ok := v["output"].([]interface{}); ok {
			for _, o := range outs {
				om, _ := o.(map[string]interface{})
				if cs, ok := om["content"].([]interface{}); ok {
					for _, c := range cs {
						cm, _ := c.(map[string]interface{})
						if s, _ := cm["text"].(string); s != "" {
							text += s
						}
					}
				}
			}
		}
	case "anthropic":
		if cs, ok := v["content"].([]interface{}); ok {
			for _, c := range cs {
				cm, _ := c.(map[string]interface{})
				if s, _ := cm["text"].(string); s != "" {
					text += s
				}
			}
		}
	case "gemini":
		if cands, ok := v["candidates"].([]interface{}); ok {
			for _, cd := range cands {
				cdm, _ := cd.(map[string]interface{})
				cm, _ := cdm["content"].(map[string]interface{})
				if ps, ok := cm["parts"].([]interface{}); ok {
					for _, p := range ps {
						pm, _ := p.(map[string]interface{})
						if s, _ := pm["text"].(string); s != "" {
							text += s
						}
					}
				}
			}
		}
	default: // openai chat completions
		if chs, ok := v["choices"].([]interface{}); ok && len(chs) > 0 {
			chm, _ := chs[0].(map[string]interface{})
			msg, _ := chm["message"].(map[string]interface{})
			text, _ = msg["content"].(string)
		}
	}
	return text, respModel
}

// sseLine 从一条 SSE data: 负载里取出增量文本和回包 model。
func sseLine(protocol, payload string) (text string, respModel string) {
	if payload == "" || payload == "[DONE]" {
		return "", ""
	}
	var ev map[string]interface{}
	if err := json.Unmarshal([]byte(payload), &ev); err != nil {
		return "", ""
	}
	if m, ok := ev["model"].(string); ok && m != "" {
		respModel = m
	}
	switch protocol {
	case "openai_responses":
		if t, _ := ev["type"].(string); t == "response.output_text.delta" {
			if d, ok := ev["delta"].(string); ok {
				return d, respModel
			}
		}
	case "anthropic":
		if t, _ := ev["type"].(string); t == "content_block_delta" {
			if d, ok := ev["delta"].(map[string]interface{}); ok {
				if s, ok := d["text"].(string); ok {
					return s, respModel
				}
			}
		}
	case "gemini":
		if cands, ok := ev["candidates"].([]interface{}); ok {
			for _, cd := range cands {
				cdm, _ := cd.(map[string]interface{})
				cm, _ := cdm["content"].(map[string]interface{})
				if ps, ok := cm["parts"].([]interface{}); ok {
					for _, p := range ps {
						pm, _ := p.(map[string]interface{})
						if s, ok := pm["text"].(string); ok {
							text += s
						}
					}
				}
			}
			return text, respModel
		}
	default: // openai chat completions
		if chs, ok := ev["choices"].([]interface{}); ok && len(chs) > 0 {
			chm, _ := chs[0].(map[string]interface{})
			d, _ := chm["delta"].(map[string]interface{})
			if d != nil {
				if s, ok := d["content"].(string); ok {
					return s, respModel
				}
			}
		}
	}
	return "", respModel
}

func handleFingerprint(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req fingerprintRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
		return
	}
	req.Model = strings.TrimSpace(req.Model)
	if req.Model == "" {
		http.Error(w, "model 不能为空", http.StatusBadRequest)
		return
	}
	var p Provider
	if req.Provider != nil && req.Provider.BaseURL != "" {
		p = *req.Provider
		if p.ID == "" {
			p.ID = NewID()
		}
	} else if err := db.First(&p, "id = ?", req.ProviderID).Error; err != nil {
		http.Error(w, "接入点不存在", http.StatusBadRequest)
		return
	}
	if p.APIKey == "" {
		http.Error(w, "接入点没有 Key", http.StatusBadRequest)
		return
	}
	if !validProtocols[req.Protocol] {
		req.Protocol = p.Protocol
	}
	if findPreset(req.AgentPreset) == nil {
		req.AgentPreset = "none"
	}
	count := req.Count
	if count <= 0 || count > 3 {
		count = 3
	}
	timeout := req.TimeoutSec
	if timeout <= 0 {
		timeout = 120
	}
	if timeout > 600 {
		timeout = 600
	}

	d, err := fingerprintDetector(r.Context())
	if err != nil {
		writeJSON(w, map[string]interface{}{"ok": false, "error": "参考库加载失败: " + err.Error()})
		return
	}

	// 挑战由 dubias 生成，请求由我们发（流式 SSE），
	// 这样能把客户端伪装（Header + body 注入）原样叠上去。
	challenges := []lmfpd.Challenge{}
	for i := 0; i < count; i++ {
		cs, cerr := lmfpd.GenerateChallenges(1)
		if cerr != nil || len(cs) == 0 {
			writeJSON(w, map[string]interface{}{"ok": false, "error": "生成挑战失败: " + cerr.Error()})
			return
		}
		challenges = append(challenges, cs...)
	}

	// NDJSON 流：start → 每条样本的过程事件 → done（终稿）
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, _ := w.(http.Flusher)
	var writeMu sync.Mutex
	emit := func(v interface{}) {
		b, merr := json.Marshal(v)
		if merr != nil {
			return
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		w.Write(append(b, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}
	emit(map[string]interface{}{
		"type": "start", "total": len(challenges), "builtAt": d.BuiltAt(),
		"protocol": req.Protocol, "agentPreset": req.AgentPreset, "model": req.Model,
		"challenges": challenges,
	})

	proto := req.Protocol
	baseURL := strings.TrimRight(p.BaseURL, "/")
	samples := make([]fpSampleResult, len(challenges))
	for i := range challenges {
		samples[i] = fpSampleResult{State: "queued", ExpectedCount: challenges[i].ExpectedCount}
	}
	var smu sync.Mutex

	sendOne := func(idx int, ch lmfpd.Challenge) {
		res := fpSampleResult{State: "failed", ExpectedCount: ch.ExpectedCount}
		settle := func() {
			smu.Lock()
			samples[idx] = res
			smu.Unlock()
			emit(map[string]interface{}{"type": "sample", "index": idx, "sample": res})
		}
		start := time.Now()
		// 流式：有些网关只放行 stream=true（batch_processing_not_allowed）
		lmCfg := lmfpd.DetectConfig{BaseURL: baseURL, APIKey: p.APIKey, Model: req.Model, Timeout: time.Duration(timeout) * time.Second}
		switch proto {
		case "openai":
			lmCfg.API = lmfpd.APIChatCompletions
		case "openai_responses":
			lmCfg.API = lmfpd.APIResponses
		case "anthropic":
			lmCfg.API = lmfpd.APIMessages
		case "gemini":
			lmCfg.API = lmfpd.APIGemini
		}
		lreq, berr := lmfpd.BuildRequest(lmCfg, ch.Prompt)
		if berr != nil {
			res.Error = fpPtr(berr.Error())
			settle()
			return
		}
		// 叠客户端伪装：Header + body 注入（claude_code system 标记 / codex X-Codex-* / …）
		applyAgentPreset(proto, lreq.Headers, lreq.Body, req.AgentPreset)
		bodyB, _ := json.Marshal(lreq.Body)

		emit(map[string]interface{}{"type": "sample", "index": idx, "sample": fpSampleResult{State: "waiting", ExpectedCount: ch.ExpectedCount}})

		httpReq, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, lreq.URL, strings.NewReader(string(bodyB)))
		for k, v := range lreq.Headers {
			httpReq.Header.Set(k, v)
		}
		client := &http.Client{Timeout: time.Duration(timeout) * time.Second}
		resp, perr := client.Do(httpReq)
		if perr != nil {
			res.Error = fpPtr(perr.Error())
			settle()
			return
		}
		defer resp.Body.Close()

		isSSE := strings.Contains(lreq.Headers["Accept"], "text/event-stream")
		if !isSSE {
			raw, _ := io.ReadAll(resp.Body)
			if resp.StatusCode >= 300 {
				res.Error = fpPtr(fmt.Sprintf("HTTP %d: %s", resp.StatusCode, truncate(string(raw), 500)))
				settle()
				return
			}
			text, respModel := extractText(proto, raw)
			ms := time.Since(start).Milliseconds()
			res.FirstByteMs = &ms
			res.State = "complete"
			res.Text = text
			res.Count = len(lmfpd.ParseNumbers(text))
			if respModel != "" {
				res.ResponseModel = fpPtr(respModel)
			}
			settle()
			return
		}

		if resp.StatusCode >= 300 {
			raw, _ := io.ReadAll(resp.Body)
			res.Error = fpPtr(fmt.Sprintf("HTTP %d: %s", resp.StatusCode, truncate(string(raw), 500)))
			settle()
			return
		}

		// 流式：逐行解析，实时上报「已收 x/y 个数字」
		var sb strings.Builder
		var respModel string
		var firstByteMs *int64
		lines, chunks := 0, 0
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 64*1024), 8*1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			if firstByteMs == nil {
				ms := time.Since(start).Milliseconds()
				firstByteMs = &ms
				emit(map[string]interface{}{"type": "sample", "index": idx, "sample": fpSampleResult{State: "streaming", ExpectedCount: ch.ExpectedCount, FirstByteMs: firstByteMs}})
			}
			chunks++
			delta, m := sseLine(proto, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			if m != "" {
				respModel = m
			}
			if delta != "" {
				sb.WriteString(delta)
			}
			lines++
			if lines%20 == 0 {
				n := len(lmfpd.ParseNumbers(sb.String()))
				emit(map[string]interface{}{"type": "sample", "index": idx, "sample": fpSampleResult{State: "streaming", ExpectedCount: ch.ExpectedCount, Count: n, FirstByteMs: firstByteMs}})
			}
		}
		text := sb.String()
		ms := time.Since(start).Milliseconds()
		res.FirstByteMs = firstByteMs
		if firstByteMs == nil {
			res.FirstByteMs = &ms
		}
		if chunks == 0 {
			res.Error = fpPtr("流里没有 data: 事件")
			settle()
			return
		}
		res.State = "complete"
		res.Text = text
		res.Count = len(lmfpd.ParseNumbers(text))
		if respModel != "" {
			res.ResponseModel = fpPtr(respModel)
		}
		settle()
	}

	for i := range challenges {
		emit(map[string]interface{}{"type": "sample", "index": i, "sample": fpSampleResult{State: "queued", ExpectedCount: challenges[i].ExpectedCount}})
	}
	var wg sync.WaitGroup
	for i, ch := range challenges {
		wg.Add(1)
		go func(i int, ch lmfpd.Challenge) {
			defer wg.Done()
			sendOne(i, ch)
		}(i, ch)
	}
	wg.Wait()

	// 用 dubias 参考库打分
	outputs := make([]lmfpd.Output, len(samples))
	accepted := 0
	for i, s := range samples {
		outputs[i] = lmfpd.Output{Text: s.Text, ExpectedCount: s.ExpectedCount}
		if s.State == "complete" {
			accepted++
		}
	}
	var analysis *lmfpd.Analysis
	var resErr *string
	if accepted == 0 {
		msg := "No valid samples. This round cannot be scored."
		resErr = fpPtr(msg)
	} else {
		a, aerr := d.Analyze(outputs, false)
		if aerr != nil {
			resErr = fpPtr(aerr.Error())
		} else {
			analysis = a
			if len(a.Results) == 0 {
				resErr = fpPtr(a.Evidence.Reason)
			}
		}
	}

	emit(map[string]interface{}{
		"type": "done", "builtAt": d.BuiltAt(),
		"challenges": challenges,
		"samples":    samples,
		"analysis":   analysis,
		"error":      resErr,
	})
}
