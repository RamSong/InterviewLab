package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ---------- 公共 HTTP 帮助函数 ----------

type httpMeta struct {
	statusCode  int
	connectMS   float64
	firstByteMS float64
	respBody    []byte
}

var httpClient = &http.Client{
	Timeout: 0, // 流式不设总超时
	Transport: &http.Transport{
		TLSClientConfig:   &tls.Config{InsecureSkipVerify: false},
		ForceAttemptHTTP2: true,
	},
}

// measureDo: 记录 TCP/TLS 连接耗时（Dial 阶段）与首字节耗时
func measureDo(req *http.Request) (*http.Response, *httpMeta, error) {
	meta := &httpMeta{}
	// 用 Transport 的 DialContext 打点太重，这里以"发出请求到收到首字节"作为首字节延迟，
	// 连接延迟单独在 dialer 层测量一次（缓存到全局 map 按 host）。
	t0 := time.Now()
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, meta, err
	}
	meta.firstByteMS = float64(time.Since(t0).Milliseconds())
	meta.statusCode = resp.StatusCode
	meta.connectMS = dialLatency(req.URL.Host)
	return resp, meta, nil
}

func dialLatency(hostport string) float64 {
	dialMu.Lock()
	defer dialMu.Unlock()
	if v, ok := dialCache[hostport]; ok && time.Since(v.at) < 60*time.Second {
		return v.ms
	}
	host, port := splitHostPort(hostport)
	t0 := time.Now()
	conn, err := tlsDialer.Dial("tcp", host+":"+port)
	ms := float64(time.Since(t0).Milliseconds())
	if err == nil {
		conn.Close()
		dialCache[hostport] = struct {
			at time.Time
			ms float64
		}{time.Now(), ms}
		return ms
	}
	return -1
}

// ---------- OpenAI 兼容 /chat/completions ----------

type openaiAdapter struct{ p Provider }

func openAIContentParts(m ChatMessage) interface{} {
	if len(m.Images) == 0 {
		return m.Content
	}
	parts := []map[string]interface{}{}
	if m.Content != "" {
		parts = append(parts, map[string]interface{}{"type": "text", "text": m.Content})
	}
	for _, im := range m.Images {
		dataURL := "data:" + im.Mime + ";base64," + im.Base64
		parts = append(parts, map[string]interface{}{
			"type":      "image_url",
			"image_url": map[string]string{"url": dataURL},
		})
	}
	return parts
}

