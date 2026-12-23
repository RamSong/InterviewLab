package main

// 客户端伪装预设：让请求看起来像来自某个真实 agent 客户端。
// 真实客户端特征来自对官方二进制的实测抓包（Claude Code 2.1.355）
// 和官方源码（Codex CLI / Gemini CLI）。

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"time"
)

type agentPreset struct {
	Name        string            `json:"name"`
	Headers     map[string]string `json:"headers"`
	UserAgent   string            `json:"userAgent"`
	Description string            `json:"description"`
	// Protocols 是该客户端原生使用的协议（按优先级排列）。
	// 请求模式用它把「协议 → 客户端」的交叉组合收敛为原生配对，
	// 避免给 Codex 发 Anthropic /messages 这种不存在的请求。
	// 空 = 跟随渠道协议（协议跟随模式）。
	Protocols []string `json:"protocols,omitempty"`
}

const (
	claudeCodeVersion  = "2.1.355"
	claudeCodeIdentity = "You are Claude Code, Anthropic's official CLI for Claude."
	claudeCodeBilling  = "x-anthropic-billing-header: cc_version=2.1.355.877; cc_entrypoint=cli;"
	claudeCodeBeta     = "claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20"
	codexVersion       = "0.179.0"
)

func newUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func newDeviceID() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func stainlessOS() string {
	switch runtime.GOOS {
	case "windows":
		return "Windows"
	case "darwin":
		return "MacOS"
	case "linux":
		return "Linux"
	default:
		return runtime.GOOS
	}
}

func stainlessArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x64"
	case "arm64":
		return "arm64"
	case "386":
		return "x86"
	default:
		return runtime.GOARCH
	}
}

func codexArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x86_64"
	case "arm64":
		return "aarch64"
	case "386":
		return "x86"
	default:
		return runtime.GOARCH
	}
}

func codexUserAgent() string {
	// 实测格式: <originator>/<ver> (<os_type> <os_version>; <arch>) <terminal> (<originator>; <ver>)
	osName, osVer := "Windows", "10.0.26100"
	switch runtime.GOOS {
	case "darwin":
		osName, osVer = "Mac OS", "15.5"
	case "linux":
		osName, osVer = "Linux", "6.8.0"
	}
	return fmt.Sprintf("codex_cli_rs/%s (%s %s; %s) unknown", codexVersion, osName, osVer, codexArch())
}

var agentPresets = []agentPreset{
	{
		Name:        "none",
		UserAgent:   "model-test/1.0",
		Description: "不伪装（默认测试客户端，跟随渠道协议）",
	},
	{
		Name:      "codex",
		UserAgent: codexUserAgent(),
		Headers: map[string]string{
			"Accept": "text/event-stream",
		},
		Description: "OpenAI Codex CLI（原生 /responses；0.179.0 实测 Header）",
		Protocols:   []string{"openai_responses"},
	},
	{
		Name:      "claude_code",
		UserAgent: "claude-cli/" + claudeCodeVersion + " (external, cli)",
		Headers: map[string]string{
			"X-App":          "cli",
			"Anthropic-Beta": claudeCodeBeta,
			"Anthropic-Dangerous-Direct-Browser-Access": "true",
			"X-Stainless-Lang":                          "js",
			"X-Stainless-Runtime":                       "node",
			"X-Stainless-Runtime-Version":               "v26.12.1",
			"X-Stainless-Package-Version":               "0.128.0",
			"X-Stainless-Retry-Count":                   "0",
			"X-Stainless-Timeout":                       "600",
			"Accept":                                    "application/json",
		},
		Description: "Anthropic Claude Code CLI（原生 /messages；自动注入官方 system 标记与 metadata.user_id）",
		Protocols:   []string{"anthropic"},
	},
	{
		Name:      "dsh",
		UserAgent: "dsh/1.0 (+https://dsh.local) DeepSeek-Harness",
		Headers: map[string]string{
			"X-Client": "dsh-agent",
			"Accept":   "text/event-stream",
		},
		Description: "DeepSeek Harness agent（原生 /chat/completions，近似）",
		Protocols:   []string{"openai"},
	},
	{
		Name:      "gemini_cli",
		UserAgent: "GeminiCLI/0.74.1/gemini-2.5-pro (win32; x64; cli)",
		Headers: map[string]string{
			"X-Goog-Api-Client": "google-genai-sdk/1.30.0 gl-node/26.13.0",
		},
		Description: "Google Gemini CLI（原生 generateContent；0.74.1 源码格式）",
		Protocols:   []string{"gemini"},
	},
	{
		Name:      "cherry_studio",
		UserAgent: "CherryStudio/1.4.0",
		Headers: map[string]string{
			"X-Client": "cherry-studio",
		},
		Description: "Cherry Studio 桌面客户端（原生 /chat/completions，近似）",
		Protocols:   []string{"openai"},
	},
	{
		Name:      "cursor",
		UserAgent: "Cursor/2025.06.10 (Windows; x64)",
		Headers: map[string]string{
			"X-Client":         "cursor",
			"X-Client-Version": "2025.06.10",
		},
		Description: "Cursor 编辑器（原生 /chat/completions，近似）",
		Protocols:   []string{"openai"},
	},
}

