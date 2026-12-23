<div align="center">

# Model-Test · InterviewLab 定制测试台

**为 InterviewLab 项目定制的大模型测试台 —— 测模型通不通**

![Go](https://img.shields.io/badge/Go-1.23%2B-00ADD8?style=flat-square)
![Tailwind](https://img.shields.io/badge/Tailwind-v4-38BDF8?style=flat-square)
![daisyUI](https://img.shields.io/badge/daisyUI-v5-5B21B6?style=flat-square)
![SQLite](https://img.shields.io/badge/SQLite-pure%20Go-003B57?style=flat-square)

[快速开始](#快速开始) · [功能](#功能) · [数据存哪](#数据存哪) · [界面](#界面) · [构建](#构建) · [API](#api)

</div>

---

> **独立工具分支**：这个分支只放测试台本身，与 `main` 没有共同历史，**不参与主项目合并**。
> 需要它的时候直接 checkout 出来用，不要往 `main` 合。

这是我们为 **InterviewLab** 项目定制的大模型测试台，核心用途就一件事：**测模型通不通**。

配好接入点（Base URL + Key）之后，一条请求就能看出渠道连不连得上、协议对不对、返回正不正常；「请求测试」页按「渠道 × 模型 × 客户端」批量探测，直接给连通性结论、HTTP 状态、首字 / 总耗时与 tok/s。密钥与测试记录只落在本机 `data/model-test.db`，不碰任何云端。
## 快速开始

```powershell
# 1. 下载 model-test-windows-x64.exe（单文件，无需安装、无需 Node）

# 2. 启动
.\model-test-windows-x64.exe -addr 127.0.0.1:8866

# 3. 浏览器打开 http://127.0.0.1:8866
```

| 项 | 说明 |
| --- | --- |
| `-addr` | 监听地址，默认 `127.0.0.1:8866` |
| 数据 | 自动建在 exe 旁的 `data/model-test.db`，删掉即重置 |
| 静态页 | 已内置，**不需要**同级 `static/` 目录 |

**首次使用**：接入点 → ＋ 新建（名称 / 协议 / Base URL / Key）→ 测试页发消息，或请求测试页批量测连通性 → 结果点「详情」可做指纹检测。

Base URL 填法：OpenAI 兼容、Anthropic、Responses 都填 `https://host/v1`（程序自动拼端点）；Gemini 填 `https://host`。

## 功能

| 能力 | 说明 |
| --- | --- |
| **四种协议** | OpenAI 兼容 `/chat/completions`、Responses `/responses`、Anthropic `/messages`、Gemini `generateContent` |
| **测试模式** | 对话 / 流式 SSE / 发图 vision / 工具调用（自动 + 强制），自动归类 |
| **指标** | 连接延迟、首字延迟、总耗时、tok/s、prompt·completion·total tokens、chunk 数、思考首块、HTTP 状态，逐次实时显示并落库 |
| **请求测试** | 渠道 × 模型 × 客户端批量探测；顺序 / 并发、单条超时、NDJSON 实时进度 |
| **客户端伪装** | codex / claude_code / gemini_cli / dsh / cherry_studio / cursor，指纹取自实测抓包与官方源码；按协议注入 Header 与 body |
| **指纹检测** | 接 [Ikaleio/dubias](https://github.com/Ikaleio/dubias)，随机整数挑战 + 参考库排名，揭穿「宣称 A 实际路由到 B」；过程实时反馈 |
| **判断模型** | 独立板块，接蚂蚁数科 LingDT-Decision / System One（`POST {BaseURL}/systemone`）：单选 choice、判断 noul、打分 score、多选 multi-choice、信息抽取 extract、按序决策 DAG；自带供应商管理与表单 / JSON 双模式构建器，结果按类型渲染概率条与置信度 |
| **随机提问** | 请求测试默认每条请求从题库随机抽题，可一键关闭 |
| **题库** | 内置 11 道有推理含量的题，按标题补种，升级不覆盖用户改动 |
| **历史与统计** | 记录落库、可看请求体 / 响应 / 工具调用；按「接入点·模型·模式」聚合 |

## 数据存哪

左下角切换，**默认本机存储**。两种模式**请求都由本机后端代发**，区别只在数据存不存：

| | 本机存储（默认） | 临时会话 |
| --- | --- | --- |
| 接入点 / 密钥 / 提示词 / 历史 | 写进这台机器的 `data/model-test.db`，刷新、重启都还在 | 只在当前浏览器标签页的内存里，刷新即清空 |
| 请求由谁发 | 后端 | **仍是后端**（只转发，不写库） |
| 密钥落盘 | 是（本机） | 否，接入点随请求内联传给后端，用完即弃 |

临时会话下后端跳过所有写库操作（聊天 WebSocket、请求测试、指纹检测、判断模型都带 `ephemeral` 标记），前端自己在内存里攒历史与统计。鼠标悬停左下角两个按钮有完整说明。

## 界面

- **主题**：默认白色 `mt-light`，一键切暗色 `mt-dark`，记忆在 localStorage。配色原则——中性灰为主，蓝色只给「可交互 / 当前选中」，绿红黄只给状态。
- **左栏可收起**：桌面收成图标条；手机（<1024px）自动变抽屉。
- **手机适配**：聊天参数面板变底部抽屉，指标条压成一行横滑，表格横向滚动。
- **UI 库**：Tailwind CSS v4 + daisyUI v5；图标与插画全部手绘内联 SVG（含 `static/favicon.svg`）。

## 构建

<details>
<summary><b>Go 后端</b>（Go 1.23+，纯 Go SQLite，不需要 CGO / gcc）</summary>

```powershell
$env:GOPROXY = 'https://goproxy.cn,direct'   # 国内网络可选

go build -o model-test.exe .                                          # 开发
go build -buildvcs=false -trimpath -ldflags "-s -w" -o model-test-windows-x64.exe .   # 发布

# 交叉编译（macOS 换 GOOS=darwin）
$env:GOOS='linux'; $env:GOARCH='amd64'
go build -buildvcs=false -trimpath -ldflags "-s -w" -o model-test-linux-x64 .
```

`static/` 通过 `//go:embed` 编译进二进制，改完前端要重新 `go build`。
</details>

<details>
<summary><b>前端样式</b>（改 UI 才需要；产物已入库，运行不需要 Node）</summary>

```powershell
cd ui
npm install
npm run build     # → ../static/app.css（压缩）
npm run watch     # 开发时自动重建
```

主题与组件层在 `ui/input.css`，页面结构与逻辑在 `static/index.html`。
</details>

## 项目结构

```
model-test/
├── main.go          入口
├── server.go        REST API + WebSocket + 内嵌静态页
├── requestmode.go   请求测试：组合调度 + NDJSON 进度流
├── fingerprint.go   指纹检测（dubias lmfpd SDK）
├── decision.go      判断模型（LingDT-Decision 供应商 / 模型列表 / 判断请求）
├── adapters.go      四协议适配器（SSE 解析 + 指标采集）
├── agent.go         客户端伪装预设（声明原生协议）
├── store.go         GORM + SQLite 数据层
├── dial.go          连接延迟测量
├── paths.go         exe 旁 data/ 路径
├── static/          前端单页（index.html + app.css + favicon.svg，编译期嵌入）
├── ui/              样式源码（Tailwind v4 + daisyUI v5）
└── data/            model-test.db（密钥与记录，仅本地）
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET / POST / PUT / DELETE | `/api/providers` | 接入点增删改查 |
| GET / POST / DELETE | `/api/prompts` | 提示词库 |
| GET / POST | `/api/models` | 拉远端模型列表（POST 可内联接入点） |
| GET | `/api/history` | 最近 300 条记录 |
| GET | `/api/run?id=` | 单条记录详情 |
| GET | `/api/stats` | 聚合统计 |
| GET | `/api/agents` | 客户端伪装预设（含原生协议） |
| POST | `/api/request-mode` | 请求测试，NDJSON 流；`ephemeral` 时不落库 |
| POST | `/api/fingerprint` | 指纹检测，NDJSON 流 |
| GET / POST / PUT / DELETE | `/api/decision-providers` | 判断模型供应商（独立于普通接入点） |
| GET / POST | `/api/decision-models` | 拉判断模型供应商的模型列表 |
| POST | `/api/decision` | 判断请求：state + questions + options，转发到 `{BaseURL}/systemone` |
| WS | `/ws` | 单次测试（流式 / 非流式） |

## 依赖

`gorilla/websocket`（实时通道）、`gorm` + `modernc.org/sqlite`（数据层，纯 Go）、`Ikaleio/dubias` sdk（指纹检测，首次运行下载约 7.5MB 参考库到系统缓存目录）。