func (a openaiAdapter) buildRequest(req *TestRequest) (string, map[string]string, map[string]interface{}) {
	url := strings.TrimRight(a.p.BaseURL, "/") + "/chat/completions"
	hdrs := map[string]string{"Authorization": "Bearer " + a.p.APIKey}
	body := map[string]interface{}{
		"model":    req.Model,
		"messages": []map[string]interface{}{},
	}
	msgs := []map[string]interface{}{}
	if req.System != "" {
		msgs = append(msgs, map[string]interface{}{"role": "system", "content": req.System})
	}
	for _, m := range req.Messages {
		msg := map[string]interface{}{"role": m.Role}
		switch {
		case m.Role == "tool":
			msg["role"] = "tool"
			msg["tool_call_id"] = m.ToolCallID
			msg["content"] = m.Content
		case len(m.ToolCalls) > 0:
			tcs := []map[string]interface{}{}
			for _, tc := range m.ToolCalls {
				tcs = append(tcs, map[string]interface{}{
					"id": tc.ID, "type": "function",
					"function": map[string]string{"name": tc.Name, "arguments": tc.Args},
				})
			}
			msg["tool_calls"] = tcs
			if m.Content != "" {
				msg["content"] = m.Content
			}
		default:
			msg["content"] = openAIContentParts(m)
		}
		msgs = append(msgs, msg)
	}
	body["messages"] = msgs
	if len(req.Tools) > 0 {
		tls_ := []map[string]interface{}{}
		for _, t := range req.Tools {
			tls_ = append(tls_, map[string]interface{}{
				"type": "function",
				"function": map[string]interface{}{
					"name": t.Name, "description": t.Description, "parameters": t.Parameters,
				},
			})
		}
		body["tools"] = tls_
		if req.ToolChoice != nil {
			body["tool_choice"] = req.ToolChoice
		}
	}
	if req.MaxTokens > 0 {
		body["max_tokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if req.Stream {
		body["stream"] = true
		body["stream_options"] = map[string]interface{}{"include_usage": true}
	}
	if req.Reasoning != "" {
		// OpenAI 兼容: effort 档位；不支持该参数的网关会报错或忽略（正好是测试点）
		switch req.Reasoning {
		case "low", "medium", "high":
			body["reasoning_effort"] = req.Reasoning
		}
	}
	applyAgentPreset("openai", hdrs, body, req.AgentPreset)
	return url, hdrs, body
}

func (a openaiAdapter) Run(req *TestRequest, emit func(StreamEvent)) StreamEvent {
	url, hdrs, body := a.buildRequest(req)
	reqJSONb, _ := json.Marshal(body)
	final := StreamEvent{Type: "done", RequestJSON: string(reqJSONb)}

	resp, meta, err := postJSON(req.Ctx, url, hdrs, body, req.ExtraHeaders)
	if err != nil {
		return StreamEvent{Type: "error", ErrorText: err.Error(), RequestJSON: string(reqJSONb)}
	}
	defer resp.Body.Close()
	final.StatusCode = meta.statusCode
	final.ConnectMS = meta.connectMS
	final.FirstByteMS = meta.firstByteMS
	if meta.statusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return StreamEvent{Type: "error", StatusCode: meta.statusCode,
			ErrorText:   fmt.Sprintf("HTTP %d: %s", meta.statusCode, truncate(string(b), 800)),
			RequestJSON: string(reqJSONb), ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS}
	}

	if !req.Stream {
		var out struct {
			Choices []struct {
				Message struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					ToolCalls        []struct {
						ID       string `json:"id"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"message"`
			} `json:"choices"`
			Usage struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		rb, _ := io.ReadAll(resp.Body)
		if err := json.Unmarshal(rb, &out); err != nil {
			return StreamEvent{Type: "error", ErrorText: "bad json: " + err.Error(), RequestJSON: string(reqJSONb), StatusCode: meta.statusCode}
		}
		text := ""
		if len(out.Choices) > 0 {
			text = out.Choices[0].Message.Content
			if rc := out.Choices[0].Message.ReasoningContent; rc != "" {
				emit(StreamEvent{Type: "reasoning", Text: rc})
			}
		}
		final.PromptTokens = out.Usage.PromptTokens
		final.CompletionTokens = out.Usage.CompletionTokens
		final.TotalTokens = out.Usage.TotalTokens
		final.ResponseText = text
		if len(out.Choices) > 0 && len(out.Choices[0].Message.ToolCalls) > 0 {
			tcs := []ToolCall{}
			for _, tc := range out.Choices[0].Message.ToolCalls {
				tcs = append(tcs, ToolCall{ID: tc.ID, Name: tc.Function.Name, Args: tc.Function.Arguments})
			}
			final.ToolCalls = tcs
		}
		return final
	}

	// 流式
	return consumeOpenAIStream(resp.Body, req, string(reqJSONb), meta, emit)
}

func consumeOpenAIStream(r io.Reader, req *TestRequest, reqJSON string, meta *httpMeta, emit func(StreamEvent)) StreamEvent {
	final := StreamEvent{Type: "done"}
	start := time.Now()
	firstDelta := time.Time{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	var full strings.Builder
	var toolAcc = map[int]*ToolCall{}
	usage := struct{ P, C, T int }{}
	chunks := 0
	firstReason := time.Time{}
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "[DONE]" {
			break
		}
		chunks++
		var ev struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					ToolCalls        []struct {
						Index    int    `json:"index"`
						ID       string `json:"id"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
				FinishReason *string `json:"finish_reason"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			continue
		}
		if ev.Usage != nil {
			usage.P = ev.Usage.PromptTokens
			usage.C = ev.Usage.CompletionTokens
			usage.T = ev.Usage.TotalTokens
		}
		for _, ch := range ev.Choices {
			if rc := ch.Delta.ReasoningContent; rc != "" {
				if firstReason.IsZero() {
					firstReason = time.Now()
					final.ReasoningMS = float64(firstReason.Sub(start).Milliseconds())
				}
				emit(StreamEvent{Type: "reasoning", Text: rc})
			}
			if t := ch.Delta.Content; t != "" {
				if firstDelta.IsZero() {
					firstDelta = time.Now()
				}
				full.WriteString(t)
				emit(StreamEvent{Type: "delta", Text: t})
			}
			for _, tc := range ch.Delta.ToolCalls {
				acc := toolAcc[tc.Index]
				if acc == nil {
					acc = &ToolCall{}
					toolAcc[tc.Index] = acc
				}
				if tc.ID != "" {
					acc.ID = tc.ID
				}
				if tc.Function.Name != "" {
					acc.Name = tc.Function.Name
				}
				acc.Args += tc.Function.Arguments
			}
		}
	}
	final.Chunks = chunks
	final.TotalMS = float64(time.Since(start).Milliseconds())
	if !firstDelta.IsZero() {
		// 首字延迟 = 从发起到第一个内容块
		final.FirstByteMS = float64(firstDelta.Sub(start).Milliseconds())
	} else {
		final.FirstByteMS = meta.firstByteMS
	}
	final.ConnectMS = meta.connectMS
	final.StatusCode = meta.statusCode
	if usage.T > 0 {
		final.PromptTokens, final.CompletionTokens, final.TotalTokens = usage.P, usage.C, usage.T
	}
	if final.CompletionTokens > 0 && final.TotalMS > 0 {
		final.TPS = float64(final.CompletionTokens) / (final.TotalMS / 1000)
	}
	if len(toolAcc) > 0 {
		tcs := []ToolCall{}
		for i := 0; i < len(toolAcc); i++ {
			if tc, ok := toolAcc[i]; ok {
				tcs = append(tcs, *tc)
			}
		}
		final.ToolCalls = tcs
	}
	final.ResponseText = full.String()
	final.RequestJSON = reqJSON
	return final
}

// ---------- OpenAI Responses (/v1/responses) ----------

type responsesAdapter struct{ openaiAdapter }

func (a responsesAdapter) Run(req *TestRequest, emit func(StreamEvent)) StreamEvent {
	url := strings.TrimRight(a.p.BaseURL, "/") + "/responses"
	hdrs := map[string]string{"Authorization": "Bearer " + a.p.APIKey}
	input := []map[string]interface{}{}
	if req.System != "" {
		input = append(input, map[string]interface{}{"role": "system", "content": req.System})
	}
	for _, m := range req.Messages {
		if len(m.Images) > 0 {
			parts := []map[string]interface{}{{"type": "input_text", "text": m.Content}}
			for _, im := range m.Images {
				parts = append(parts, map[string]interface{}{
					"type":      "input_image",
					"image_url": "data:" + im.Mime + ";base64," + im.Base64,
				})
			}
			input = append(input, map[string]interface{}{"role": m.Role, "content": parts})
		} else {
			input = append(input, map[string]interface{}{"role": m.Role, "content": m.Content})
		}
	}
	body := map[string]interface{}{
		"model": req.Model,
		"input": input,
	}
	if req.Stream {
		body["stream"] = true
	}
	if req.MaxTokens > 0 {
		body["max_output_tokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if len(req.Tools) > 0 {
		tools := []map[string]interface{}{}
		for _, t := range req.Tools {
			tools = append(tools, map[string]interface{}{
				"type": "function", "name": t.Name, "description": t.Description,
				"parameters": t.Parameters,
			})
		}
		body["tools"] = tools
	}
	if req.Reasoning != "" {
		effort := req.Reasoning
		if effort != "low" && effort != "medium" && effort != "high" {
			effort = "medium"
		}
		body["reasoning"] = map[string]interface{}{"effort": effort, "summary": "auto"}
	}
	applyAgentPreset("openai_responses", hdrs, body, req.AgentPreset)
	reqJSONb, _ := json.Marshal(body)

	resp, meta, err := postJSON(req.Ctx, url, hdrs, body, req.ExtraHeaders)
	if err != nil {
		return StreamEvent{Type: "error", ErrorText: err.Error(), RequestJSON: string(reqJSONb)}
	}
	defer resp.Body.Close()
	if meta.statusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return StreamEvent{Type: "error", StatusCode: meta.statusCode,
			ErrorText:   fmt.Sprintf("HTTP %d: %s", meta.statusCode, truncate(string(b), 800)),
			RequestJSON: string(reqJSONb), ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS}
	}
	if !req.Stream {
		var out struct {
			Output []struct {
				Type    string `json:"type"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"output"`
			Usage struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
				TotalTokens  int `json:"total_tokens"`
			} `json:"usage"`
		}
		rb, _ := io.ReadAll(resp.Body)
		text := ""
		for _, o := range out.Output {
			for _, c := range o.Content {
				if c.Type == "output_text" {
					text += c.Text
				}
			}
		}
		json.Unmarshal(rb, &out)
		f := StreamEvent{Type: "done", StatusCode: meta.statusCode,
			ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS,
			ResponseText: text,
			PromptTokens: out.Usage.InputTokens, CompletionTokens: out.Usage.OutputTokens,
			TotalTokens: out.Usage.TotalTokens, RequestJSON: string(reqJSONb)}
		return f
	}
	return consumeResponsesStream(resp.Body, string(reqJSONb), meta, emit)
}

func consumeResponsesStream(r io.Reader, reqJSON string, meta *httpMeta, emit func(StreamEvent)) StreamEvent {
	final := StreamEvent{Type: "done"}
	start := time.Now()
	firstDelta := time.Time{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	var full strings.Builder
	chunks := 0
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		chunks++
		var ev struct {
			Type  string `json:"type"`
			Delta string `json:"delta"`
			Item  *struct {
				Type      string `json:"type"`
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
				CallID    string `json:"call_id"`
			} `json:"item"`
			Response *struct {
				Usage *struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
					TotalTokens  int `json:"total_tokens"`
				} `json:"usage"`
				Output []struct {
					Type      string `json:"type"`
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
					CallID    string `json:"call_id"`
					Content   []struct {
						Type string `json:"type"`
						Text string `json:"text"`
					} `json:"content"`
				} `json:"output"`
			} `json:"response"`
		}
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			continue
		}
		switch ev.Type {
		case "response.output_text.delta":
			if ev.Delta != "" {
				if firstDelta.IsZero() {
					firstDelta = time.Now()
				}
				full.WriteString(ev.Delta)
				emit(StreamEvent{Type: "delta", Text: ev.Delta})
			}
		case "response.output_item.added":
			if ev.Item != nil && ev.Item.Type == "function_call" {
				emit(StreamEvent{Type: "tool_calls", ToolCalls: []ToolCall{{ID: ev.Item.CallID, Name: ev.Item.Name, Args: ev.Item.Arguments}}})
			}
		case "response.completed":
			if ev.Response != nil && ev.Response.Usage != nil {
				final.PromptTokens = ev.Response.Usage.InputTokens
				final.CompletionTokens = ev.Response.Usage.OutputTokens
				final.TotalTokens = ev.Response.Usage.TotalTokens
			}
		}
	}
	final.Chunks = chunks
	final.TotalMS = float64(time.Since(start).Milliseconds())
	if !firstDelta.IsZero() {
		final.FirstByteMS = float64(firstDelta.Sub(start).Milliseconds())
	} else {
		final.FirstByteMS = meta.firstByteMS
	}
	final.ConnectMS = meta.connectMS
	final.StatusCode = meta.statusCode
	if final.CompletionTokens > 0 && final.TotalMS > 0 {
		final.TPS = float64(final.CompletionTokens) / (final.TotalMS / 1000)
	}
	final.ResponseText = full.String()
	final.RequestJSON = reqJSON
	return final
}

