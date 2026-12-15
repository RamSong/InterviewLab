# InterviewLab

**AI 模拟面试与能力提升系统**

## 项目介绍

InterviewLab 是一款面向求职者的 AI 模拟面试与能力提升软件。

通过真实面试模拟、动态提问、语音交互、专业知识检索、多维度评价和个性化反馈，帮助用户发现能力不足并持续提升面试表现。

## 核心功能

- 完整模拟面试。
- 实时面试指导。
- AI 面试官及动态追问。
- 专业岗位知识库与题库。
- 实时语音识别与语音合成。
- 多维度面试评价。
- 面试报告及改进建议。
- 历史记录与能力成长分析。

## 技术栈

- React
- TypeScript
- Vite
- Fastify
- Node.js
- SQLite
- pnpm Workspace

## 开发环境

- Node.js 26.13.0
- pnpm，具体版本以 package.json 为准
- Windows x64 或 Linux x64

## 快速开始

安装依赖：

`pnpm install`

> 已有 `.env` 时直接使用。首次部署可将 `.env.example` 复制到运行目录的 `.env`，按需填写接口配置。进程环境变量优先。Windows 若禁用 PowerShell 脚本，请使用 `pnpm.cmd`。

启动开发环境：

`pnpm dev` 启动开发前端 http://127.0.0.1:5173 和后端。开发代理会转发 API 和 WebSocket。

构建应用：

`pnpm build`

运行应用：

`pnpm start`

默认访问地址：

[http://127.0.0.1:3000](http://127.0.0.1:3000)

## 项目结构


| 目录        | 说明     |
| --------- | ------ |
| apps      | 前后端应用  |
| packages  | 公共模块   |
| knowledge | 知识资产   |
| scripts   | 工程辅助脚本 |
| docs      | 项目文档   |


## 开发文档

- [系统架构](docs/ARCHITECTURE.md)
- [工程开发规范](docs/ENGINEERING.md)
- [API 接口规范](docs/API.md)
- [知识资产规范](docs/KNOWLEDGE.md)
- [团队协作规范](docs/CONTRIBUTING.md)

## 服务配置

- `LLM_BASE_URL` 需包含网关要求的前缀，例如 `/v1`。填写 `LLM_MODEL` 和相应 `LLM_API_KEY`。默认 Chat Completions，可用 `LLM_API=responses` 切换。兼容 `INTERVIEWLAB_LLM_` 前缀和 `TENCENTCLOUD_` 凭据别名。
- 填写 `TENCENT_SECRET_ID` 和 `TENCENT_SECRET_KEY` 即可调用语音服务。默认地域 `ap-beijing`，默认音色 101001。实时识别按需从 CAM 查询 AppID，子账号没有查询权限时可填写 `TENCENT_APP_ID`。需开通并授权相应产品，按服务商规则计费。
- 侧栏「模型与语音设置」可单独保存个人模型、腾讯云凭据和各项语音参数。语音优先使用对应服务的独立凭据，其次是个人腾讯云配置，最后是服务器默认配置。独立配置缺项会报错。切换到自定义模型时需自行提供密钥。恢复默认会删除个人服务配置，保留面试记录。
- 模型不可用时会明确标识规则估分。麦克风要求本机回环地址或 HTTPS 和浏览器授权。浏览器语音服务的可用性与隐私规则取决于浏览器。腾讯云链路仅转发音频，SQLite 保存回答文字。配置的模型将收到面试上下文和项目描述，请留意敏感信息。

## 部署与验证

`pnpm lint`、`pnpm typecheck`、`pnpm test` 不需要云凭据。`pnpm test:live` 使用本机配置与合成测试语音，会调用真实服务并产生用量。`pnpm build` 后执行 `pnpm package:linux`，将 `release/runtime` 目录内容交给 Manager。运行目录需保留独立的 `.env`、`data`、`uploads`、`recordings`，使用 Node 26 和 `pnpm start`。发布包无需安装应用依赖。反代请保留 Host 并转发 WebSocket Upgrade。

默认仅监听本机。当前按浏览器签名 Cookie 隔离用户，清除 Cookie 后无法通过页面找回原身份，不支持跨设备账号登录。对外开放前请配置 HTTPS、`COOKIE_SECURE=true`、访问认证和调用配额，防止访客消耗服务器云额度。未填写 `SESSION_SECRET` 时自动创建 `data/.settings.key`。备份数据库时须同时保留该密钥或原 `SESSION_SECRET`，更换密钥会使会话及个人配置失效。