func findPreset(name string) *agentPreset {
	for i := range agentPresets {
		if agentPresets[i].Name == name {
			return &agentPresets[i]
		}
	}
	return nil
}

// presetProtocol 返回客户端的原生协议；未声明的返回 ""。
func presetProtocol(name string) string {
	p := findPreset(name)
	if p == nil || len(p.Protocols) == 0 {
		return ""
	}
	return p.Protocols[0]
}

// resolveProtocol 把 auto 解析成具体协议；未知协议回退渠道协议。
func resolveProtocol(proto, providerProtocol string) string {
	if proto != "" && proto != "auto" && validProtocols[proto] {
		return proto
	}
	if validProtocols[providerProtocol] {
		return providerProtocol
	}
	return "openai"
}

// applyAgentPreset 写入客户端指纹。protocol 取 openai / openai_responses /
// anthropic / gemini；claude_code 需要按协议把官方 system 标记注入 body。
func applyAgentPreset(protocol string, hdrs map[string]string, body map[string]interface{}, preset string) {
	p := findPreset(preset)
	if p == nil || p.Name == "none" {
		if hdrs != nil {
			if _, ok := hdrs["User-Agent"]; !ok {
				hdrs["User-Agent"] = "model-test/1.0"
			}
		}
		return
	}
	if hdrs == nil {
		hdrs = map[string]string{}
	}
	if p.UserAgent != "" {
		hdrs["User-Agent"] = p.UserAgent
	}
	for k, v := range p.Headers {
		hdrs[k] = v
	}
	switch p.Name {
	case "claude_code":
		applyClaudeCodeFingerprint(protocol, hdrs, body)
	case "codex":
		applyCodexFingerprint(protocol, hdrs, body)
	}
}

func textBlock(s string) map[string]interface{} {
	return map[string]interface{}{"type": "text", "text": s}
}