// ---------- Anthropic 兼容 (/v1/messages) ----------

type anthropicAdapter struct{ p Provider }

func (a anthropicAdapter) Run(req *TestRequest, emit func(StreamEvent)) StreamEvent {
	url := strings.TrimRight(a.p.BaseURL, "/") + "/messages"
	if req.AgentPreset == "claude_code" && !strings.Contains(url, "?") {
		url += "?beta=true"
	}
	hdrs := map[string]string{
		"x-api-key":         a.p.APIKey,
		"anthropic-version": "2023-06-01",
	}
	body := map[string]interface{}{
		"model":      req.Model,
		"max_tokens": 4096,
	}
	if req.MaxTokens > 0 {
		body["max_tokens"] = req.MaxTokens
	} else if req.AgentPreset == "claude_code" {
		// 真实 Claude Code 2.1.355 默认 max_tokens=32000
		body["max_tokens"] = 32000
	}
	if req.System != "" {
		body["system"] = req.System
	}
	msgs := []map[string]interface{}{}
	for _, m := range req.Messages {
		if m.Role == "tool" {
			// tool 结果: user 消息中的 tool_result
			msgs = append(msgs, map[string]interface{}{
				"role": "user",
				"content": []map[string]interface{}{{
					"type": "tool_result", "tool_use_id": m.ToolCallID, "content": m.Content,
				}},
			})
			continue
		}
		contentParts := []map[string]interface{}{}
		if m.Content != "" {
			contentParts = append(contentParts, map[string]interface{}{"type": "text", "text": m.Content})
		}
		for _, im := range m.Images {
			contentParts = append(contentParts, map[string]interface{}{
				"type": "image",
				"source": map[string]string{
					"type": "base64", "media_type": im.Mime, "data": im.Base64,
				},
			})
		}
		if len(m.ToolCalls) > 0 {
			for _, tc := range m.ToolCalls {
				var args interface{}
				json.Unmarshal([]byte(tc.Args), &args)
				contentParts = append(contentParts, map[string]interface{}{
					"type": "tool_use", "id": tc.ID, "name": tc.Name, "input": args,
				})
			}
		}
		if len(contentParts) == 0 {
			contentParts = append(contentParts, map[string]interface{}{"type": "text", "text": ""})
		}
		msgs = append(msgs, map[string]interface{}{"role": m.Role, "content": contentParts})
	}
	body["messages"] = msgs
	if len(req.Tools) > 0 {
		tools := []map[string]interface{}{}
		for _, t := range req.Tools {
			tools = append(tools, map[string]interface{}{
				"name": t.Name, "description": t.Description, "input_schema": t.Parameters,
			})
		}
		body["tools"] = tools
	}
	if req.Temperature != nil {
		body["temperature"] = *req.Temperature
	}
	if req.Stream {
		body["stream"] = true
	}
	if req.Reasoning != "" {
		// Anthropic thinking: budget 按档位映射，且必须小于 max_tokens
		budget := map[string]int{"low": 1024, "medium": 4096, "high": 16384}[req.Reasoning]
		if budget == 0 {
			budget = 4096
		}
		maxTok := 8192
		if v, ok := body["max_tokens"].(int); ok && v > budget {
			maxTok = v
		} else {
			maxTok = budget + 4096
		}
		body["max_tokens"] = maxTok
		body["thinking"] = map[string]interface{}{"type": "enabled", "budget_tokens": budget}
	}
	applyAgentPreset("anthropic", hdrs, body, req.AgentPreset)
	reqJSONb, _ := json.Marshal(body)

	resp, meta, err := postJSON(req.Ctx, url, hdrs, body, req.ExtraHeaders)
	if err != nil {
		return StreamEvent{Type: "error", ErrorText: err.Error(), RequestJSON: string(reqJSONb)}
	}
	defer resp.Body.Close()
	if meta.statusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return StreamEvent{Type: "error", StatusCode: meta.statusCode,
			ErrorText:   fmt.Sprintf("HTTP %d: %s", meta.statusCode, truncate(string(b), 800)),
			RequestJSON: string(reqJSONb), ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS}
	}
	if !req.Stream {
		var out struct {
			Content []struct {
				Type  string          `json:"type"`
				Text  string          `json:"text"`
				ID    string          `json:"id"`
				Name  string          `json:"name"`
				Input json.RawMessage `json:"input"`
			} `json:"content"`
			Usage struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		rb, _ := io.ReadAll(resp.Body)
		text := ""
		tcs := []ToolCall{}
		if err := json.Unmarshal(rb, &out); err == nil {
			for _, c := range out.Content {
				switch c.Type {
				case "text":
					text += c.Text
				case "thinking":
					emit(StreamEvent{Type: "reasoning", Text: c.Text})
				case "tool_use":
					tcs = append(tcs, ToolCall{ID: c.ID, Name: c.Name, Args: string(c.Input)})
				}
			}
		}
		return StreamEvent{Type: "done", StatusCode: meta.statusCode,
			ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS,
			ResponseText: text, ToolCalls: tcs,
			PromptTokens: out.Usage.InputTokens, CompletionTokens: out.Usage.OutputTokens,
			TotalTokens: out.Usage.InputTokens + out.Usage.OutputTokens,
			RequestJSON: string(reqJSONb)}
	}
	return consumeAnthropicStream(resp.Body, string(reqJSONb), meta, emit)
}

