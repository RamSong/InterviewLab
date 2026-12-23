<div align="center">

<img src="docs/images/cloud-home.jpg" alt="InterviewLab 云会议室大厅" width="100%" />

# InterviewLab

**像开一场真实视频面试一样练习 —— 面向开发者的全栈 AI 模拟面试与能力成长系统**

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A526-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?style=flat-square&logo=fastify&logoColor=white)](https://fastify.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![pnpm](https://img.shields.io/badge/pnpm-12-F69220?style=flat-square&logo=pnpm&logoColor=white)](https://pnpm.io/)

[界面预览](#-界面预览) · [核心特性](#-核心特性) · [快速开始](#-快速开始) · [能力对照](#-云端与本地能力对照) · [技术栈](#-技术栈) · [文档](#-文档) · [工具分支](#-配套工具分支)

</div>

---

## 📖 简介

**InterviewLab** 围绕 **完整模拟**、**实时指导** 与 **专项练习** 三类场景，把大语言模型、结构化决策模型、实时语音（ASR / TTS）和本地知识库检索整合成一个开箱即用的面试训练台。

- **不配密钥也能用**：未配置云端服务时自动回退到浏览器语音、本地题库与规则估分。
- **默认与专业双模式**：默认「专业模式」展示全部底层能力；关闭后进入只有四张卡片的简洁默认模式。
- **三套主题，一份逻辑**：云会议室、极简工作台、政企信创共用同一套面试、语音与评估链路，按需懒加载。
- **高可拓展，高标准化**：题库，知识库均采用标准化格式加载，可方便拓展。API 接口同样统一，方便维护。

---

## 📸 界面预览

<table>
  <tr>
    <td width="50%" align="center"><b>实时指导 · 边答边改</b></td>
    <td width="50%" align="center"><b>完整模拟 · 语音转写与聊天</b></td>
  </tr>
  <tr>
    <td><img src="docs/images/cloud-coaching.png" alt="云会议室实时指导，右侧 AI 教练评分与诊断" width="100%" /></td>
    <td><img src="docs/images/cloud-simulation.png" alt="云会议室完整模拟，字幕下方聊天输入与语音转写" width="100%" /></td>
  </tr>
</table>

<table>
  <tr>
    <td width="58%" align="center"><b>极简工作台 · 桌面端</b></td>
    <td width="21%" align="center"><b>极简 · 手机</b></td>
    <td width="21%" align="center"><b>云会议室 · 手机</b></td>
  </tr>
  <tr>
    <td><img src="docs/images/studio-home.png" alt="极简工作台桌面端首页" width="100%" /></td>
    <td><img src="docs/images/mobile-studio.png" alt="极简工作台手机端" width="100%" /></td>
    <td><img src="docs/images/mobile-cloud.png" alt="云会议室手机端" width="100%" /></td>
  </tr>
</table>

---

## ✨ 核心特性

| 模块 | 说明 |
| :--- | :--- |
| **完整模拟** | 自我介绍 → 基础 → 原理 → 项目 → 场景 → 协作 → 反问的七环节流程，过程不显示评分，结束后统一生成多维报告。 |
| **实时指导** | 作答时本地自检（字数 / 逻辑 / 举例），提交后秒出快评，再补充详细诊断；支持修改重答与分差对比。 |
| **专项练习** | 薄弱项重练、随机刷题、项目深挖（AI 追问）、自由出题四种单点训练。 |
| **双出题引擎** | 题库模式按阶段智能选题（决策模型不可用时自动随机兜底）；AI 模式结合岗位与回答实时出题、动态追问。 |
| **语音交互** | 实时识别与自然语音播报，播报结束后再申请麦克风；标准模式语音转写可编辑，沉浸模式纯语音作答。 |
| **岗位与知识库** | 内置 Java 后端、Web 前端、AI 算法三岗（60 条知识 / 60 道题），支持自定义岗位与 AI 一键生成。 |
| **三套主题** | 云会议室（双画面视频会议）、极简工作台（可选多强调色）、政企信创（政务蓝分区工作台），启动时只加载当前主题。 |
| **默认 / 专业模式** | 专业模式默认开启；关闭后以「全真模拟、实时辅导、AI 定制模拟、专项突破」四卡片一键开练。 |
| **个性化** | 设置中可分别更换「我」与「面试官」头像（预设或上传，本地保存）；默认语音音色为千嶂。 |
| **会议控制** | 离开会议保留进度可从首页继续；结束会议可选择「强制结束不保存」或「以当前进度完成并分析」。 |

---

## 🚀 快速开始

**环境要求**：Node.js ≥ 26、pnpm 12（Windows 如禁用 PowerShell 脚本，请使用 `pnpm.cmd`）

```bash
git clone https://github.com/RamSong/InterviewLab.git
cd InterviewLab

pnpm install
cp .env.example .env     # 可选：不填密钥即可使用免配置模式

pnpm dev                 # 开发：前端 http://127.0.0.1:5173，后端热重载
```

```bash
pnpm start               # 生产：产物已最新则直接启动，否则自动构建，访问 http://127.0.0.1:3000
pnpm build               # 强制完整构建（类型检查 + 前端 + 服务端）
```

> `pnpm start` 会比对源码、依赖与产物的指纹，未变化时跳过构建，二次启动约一秒。

<details>
<summary><b>常用命令</b></summary>

| 命令 | 用途 |
| :--- | :--- |
| `pnpm lint` / `pnpm typecheck` | ESLint 检查与全仓 TypeScript 严格类型校验 |
| `pnpm test` | 43 项自动化测试，不依赖外部云凭据 |
| `pnpm test:live` | 使用 `.env` 真实凭据联调模型与语音（会产生服务费用） |
| `pnpm package:linux` | 生成不含源码、依赖与密钥的 `release/runtime` 独立运行目录 |

</details>

> **安全提示**：`.env`、`data/`、`release/`、`node_modules/` 均已被 `.gitignore` 排除。对外网开放时请启用 HTTPS，配置 `COOKIE_SECURE=true` 并让反向代理转发 WebSocket Upgrade。

---

## 🔌 云端与本地能力对照

各项服务独立判断配置状态，可混合使用，未配置时自动回退：

| 能力 | 已配置云端 | 未配置时 |
| :--- | :--- | :--- |
| **语音识别** | 腾讯云 / 阿里云 / 本地服务实时识别 | 浏览器 `SpeechRecognition` |
| **语音合成** | 腾讯云自然语音（默认千嶂）等 | 系统 `speechSynthesis` |
| **出题** | AI 实时生成 / 结构化决策模型 | 按 `early → mid → late` 阶段随机抽题 |
| **评分与追问** | 大语言模型 + 知识引用 | 本地检索 + 关键词 rubric 估分（界面标注来源） |
| **最终报告** | AI 综合点评 | 本地五维统计与薄弱题推荐 |

---

## 🛠 技术栈

| 层级 | 技术 |
| :--- | :--- |
| **前端** | React 19 · Vite 7 · TypeScript · Lucide · 原生 CSS 与自绘 SVG 图表（无重型 UI 框架） |
| **后端** | Node.js 26 · Fastify 5 · WebSocket · Zod · OpenAPI 3.1 |
| **存储** | `node:sqlite`（WAL）· 个人密钥 AES-256-GCM 加密 |
| **工程** | pnpm Workspace · ESLint · `node:test` · GitHub Actions |

```text
apps/web        前端：工作台、面试间、报告、主题包与默认/专业模式
apps/server     后端：REST API、ASR 中继、SQLite、LLM / 决策 / 语音引擎
packages/shared 前后端共享的 Zod 契约与类型
knowledge       岗位、知识、题库、面试官与策略
scripts         开发、构建、启动缓存与打包脚本
docs            架构、接口、工程、主题、知识库与协作文档
```

---

## 📚 文档

| 文档 | 内容 |
| :--- | :--- |
| [系统架构](docs/ARCHITECTURE.md) | 模块划分、数据流、前端结构与安全边界 |
| [接口规范](docs/API.md) | REST `/api/v1` 与 WebSocket `/ws/v1/asr` |
| [工程规范](docs/ENGINEERING.md) | 技术栈、统一命令、构建启动与配置约定 |
| [主题开发](docs/THEMING.md) | 三套主题、懒加载、专业 / 默认模式与头像 |
| [知识库维护](docs/KNOWLEDGE.md) | 岗位文件结构、阶段分类与校验规则 |
| [团队协作](docs/CONTRIBUTING.md) | 分支、提交流程、自动化检查与工具分支 |
| [提交说明](docs/SUBMISSION.md) | 验收材料索引（源代码、本地知识库与工程文档路径） |

### 📦 提交材料路径

| 编号 | 材料类别 | 仓库路径 |
| :--- | :--- | :--- |
| ① | **项目源代码** | `apps/web/`、`apps/server/`、`packages/shared/`、`scripts/` 及根目录配置文件（`package.json`、`pnpm-lock.yaml`、`.env.example` 等） |
| ② | **本地知识库资料** | `knowledge/`（含 `index.json`、`interviewers.json`、`strategies.json` 及 `positions/*.json`） |
| ③ | **工程开发过程文档及相关材料** | `docs/`（架构、接口、工程、主题、知识库、协作、优化记录与截图）、`AGENTS.md`、`.github/workflows/`、`README.md` |

---

## 🧰 配套工具分支

以下为**独立工具分支**，与 `main` 没有共同历史，**不参与主项目合并**，需要时直接 `git checkout` 使用：

| 分支 | 用途 |
| :--- | :--- |
| `tool-llm` | 大模型测试台（Go）：批量探测渠道 × 模型的连通性、首字 / 总耗时与 tok/s |
| `tool-a-l` | 腾讯云语音测试台（Tauri）：对比语音链路，看停说后多久听到回答 |
| `tool-asr` | 腾讯云 ASR 词表：按岗位整理的热词与替换表，让技术术语被听对 |
| `tool-manager` | 测试服务器部署管理器（Go）：收构建包、切换版本、启停项目，默认开机自启 |
