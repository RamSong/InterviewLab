package main

import "context"

// 统一的测试请求/指标结构。各协议适配器把它翻译成各家 API 形状，
// 并从流式响应里提取统一的指标。

type ChatMessage struct {
	Role       string     `json:"role"` // system|user|assistant|tool
	Content    string     `json:"content"`
	Images     []ImgData  `json:"images,omitempty"`
	ToolCallID string     `json:"toolCallId,omitempty"`
	ToolCalls  []ToolCall `json:"toolCalls,omitempty"`
	Name       string     `json:"name,omitempty"`
}

type ImgData struct {
	Mime     string `json:"mime"`
	Base64   string `json:"base64"`
	Filename string `json:"filename,omitempty"`
}

type ToolCall struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Args string `json:"args"`
}

type ToolDef struct {
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Parameters  interface{} `json:"parameters"`
}

type TestRequest struct {
	ProviderID   string            `json:"providerId"`
	Model        string            `json:"model"`
	Stream       bool              `json:"stream"`
	Messages     []ChatMessage     `json:"messages"`
	System       string            `json:"system,omitempty"`
	MaxTokens    int               `json:"maxTokens,omitempty"`
	Temperature  *float64          `json:"temperature,omitempty"`
	Tools        []ToolDef         `json:"tools,omitempty"`
	ToolChoice   interface{}       `json:"toolChoice,omitempty"`
	AgentPreset  string            `json:"agentPreset,omitempty"`
	ExtraHeaders map[string]string `json:"extraHeaders,omitempty"`
	Reasoning    string            `json:"reasoning,omitempty"` // ""=off | low | medium | high（按协议映射 effort/budget）
	// 在线模式：接入点随请求内联携带，后端不查库；Ephemeral=true 时结果不落库。
	Provider  *Provider `json:"provider,omitempty"`
	Ephemeral bool      `json:"ephemeral,omitempty"`
	// 内部字段：请求模式用于超时/取消控制，不参与 JSON 序列化
	Ctx context.Context `json:"-"`
}

// 流式回调事件，统一喂给 SSE 通道
type StreamEvent struct {
	Type             string     `json:"type"` // status | delta | reasoning | tool_calls | done | error | metrics
	RunID            string     `json:"runId,omitempty"`
	Text             string     `json:"text,omitempty"`
	ToolCalls        []ToolCall `json:"toolCalls,omitempty"`
	StatusCode       int        `json:"statusCode,omitempty"`
	ConnectMS        float64    `json:"connectMs,omitempty"`
	FirstByteMS      float64    `json:"firstByteMs,omitempty"`
	TotalMS          float64    `json:"totalMs,omitempty"`
	TPS              float64    `json:"tps,omitempty"`
	PromptTokens     int        `json:"promptTokens,omitempty"`
	CompletionTokens int        `json:"completionTokens,omitempty"`
	TotalTokens      int        `json:"totalTokens,omitempty"`
	Chunks           int        `json:"chunks,omitempty"`
	ReasoningMS      float64    `json:"reasoningMs,omitempty"`
	ErrorText        string     `json:"errorText,omitempty"`
	RequestJSON      string     `json:"requestJSON,omitempty"`
	ResponseText     string     `json:"responseText,omitempty"`
	Reconnects       int        `json:"reconnects,omitempty"`
}

type Runner interface {
	// 执行一次测试；stream=true 时通过 emit 逐块回报，结束时发 done/error+metrics。
	Run(req *TestRequest, emit func(StreamEvent)) StreamEvent
}