func consumeAnthropicStream(r io.Reader, reqJSON string, meta *httpMeta, emit func(StreamEvent)) StreamEvent {
	final := StreamEvent{Type: "done"}
	start := time.Now()
	firstDelta := time.Time{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	var full strings.Builder
	chunks := 0
	curTool := map[string]*ToolCall{}
	var usage struct{ In, Out int }
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		chunks++
		var ev struct {
			Type  string `json:"type"`
			Index int    `json:"index"`
			Delta *struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
			ContentBlock *struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Message *struct {
				Usage struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Usage *struct {
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			continue
		}
		switch ev.Type {
		case "message_start":
			if ev.Message != nil {
				usage.In = ev.Message.Usage.InputTokens
			}
		case "content_block_start":
			if ev.ContentBlock != nil {
				switch ev.ContentBlock.Type {
				case "thinking":
					_ = ev.ContentBlock.Type
				case "tool_use":
					curTool[fmt.Sprint(ev.Index)] = &ToolCall{ID: ev.ContentBlock.ID, Name: ev.ContentBlock.Name}
				}
			}
		case "content_block_delta":
			if ev.Delta == nil {
				continue
			}
			switch ev.Delta.Type {
			case "thinking_delta":
				if final.ReasoningMS == 0 {
					final.ReasoningMS = float64(time.Since(start).Milliseconds())
				}
				emit(StreamEvent{Type: "reasoning", Text: ev.Delta.Text})
			case "text_delta":
				if firstDelta.IsZero() {
					firstDelta = time.Now()
				}
				full.WriteString(ev.Delta.Text)
				emit(StreamEvent{Type: "delta", Text: ev.Delta.Text})
			case "input_json_delta":
				if tc := curTool[fmt.Sprint(ev.Index)]; tc != nil {
					tc.Args += ev.Delta.PartialJSON
				}
			}
		case "content_block_stop":
			_ = ev.Type
		case "message_delta":
			if ev.Usage != nil {
				usage.Out = ev.Usage.OutputTokens
			}
		}
	}
	final.Chunks = chunks
	final.TotalMS = float64(time.Since(start).Milliseconds())
	if !firstDelta.IsZero() {
		final.FirstByteMS = float64(firstDelta.Sub(start).Milliseconds())
	} else {
		final.FirstByteMS = meta.firstByteMS
	}
	final.ConnectMS = meta.connectMS
	final.StatusCode = meta.statusCode
	final.PromptTokens = usage.In
	final.CompletionTokens = usage.Out
	final.TotalTokens = usage.In + usage.Out
	if final.CompletionTokens > 0 && final.TotalMS > 0 {
		final.TPS = float64(final.CompletionTokens) / (final.TotalMS / 1000)
	}
	if len(curTool) > 0 {
		for _, tc := range curTool {
			final.ToolCalls = append(final.ToolCalls, *tc)
		}
	}
	final.ResponseText = full.String()
	final.RequestJSON = reqJSON
	return final
}

// ---------- Gemini 兼容 ----------

type geminiAdapter struct{ p Provider }

func geminiParts(m ChatMessage) []map[string]interface{} {
	parts := []map[string]interface{}{}
	if m.Content != "" {
		parts = append(parts, map[string]interface{}{"text": m.Content})
	}
	for _, im := range m.Images {
		parts = append(parts, map[string]interface{}{
			"inline_data": map[string]string{"mime_type": im.Mime, "data": im.Base64},
		})
	}
	return parts
}

func geminiRole(r string) string {
	if r == "assistant" {
		return "model"
	}
	if r == "tool" {
		return "user"
	}
	return "user"
}

func (a geminiAdapter) Run(req *TestRequest, emit func(StreamEvent)) StreamEvent {
	base := strings.TrimRight(a.p.BaseURL, "/")
	if !strings.Contains(base, "/v1beta") && !strings.Contains(base, "/v1") {
		base += "/v1beta"
	}
	method := "generateContent"
	if req.Stream {
		method = "streamGenerateContent?alt=sse"
	}
	url := fmt.Sprintf("%s/models/%s:%s&key=%s", base, req.Model, method, a.p.APIKey)
	if strings.Contains(method, "?alt=sse") {
		url = fmt.Sprintf("%s/models/%s:%s&key=%s", base, req.Model, method, a.p.APIKey)
	} else {
		url = fmt.Sprintf("%s/models/%s:%s?key=%s", base, req.Model, method, a.p.APIKey)
	}
	contents := []map[string]interface{}{}
	for _, m := range req.Messages {
		if m.Role == "tool" {
			contents = append(contents, map[string]interface{}{
				"role": "user",
				"parts": []map[string]interface{}{{
					"functionResponse": map[string]interface{}{
						"name": m.Name, "response": map[string]interface{}{"result": m.Content},
					},
				}},
			})
			continue
		}
		parts := geminiParts(m)
		if len(m.ToolCalls) > 0 {
			for _, tc := range m.ToolCalls {
				var args interface{}
				json.Unmarshal([]byte(tc.Args), &args)
				parts = append(parts, map[string]interface{}{"functionCall": map[string]interface{}{"name": tc.Name, "args": args}})
			}
		}
		if len(parts) == 0 {
			parts = append(parts, map[string]interface{}{"text": ""})
		}
		contents = append(contents, map[string]interface{}{"role": geminiRole(m.Role), "parts": parts})
	}
	body := map[string]interface{}{"contents": contents}
	if req.System != "" {
		body["systemInstruction"] = map[string]interface{}{"parts": []map[string]interface{}{{"text": req.System}}}
	}
	gtools := []map[string]interface{}{}
	for _, t := range req.Tools {
		gtools = append(gtools, map[string]interface{}{
			"functionDeclarations": []map[string]interface{}{
				{"name": t.Name, "description": t.Description, "parameters": t.Parameters},
			},
		})
	}
	if len(gtools) > 0 {
		body["tools"] = gtools
	}
	genCfg := map[string]interface{}{}
	if req.MaxTokens > 0 {
		genCfg["maxOutputTokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		genCfg["temperature"] = *req.Temperature
	}
	if req.Reasoning != "" {
		// Gemini thinkingConfig: budget 按档位映射；off 用 thinkingBudget:0 关闭思考
		switch req.Reasoning {
		case "off":
			genCfg["thinkingConfig"] = map[string]interface{}{"thinkingBudget": 0}
		case "low":
			genCfg["thinkingConfig"] = map[string]interface{}{"thinkingBudget": 1024}
		case "medium":
			genCfg["thinkingConfig"] = map[string]interface{}{"thinkingBudget": 8192}
		case "high":
			genCfg["thinkingConfig"] = map[string]interface{}{"thinkingBudget": 24576}
		}
	}
	if len(genCfg) > 0 {
		body["generationConfig"] = genCfg
	}
	hdrs := map[string]string{}
	applyAgentPreset("gemini", hdrs, body, req.AgentPreset)
	reqJSONb, _ := json.Marshal(body)

	resp, meta, err := postJSON(req.Ctx, url, hdrs, body, req.ExtraHeaders)
	if err != nil {
		return StreamEvent{Type: "error", ErrorText: err.Error(), RequestJSON: string(reqJSONb)}
	}
	defer resp.Body.Close()
	if meta.statusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return StreamEvent{Type: "error", StatusCode: meta.statusCode,
			ErrorText:   fmt.Sprintf("HTTP %d: %s", meta.statusCode, truncate(string(b), 800)),
			RequestJSON: string(reqJSONb), ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS}
	}
	if !req.Stream {
		var out struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Text         string `json:"text"`
						FunctionCall *struct {
							Name string          `json:"name"`
							Args json.RawMessage `json:"args"`
						} `json:"functionCall"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
			UsageMetadata struct {
				PromptTokenCount     int `json:"promptTokenCount"`
				CandidatesTokenCount int `json:"candidatesTokenCount"`
				TotalTokenCount      int `json:"totalTokenCount"`
			} `json:"usageMetadata"`
		}
		rb, _ := io.ReadAll(resp.Body)
		text := ""
		tcs := []ToolCall{}
		if err := json.Unmarshal(rb, &out); err == nil {
			for _, cand := range out.Candidates {
				for _, p := range cand.Content.Parts {
					if p.Text != "" {
						text += p.Text
					}
					if p.FunctionCall != nil {
						tcs = append(tcs, ToolCall{Name: p.FunctionCall.Name, Args: string(p.FunctionCall.Args)})
					}
				}
			}
		}
		return StreamEvent{Type: "done", StatusCode: meta.statusCode,
			ConnectMS: meta.connectMS, FirstByteMS: meta.firstByteMS,
			ResponseText: text, ToolCalls: tcs,
			PromptTokens:     out.UsageMetadata.PromptTokenCount,
			CompletionTokens: out.UsageMetadata.CandidatesTokenCount,
			TotalTokens:      out.UsageMetadata.TotalTokenCount,
			RequestJSON:      string(reqJSONb)}
	}
	return consumeGeminiStream(resp.Body, string(reqJSONb), meta, emit)
}

func consumeGeminiStream(r io.Reader, reqJSON string, meta *httpMeta, emit func(StreamEvent)) StreamEvent {
	final := StreamEvent{Type: "done"}
	start := time.Now()
	firstDelta := time.Time{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	var full strings.Builder
	chunks := 0
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		chunks++
		var ev struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Text         string `json:"text"`
						Thought      *bool  `json:"thought"`
						FunctionCall *struct {
							Name string          `json:"name"`
							Args json.RawMessage `json:"args"`
						} `json:"functionCall"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
			UsageMetadata struct {
				PromptTokenCount     int `json:"promptTokenCount"`
				CandidatesTokenCount int `json:"candidatesTokenCount"`
				TotalTokenCount      int `json:"totalTokenCount"`
			} `json:"usageMetadata"`
		}
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			continue
		}
		if ev.UsageMetadata.TotalTokenCount > 0 {
			final.PromptTokens = ev.UsageMetadata.PromptTokenCount
			final.CompletionTokens = ev.UsageMetadata.CandidatesTokenCount
			final.TotalTokens = ev.UsageMetadata.TotalTokenCount
		}
		for _, cand := range ev.Candidates {
			for _, p := range cand.Content.Parts {
				if p.Text == "" {
					if p.FunctionCall != nil {
						final.ToolCalls = append(final.ToolCalls, ToolCall{Name: p.FunctionCall.Name, Args: string(p.FunctionCall.Args)})
					}
					continue
				}
				if p.Thought != nil && *p.Thought {
					if final.ReasoningMS == 0 {
						final.ReasoningMS = float64(time.Since(start).Milliseconds())
					}
					emit(StreamEvent{Type: "reasoning", Text: p.Text})
					continue
				}
				if firstDelta.IsZero() {
					firstDelta = time.Now()
				}
				full.WriteString(p.Text)
				emit(StreamEvent{Type: "delta", Text: p.Text})
			}
		}
	}
	final.Chunks = chunks
	final.TotalMS = float64(time.Since(start).Milliseconds())
	if !firstDelta.IsZero() {
		final.FirstByteMS = float64(firstDelta.Sub(start).Milliseconds())
	} else {
		final.FirstByteMS = meta.firstByteMS
	}
	final.ConnectMS = meta.connectMS
	final.StatusCode = meta.statusCode
	if final.CompletionTokens > 0 && final.TotalMS > 0 {
		final.TPS = float64(final.CompletionTokens) / (final.TotalMS / 1000)
	}
	final.ResponseText = full.String()
	final.RequestJSON = reqJSON
	return final
}

// ---------- 公共 ----------

func postJSON(ctx context.Context, url string, hdrs map[string]string, body interface{}, extra map[string]string) (*http.Response, *httpMeta, error) {
	b, err := json.Marshal(body)
	if err != nil {
		return nil, nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(b))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdrs {
		req.Header.Set(k, v)
	}
	for k, v := range extra {
		req.Header.Set(k, v)
	}
	resp, meta, err := measureDo(req)
	if err != nil {
		return nil, meta, err
	}
	return resp, meta, nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func getAdapter(p Provider) (Runner, error) {
	switch p.Protocol {
	case "openai":
		return openaiAdapter{p}, nil
	case "openai_responses":
		return responsesAdapter{openaiAdapter{p}}, nil
	case "anthropic":
		return anthropicAdapter{p}, nil
	case "gemini":
		return geminiAdapter{p}, nil
	}
	return nil, errors.New("unknown protocol: " + p.Protocol)
}

var _ = base64.StdEncoding // keep import