func applyClaudeCodeFingerprint(protocol string, hdrs map[string]string, body map[string]interface{}) {
	sessionID := newUUID()
	hdrs["x-claude-code-session-id"] = sessionID
	hdrs["x-stainless-os"] = stainlessOS()
	hdrs["x-stainless-arch"] = stainlessArch()

	deviceID := newDeviceID()
	metaInner, _ := json.Marshal(map[string]string{
		"device_id":     deviceID,
		"account_uuid":  "",
		"session_id":    sessionID,
		"cc_entrypoint": "cli",
	})

	switch protocol {
	case "anthropic":
		blocks := []interface{}{textBlock(claudeCodeBilling), textBlock(claudeCodeIdentity)}
		switch v := body["system"].(type) {
		case string:
			if strings.TrimSpace(v) != "" && !strings.Contains(v, "You are Claude Code") {
				blocks = append(blocks, textBlock(v))
			}
		case []interface{}:
			for _, b := range v {
				if m, ok := b.(map[string]interface{}); ok {
					if t, _ := m["text"].(string); strings.Contains(t, "You are Claude Code") {
						continue
					}
				}
				blocks = append(blocks, b)
			}
		}
		body["system"] = blocks
		if _, exists := body["metadata"]; !exists {
			body["metadata"] = map[string]string{"user_id": string(metaInner)}
		}
		// 真实 Claude Code 在开启 thinking 时会带 context_management
		if _, ok := body["thinking"]; ok {
			if _, exists := body["context_management"]; !exists {
				body["context_management"] = map[string]interface{}{
					"edits": []interface{}{map[string]interface{}{"type": "clear_thinking_20251015", "keep": "all"}},
				}
			}
		}
	case "openai":
		msgs, _ := body["messages"].([]map[string]interface{})
		if len(msgs) > 0 && msgs[0]["role"] == "system" {
			switch c := msgs[0]["content"].(type) {
			case string:
				if !strings.Contains(c, "You are Claude Code") {
					msgs[0]["content"] = claudeCodeIdentity + "\n\n" + c
				}
			case []interface{}:
				msgs[0]["content"] = append([]interface{}{map[string]interface{}{"type": "text", "text": claudeCodeIdentity}}, c...)
			}
		} else {
			msgs = append([]map[string]interface{}{{"role": "system", "content": claudeCodeIdentity}}, msgs...)
		}
		body["messages"] = msgs
	case "openai_responses":
		identity := claudeCodeIdentity
		if v, ok := body["instructions"].(string); ok && strings.TrimSpace(v) != "" {
			if !strings.Contains(v, "You are Claude Code") {
				body["instructions"] = identity + "\n\n" + v
			}
		} else {
			body["instructions"] = identity
		}
	case "gemini":
		if si, ok := body["systemInstruction"].(map[string]interface{}); ok {
			parts, _ := si["parts"].([]map[string]interface{})
			si["parts"] = append([]map[string]interface{}{{"text": claudeCodeIdentity}}, parts...)
		} else {
			body["systemInstruction"] = map[string]interface{}{
				"parts": []map[string]interface{}{{"text": claudeCodeIdentity}},
			}
		}
	}
}

func applyCodexFingerprint(protocol string, hdrs map[string]string, body map[string]interface{}) {
	sid := newUUID()
	winID := sid + ":0"
	turnID := newUUID()
	hdrs["Originator"] = "codex_cli_rs"
	hdrs["Session-Id"] = sid
	hdrs["Thread-Id"] = sid
	hdrs["X-Client-Request-Id"] = sid
	hdrs["X-Codex-Window-Id"] = winID
	hdrs["X-Codex-Beta-Features"] = "remote_compaction_v2"
	hdrs["X-Codex-Exclude"] = "tools,usage.attribution"
	hdrs["X-Codex-Exclude-Stream-Fields"] = "delta.sequence_number,reasoning.added.encrypted_content"
	model, _ := body["model"].(string)
	meta := map[string]interface{}{
		"installation_id":         newUUID(),
		"session_id":              sid,
		"thread_id":               sid,
		"agent_name":              "/root",
		"turn_id":                 turnID,
		"window_id":               winID,
		"window_number":           0,
		"root_turn_id":            turnID,
		"request_kind":            "turn",
		"history_initialization":  "new",
		"thread_source":           "user",
		"turn_trigger":            "exec",
		"sandbox":                 "none",
		"sandbox_mode":            "read-only",
		"model":                   model,
		"turn_started_at_unix_ms": time.Now().UnixMilli(),
	}
	if mb, err := json.Marshal(meta); err == nil {
		hdrs["X-Codex-Turn-Metadata"] = string(mb)
	}
	if protocol == "openai_responses" {
		if _, ok := body["store"]; !ok {
			body["store"] = false
		}
		if _, ok := body["include"]; !ok {
			body["include"] = []string{"reasoning.encrypted_content"}
		}
		if _, ok := body["prompt_cache_key"]; !ok {
			body["prompt_cache_key"] = sid
		}
		if _, ok := body["client_metadata"]; !ok {
			body["client_metadata"] = map[string]string{
				"session_id":        sid,
				"x-codex-window-id": winID,
				"root_turn_id":      turnID,
				"thread_id":         sid,
				"originator":        "codex_cli_rs",
			}
		}
	}
}
