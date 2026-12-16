<div align="center">

# InterviewLab

**面向开发者的全栈 AI 模拟面试与能力成长系统**

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A526.0-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?style=flat-square&logo=fastify&logoColor=white)](https://fastify.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![pnpm](https://img.shields.io/badge/pnpm-12.x-F69220?style=flat-square&logo=pnpm&logoColor=white)](https://pnpm.io/)

[核心特性](#-核心特性) · [界面预览](#-界面预览) · [免配置与云端能力](#-免配置与云端能力对照) · [技术架构](#-技术栈) · [快速开始](#-快速开始) · [文档导航](#-开发文档)

</div>

---

## 📖 项目简介

**InterviewLab** 是一套开箱即用的企业级 AI 模拟面试与个人能力提升工作台。系统围绕 **「完整模拟」** 与 **「实时指导」** 两大核心训练场景构建，集成大语言模型、结构化决策模型、腾讯云实时语音识别（ASR）/ 超自然语音合成（TTS）以及本地知识库检索（RAG），同时支持**零云端凭据的免配置本地回退模式**与**个人密钥加密托管**。

---

## 📸 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <strong>实时指导 · 双栏教练工作台</strong>
    </td>
    <td width="50%" align="center">
      <strong>能力成长 · 多维评估与趋势追踪</strong>
    </td>
  </tr>
  <tr>
    <td>
      <img src="docs/images/coaching.png" alt="实时指导双栏界面" width="100%" />
    </td>
    <td>
      <img src="docs/images/growth.png" alt="能力成长与趋势分析界面" width="100%" />
    </td>
  </tr>
</table>

---

## ✨ 核心特性

| 模块 | 能力说明 | 亮点与工程细节 |
| :--- | :--- | :--- |
| **双模式面试** | **完整模拟** & **实时指导** | 完整模拟隐藏过程评分还原高压场景；实时指导作答时本地实时自检（字数/逻辑/举例），提交后支持逐轮修改重答与分差对比。 |
| **双交互体验** | **标准模式** & **沉浸模式** | 标准模式支持文字与半实时语音面板互通；沉浸模式桌面端左控右常显字幕、390px 移动端自适应上下排布。 |
| **双出题引擎** | **AI 模式** & **题库模式** | AI 模式结合面试阶段与个人背景实时定制出题；题库模式接入阿里云 `decision-model` 智能选题，不可用时按初/中/后期自动随机兜底。 |
| **岗位与题库** | **内置三岗** + **自定义岗位** | 内置 Java 后端、Web 前端、AI 算法（共 30 题 / 30 条知识）；支持可视化/JSON 编辑与一键 AI 生成新岗位及三阶段题库。 |
| **多套主题** | **极简浅/深色** + **信创主题** | 内置多套主题包与主题切换器，支持桌面折叠侧栏、手机端底部导航与 390px 预览。 |
| **调试模式** | **零损耗性能监控 HUD** | 设置中一键开启，实时叠加半透明悬浮面板，监控 API 往返、LLM 生成、决策置信度、TTS 合成与 ASR 流式推流帧耗时。 |

---

## 🔌 免配置与云端能力对照

各项服务**独立判断配置状态**，未填写云端密钥时自动启用本地回退能力，支持与云端服务混合使用：

| 功能模块 | 已配置云端服务 | 未配置时（本地 / 浏览器回退） | 性能与隔离说明 |
| :--- | :--- | :--- | :--- |
| **语音识别（ASR）** | 腾讯云实时流式识别（60ms PCM） | 浏览器内置 `SpeechRecognition` | `browser-speech.ts` 独立按需加载（gzip ~1.66 KB） |
| **语音合成（TTS）** | 腾讯云 24kHz 超自然语音（首句预合成） | 浏览器及系统内置 `speechSynthesis` | 支持系统设置独立切换并调整语速、音量与发音人 |
| **面试出题** | AI 实时生成 / 阿里云结构化决策模型 | 岗位题库按 `early → mid → late` 随机抽题 | 决策接口超时（默认 2.5s）自动无缝降级 |
| **回答评分与追问** | 核心大语言模型 + 知识引用 | 本地 `local-rag.ts` 检索 + 关键词 rubric 估分 | 仅在无模型或调用失败时初始化，界面明确标注估分来源 |
| **最终报告** | AI 综合点评与改进建议 | 本地五维统计汇总与薄弱题推荐 | 历史报告与个人设置通过签名 Cookie 与 AES-256-GCM 隔离 |

---

## 🛠 技术栈

| 层级 | 核心技术 | 说明 |
| :--- | :--- | :--- |
| **前端** | React 19 · Vite 7 · TypeScript · Lucide · 自研 SVG 图表 | 零重型 UI 框架依赖，AudioWorklet 60ms 低延迟采集 |
| **后端** | Node.js 26 · Fastify 5 · `@fastify/websocket` · Zod · Undici | 同源托管前端静态资源，HTTP 长连接池复用，OpenAPI 3.1 自动生成 |
| **存储** | `node:sqlite`（WAL 模式） | 单文件零外部数据库依赖，个人密钥 `AES-256-GCM` 加密落盘 |
| **工程化** | pnpm Workspace · ESLint · TypeScript Strict · `node:test` | 26 项自动化测试覆盖核心流程、安全边界与语音协议 |

---

## 🚀 快速开始

### 1. 环境要求
- **Node.js** `>= 26.0.0`
- **pnpm** `12.x`（Windows 若禁用 PowerShell 脚本，请使用 `pnpm.cmd`）

### 2. 安装与启动

```bash
# 1. 安装依赖
pnpm install

# 2. 复制环境变量模板（不填密钥也可直接用免配置模式启动）
cp .env.example .env

# 3. 启动开发环境（前端 http://127.0.0.1:5173 + 后端热重载）
pnpm dev
```

### 3. 构建与生产运行

```bash
# 类型检查 + 全栈构建
pnpm build

# 启动生产服务（默认访问 http://127.0.0.1:3000）
pnpm start
```

---

## 📁 项目结构

| 目录 / 文件 | 职责说明 |
| :--- | :--- |
| `apps/web` | 前端 React 应用（工作台、面试配置、实时/沉浸面试间、报告与能力成长、主题系统） |
| `apps/server` | 后端 Fastify 服务（REST API、WebSocket ASR 中继、SQLite 存储、LLM/决策/语音引擎） |
| `packages/shared` | 前后端共享 Zod 契约与 TypeScript 类型定义 |
| `knowledge` | `index.json` 总清单、面试官角色、策略与按岗位自包含的知识/分阶段题库（`positions/*.json`） |
| `scripts` | 开发联调（`dev.mjs`）、构建（`build.mjs`）与独立运行包打包脚本（`package-linux.mjs`） |
| `docs` | 系统架构、工程规范、API 文档、知识库维护指南与主题开发文档 |

---

## 📜 常用命令与部署

| 命令 | 用途 |
| :--- | :--- |
| `pnpm lint` / `pnpm typecheck` | ESLint 代码规范检查与全仓 TypeScript 严格类型校验 |
| `pnpm test` | 运行 26 项自动化单元测试（不依赖外部云凭据） |
| `pnpm test:live` | 使用 `.env` 真实凭据运行腾讯云语音与大模型全链路联调测试 |
| `pnpm package:linux` | 生成干净的 `release/runtime` 独立运行目录（不含源码、依赖与密钥） |

> **安全提示**：`.env`、`data/`、`release/`、`node_modules/` 与本地参考资料目录均已在 `.gitignore` 中排除。对外网开放部署时请启用 HTTPS 并配置 `COOKIE_SECURE=true` 与反向代理 WebSocket Upgrade 转发。

---

## 📚 开发文档

| 文档 | 内容 |
| :--- | :--- |
| [系统架构设计](docs/ARCHITECTURE.md) | 前后端模块划分、数据流与安全边界 |
| [API 接口规范](docs/API.md) | REST `/api/v1` 与 WebSocket `/ws/v1/asr` 接口定义 |
| [工程开发规范](docs/ENGINEERING.md) | 代码风格、测试规范与工程约定 |
| [岗位知识维护指南](docs/KNOWLEDGE.md) | 自包含岗位文件结构、三阶段分类与校验规则 |
| [主题开发指南](docs/THEMING.md) | 主题 Token 与多套视觉包扩展方式 |
| [团队协作规范](docs/CONTRIBUTING.md) | 分支管理、提交流程与代码审查要求 |
