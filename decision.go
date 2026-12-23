package main

// 判断模型（LingDT-Decision / System One）接入。
// 与普通大模型测试完全独立：自己的供应商表、自己的请求通路、自己的结果结构。
//
// 上游约定（https://maas.antdigital.com/docs/lingdt-decision-api-guide）：
//   POST {baseURL}/systemone
//   Header: Authorization: Bearer <key>、Content-Type: application/json、X-Request-Id
//   Body:   { model, state, questions, options? }
//   返回:   { model, answers, usage, errorCode, errorDesc?, warnings?, layers? }
//   注意：网关要求 model 必须在请求体里，放在 URL 上会报 missing_model。

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

type DecisionProvider struct {
	ID        string    `gorm:"primaryKey;size:36" json:"id"`
	Name      string    `gorm:"size:100" json:"name"`
	BaseURL   string    `gorm:"size:500" json:"baseURL"`
	APIKey    string    `gorm:"size:500" json:"apiKey"`
	Note      string    `gorm:"size:500" json:"note"`
	CreatedAt time.Time `json:"createdAt"`
}

func resolveDecisionProvider(inline *DecisionProvider, id string) (DecisionProvider, error) {
	if inline != nil && inline.BaseURL != "" {
		p := *inline
		if p.ID == "" {
			p.ID = NewID()
		}
		return p, nil
	}
	var p DecisionProvider
	if err := db.First(&p, "id = ?", id).Error; err != nil {
		return p, err
	}
	return p, nil
}

// ---------- 供应商 CRUD ----------

func handleDecisionProviders(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var ps []DecisionProvider
		db.Order("created_at desc").Find(&ps)
		writeJSON(w, ps)
	case http.MethodPost:
		var p DecisionProvider
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		p.ID = NewID()
		if err := db.Create(&p).Error; err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, p)
	case http.MethodPut:
		var p DecisionProvider
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		var old DecisionProvider
		if err := db.First(&old, "id = ?", p.ID).Error; err != nil {
			http.Error(w, "not found", 404)
			return
		}
		if p.APIKey == "" {
			p.APIKey = old.APIKey
		}
		db.Model(&old).Updates(map[string]interface{}{
			"name": p.Name, "base_url": p.BaseURL, "api_key": p.APIKey, "note": p.Note,
		})
		writeJSON(w, old)
	case http.MethodDelete:
		db.Delete(&DecisionProvider{}, "id = ?", r.URL.Query().Get("id"))
		writeJSON(w, map[string]bool{"ok": true})
	}
}

// ---------- 模型列表 ----------

func handleDecisionModels(w http.ResponseWriter, r *http.Request) {
	var p DecisionProvider
	var err error
	if r.Method == http.MethodPost {
		var body struct {
			ProviderID string            `json:"providerId"`
			Provider   *DecisionProvider `json:"provider"`
		}
		if derr := json.NewDecoder(r.Body).Decode(&body); derr != nil {
			http.Error(w, "bad json: "+derr.Error(), http.StatusBadRequest)
			return
		}
		p, err = resolveDecisionProvider(body.Provider, body.ProviderID)
	} else {
		p, err = resolveDecisionProvider(nil, r.URL.Query().Get("providerId"))
	}
	if err != nil {
		http.Error(w, "供应商不存在", http.StatusNotFound)
		return
	}
	url := strings.TrimRight(p.BaseURL, "/") + "/models"
	req, _ := http.NewRequest("GET", url, nil)
	req.Header.Set("Authorization", "Bearer "+p.APIKey)
	resp, rerr := httpClient.Do(req)
	if rerr != nil {
		http.Error(w, rerr.Error(), 502)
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
}

// ---------- 判断请求 ----------

type decisionRequest struct {
	ProviderID string                 `json:"providerId"`
	Provider   *DecisionProvider      `json:"provider,omitempty"` // 在线模式内联
	Model      string                 `json:"model"`
	State      interface{}            `json:"state"`
	Questions  map[string]interface{} `json:"questions"`
	Options    interface{}            `json:"options,omitempty"`
	RequestID  string                 `json:"requestId,omitempty"`
}

func handleDecision(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req decisionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
		return
	}
	req.Model = strings.TrimSpace(req.Model)
	if req.Model == "" {
		http.Error(w, "model 不能为空", http.StatusBadRequest)
		return
	}
	if len(req.Questions) == 0 {
		http.Error(w, "questions 不能为空", http.StatusBadRequest)
		return
	}
	p, err := resolveDecisionProvider(req.Provider, req.ProviderID)
	if err != nil {
		http.Error(w, "供应商不存在", http.StatusBadRequest)
		return
	}

	up := map[string]interface{}{
		"model":     req.Model,
		"state":     req.State,
		"questions": req.Questions,
	}
	if req.Options != nil {
		up["options"] = req.Options
	}
	body, _ := json.Marshal(up)

	url := strings.TrimRight(p.BaseURL, "/")
	if !strings.HasSuffix(url, "/systemone") {
		url += "/systemone"
	}
	rid := req.RequestID
	if rid == "" {
		rid = NewID()
	}

	start := time.Now()
	hreq, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, url, strings.NewReader(string(body)))
	hreq.Header.Set("Content-Type", "application/json")
	hreq.Header.Set("Authorization", "Bearer "+p.APIKey)
	hreq.Header.Set("X-Request-Id", rid)
	resp, herr := httpClient.Do(hreq)
	ms := time.Since(start).Milliseconds()
	if herr != nil {
		writeJSON(w, map[string]interface{}{"ok": false, "error": herr.Error(), "url": url, "ms": ms})
		return
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)

	var parsed interface{}
	if jerr := json.Unmarshal(raw, &parsed); jerr != nil {
		writeJSON(w, map[string]interface{}{
			"ok": false, "error": "响应不是合法 JSON", "status": resp.StatusCode,
			"raw": truncate(string(raw), 2000), "url": url, "ms": ms,
		})
		return
	}
	writeJSON(w, map[string]interface{}{
		"ok":      resp.StatusCode < 300,
		"status":  resp.StatusCode,
		"ms":      ms,
		"url":     url,
		"request": json.RawMessage(body),
		"result":  parsed,
	})
}

var _ = fmt.Sprintf
