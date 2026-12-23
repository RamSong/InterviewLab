# 提交说明（验收材料索引）

本仓库为 **InterviewLab** 实训项目成果。为方便验收人员直接定位，以下列出三类核心材料的具体路径。

## ① 项目源代码

| 路径 | 说明 |
| :--- | :--- |
| `apps/web/` | 前端 React + TypeScript 应用（工作台、面试间、评估报告、三套主题包、默认 / 专业模式、头像设置） |
| `apps/server/` | 后端 Fastify + WebSocket + SQLite 服务（REST `/api/v1`、ASR 中继、LLM / 决策 / 语音适配层、自动化测试 `apps/server/tests/`） |
| `packages/shared/` | 前后端共享的 Zod 校验契约与 TypeScript 类型定义 |
| `scripts/` | 开发联调（`dev.mjs`）、构建（`build.mjs`）、增量启动缓存（`build-stamp.mjs` / `start.mjs`）与发布打包（`package-linux.mjs`） |
| `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`eslint.config.mjs`、`.env.example` | 工作区配置、依赖锁、代码规范与环境变量模板 |

## ② 本地知识库资料

| 路径 | 说明 |
| :--- | :--- |
| `knowledge/index.json` | 知识库总清单（版本、面试官与策略文件索引、岗位列表） |
| `knowledge/interviewers.json` | 面试官角色定义、追问风格与语音配置 |
| `knowledge/strategies.json` | 面试策略、候选人级别与企业类型配置 |
| `knowledge/positions/java-backend.json` | Java 后端岗位（20 条知识、20 道分阶段面试题及评分要点） |
| `knowledge/positions/web-frontend.json` | Web 前端岗位（20 条知识、20 道分阶段面试题及评分要点） |
| `knowledge/positions/ai-algorithm.json` | AI / Python 算法岗位（20 条知识、20 道分阶段面试题及评分要点） |

> 知识库结构与维护规则见 [docs/KNOWLEDGE.md](KNOWLEDGE.md)。

## ③ 工程开发过程文档及相关材料

| 路径 | 说明 |
| :--- | :--- |
| `README.md` | 项目介绍、界面预览、快速开始、能力对照与文档入口 |
| `docs/ARCHITECTURE.md` | 系统架构、模块划分、前端结构与安全边界 |
| `docs/API.md` | REST `/api/v1` 与 WebSocket `/ws/v1/asr` 接口规范 |
| `docs/ENGINEERING.md` | 工程开发规范、统一命令、构建启动与配置约定 |
| `docs/THEMING.md` | 多主题包、默认 / 专业模式、头像与确认弹窗开发规范 |
| `docs/KNOWLEDGE.md` | 岗位知识库维护指南与校验规则 |
| `docs/CONTRIBUTING.md` | 团队协作规范、分支管理、提交流程与工具分支说明 |
| `docs/INTERVIEW_OPTIMIZATION.md` | 面试流程与交互优化记录 |
| `docs/images/` | README 界面预览截图（桌面端与手机端） |
| `AGENTS.md` | 项目开发约定与 AI 协作指南 |
| `.github/workflows/` | GitHub Actions 持续集成与自动构建部署工作流 |

> 配套独立工具分支（`tool-llm`、`tool-a-l`、`tool-asr`、`tool-manager`）与 `main` 无共同历史，不参与主项目合并，按需检出使用。

## 敏感信息自查说明

- `.env`、`data/`、`release/`、`node_modules/` 与本地参考资料目录均已在 `.gitignore` 中排除，仓库仅保留 `.env.example` 模板。
- 运行项目无需真实 API Key，未配置时自动启用浏览器语音、分阶段随机抽题与本地规则估分。
