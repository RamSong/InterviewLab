package main

import (
	"log"
	"sync"
	"time"

	"github.com/google/uuid"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	_ "modernc.org/sqlite" // pure-Go SQLite driver (no CGO)
)

type Provider struct {
	ID        string    `gorm:"primaryKey;size:36" json:"id"`
	Name      string    `gorm:"size:100" json:"name"`
	BaseURL   string    `gorm:"size:500" json:"baseURL"`
	APIKey    string    `gorm:"size:500" json:"apiKey"`
	Protocol  string    `gorm:"size:40" json:"protocol"` // openai | openai_responses | anthropic | gemini
	Note      string    `gorm:"size:500" json:"note"`
	CreatedAt time.Time `json:"createdAt"`
}

type Prompt struct {
	ID        string    `gorm:"primaryKey;size:36" json:"id"`
	Title     string    `gorm:"size:200" json:"title"`
	Content   string    `gorm:"type:text" json:"content"`
	CreatedAt time.Time `json:"createdAt"`
}

// 一次测试运行 = 一条记录（含多轮消息时聚合展示）
type TestRun struct {
	ID           string `gorm:"primaryKey;size:36" json:"id"`
	ProviderID   string `gorm:"size:36;index" json:"providerId"`
	ProviderName string `gorm:"size:100" json:"providerName"`
	Model        string `gorm:"size:200" json:"model"`
	Protocol     string `gorm:"size:40" json:"protocol"`
	Mode         string `gorm:"size:20" json:"mode"` // chat | vision | tool | tools_stream | chat_stream...
	Stream       bool   `json:"stream"`
	Reasoning    string `gorm:"size:10" json:"reasoning"`   // "" | low | medium | high
	AgentPreset  string `gorm:"size:40" json:"agentPreset"` // none / codex / claude_code / dsh / gemini_cli ...
	OK           bool   `json:"ok"`
	ErrorText    string `gorm:"type:text" json:"errorText"`
	// 指标（ms / tok/s）
	ConnectMS        float64   `json:"connectMs"`
	FirstByteMS      float64   `json:"firstByteMs"`
	TotalMS          float64   `json:"totalMs"`
	PromptTokens     int       `json:"promptTokens"`
	CompletionTokens int       `json:"completionTokens"`
	TotalTokens      int       `json:"totalTokens"`
	TPS              float64   `json:"tps"`
	Chunks           int       `json:"chunks"`
	ReasoningMS      float64   `json:"reasoningMs"` // reasoning 首块延迟（如有）
	Reconnects       int       `json:"reconnects"`
	StatusCode       int       `json:"statusCode"`
	RequestJSON      string    `gorm:"type:text" json:"requestJSON"`
	ResponseText     string    `gorm:"type:text" json:"responseText"`
	ToolCallsJSON    string    `gorm:"type:text" json:"toolCallsJSON"`
	CreatedAt        time.Time `json:"createdAt"`
}

var (
	db   *gorm.DB
	dbMu sync.Mutex
)

func InitDB() {
	var err error
	db, err = gorm.Open(sqlite.New(sqlite.Config{
		DriverName: "sqlite",
		DSN:        DBPath,
	}), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
	})
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	if err := db.AutoMigrate(&Provider{}, &Prompt{}, &TestRun{}, &DecisionProvider{}); err != nil {
		log.Fatalf("migrate: %v", err)
	}
}

func NewID() string { return uuid.NewString() }
