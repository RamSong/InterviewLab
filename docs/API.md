# InterviewLab 接口

HTTP 入口为 `/api/v1`。`GET /api/v1/openapi.json` 提供 OpenAPI 3.1 路由清单和请求结构，详细业务类型在 `packages/shared/src/schemas.ts`。客户端先取 `GET /meta`，保留服务端设置的签名 `il_sid` Cookie，再并行读取其他业务数据。全部时间使用 ISO 8601 UTC。默认每个来源 IP 每分钟最多 180 次请求。

成功返回 `{success:true,data,requestId}`，失败返回 `{success:false,error:{code,message},requestId}`。错误包括 400 参数无效、403 非同源、404 无权限或记录不存在、409 重复版本、429 限流和 502 上游不可用。

|方法与路径|用途|
|---|---|
|GET `/health`|健康状态 `status=ok`，无需 Cookie|
|GET `/meta`|岗位、候选人、企业、面试官、策略|
|GET、PUT `/profile`|读取或保存完整个人档案|
|GET `/dashboard`、`/progress`|档案目标岗位统计，成长接口支持 `positionId`，趋势取最近 30 场|
|GET `/questions`、`/knowledge`|可按 `positionId` 和 `q` 筛选，题库支持 `type`|
|POST `/retrieve`|按 `query`、`preferredIds`、`positionId` 检索，`limit` 为 1 至 20|
|POST `/interviews`|必填 `mode` 与 `positionId`，练习用 `practice` 及 `questionId` 或 `freeQuestion`|
|GET `/interviews/{id}`|恢复会话，读取当前 `version`、`current` 与 `history`|
|POST `/interviews/{id}/answer`|提交 `version`、`answer`，重答传 `isRevision=true`|
|POST `/interviews/{id}/confirm-round`|实时指导确认，提交 `version`|
|POST `/interviews/{id}/finish`|提交 `version`，含待确认回答，至少作答一次。完成后返回 `reportId`|
|GET `/reports`、`/reports/{id}`|列表按新到旧，支持 `q`、`positionId`、`mode`。详情含逐题依据与汇总|
|GET、PUT `/settings`|读取与替换个人配置，掩码表示沿用个人值，空串清除。自定义地址发生变化时需重新输入密钥|
|POST `/settings/reset`|删除个人配置|
|POST `/settings/test-llm`、`/settings/llm-models`、`/settings/query-appid`|测试消息 `message`、模型列表、CAM 查询 `target`，均可附 `settings` 试用草稿|
|POST `/speech/asr`|`audioBase64` 和 `format`，支持 wav、pcm，最长 60 秒，编码后最多 3 MiB|
|POST `/speech/tts`|传 `text`，最多 1800 字符。依次播放返回的 `segments`，`audioBase64` 仅代表第一段。两个语音接口均接受 `settings`|

### 完整模拟面试

网页新建完整模拟时发送 `mode=simulation`、`practice=normal` 和 `flow=full`。省略 flow 的客户端及旧会话继续沿用原流程。实时指导与专项练习不进入以下环节。

| dialogue.phase | 界面与提交行为 |
| --- | --- |
| intro | 开场和自我介绍，current.index 为 0。通过 answer 提交，不计分。 |
| interview | 内置岗位依次考察基础、原理、项目、场景、协作。题库模式的主问题数量不超过岗位可用题数。追问不增加主问题序号。 |
| questions | 提交一次候选人反问，或提交“暂时没有问题”跳过。 |
| closing | current.question 展示答复和结束语。调用 finish 生成报告，不再接受 answer。 |

以 status 判断是否已归档。history 含开场和反问的问答，dialogue.scoredTurns 只统计已评价的回答。至少完成一次计分作答后可以提前 finish。开场和反问不写入报告轮次。配置模型时，自我介绍会作为面试背景发送给模型，反问也可能由模型回答。请勿输入敏感资料。

服务端没有放弃面试接口。网页的「强制结束不保存」只清除浏览器中的恢复状态，不调用 `finish`，也不生成报告。

### 作答与评估

`simulation` 提交后自动推进，结束前不返回分析。`coaching` 暂存 `pendingAnswer` 和 `coachAnalysis`，每次修订只保留最新稿及前一次分数。写入必须使用最近获取的版本，409 后重新读取会话。接口返回 `source` 与 `summarySource`，`llm` 表示已校验的模型结果，`rubric` 表示本地规则估分或汇总。

## 实时语音

`/ws/v1/asr` 使用同源 Cookie 和已保存的配置。收到 `ready` 后按实时速率发送单声道 16 kHz、16 位小端 PCM，每 200 ms 一帧 6400 字节。单帧最多 64 KiB，会话最长 5 分钟。客户端发送 `{"type":"end"}` 后继续等待。`partial` 或 `final` 中的 `text` 是当前完整文本，直接替换旧值。`final` 后关闭，`error` 包含安全提示。等待超过 15 秒或客户端退出时释放上游连接。


## 自定义岗位与问题模式

接口使用当前会话，内置岗位只读。编辑器的数据结构见岗位知识维护指南。

| 接口 | 用法 |
| --- | --- |
| `GET /api/v1/positions` | 返回内置和当前用户的岗位包，`builtin` 标明内置项。 |
| `POST /api/v1/positions` | 提交含 `position`、`knowledge`、`questions` 的新岗位包。 |
| `PUT /api/v1/positions/:id` | 整包更新，岗位 ID 保持不变。 |
| `DELETE /api/v1/positions/:id` | 删除个人岗位与题库，保留历史报告。 |
| `POST /api/v1/positions/generate` | 提交 `title` 和 `requirements`，生成后保存，返回 `bundle` 和 `elapsedMs`。 |
| `POST /api/v1/decision/probe` | 用合成输入探测决策服务，返回 `ok`、`message`、`latencyMs` 和可选 `modelLatencyMs`。 |

`POST /api/v1/interviews` 的 `questionMode` 默认 `bank`，由决策模型在阶段候选题中选题，服务不可用时随机抽取。`ai` 按用户背景和当前阶段生成，生成失败时使用题库。专项练习保留定向选题。设置中的 `debug.enabled` 控制调试信息，开启后面试返回可选 `debugMeta`。`decision` 支持个人地址、模型、密钥和超时，已保存的个人密钥按掩码返回。
