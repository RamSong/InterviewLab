# InterviewLab 岗位知识维护指南

每个岗位独立维护自身的知识和问答。即使考察相同概念，也要根据实际工作场景分别编写问题、追问、评分依据和示例。比如 Java 的 TCP 题考察服务端队列，Web 的 TCP 题考察浏览器建连与资源加载。

## 文件分工

| 相对于 knowledge 的路径 | 内容 |
| --- | --- |
| `index.json` | 总清单。记录标题、版本、面试官和策略文件路径，以及按显示顺序排列的岗位列表。 |
| `interviewers.json` | 面试官角色、风格与语音配置。可选的 `positionIds` 缺省或为空数组时适用于全部岗位。 |
| `strategies.json` | 面试策略、候选人级别和企业类型。现有策略的选题和追问规则由面试服务执行。 |
| `positions/java-backend.json` | Java 后端，20 条知识、20 道题。 |
| `positions/web-frontend.json` | Web 前端，20 条知识、20 道题。 |
| `positions/ai-algorithm.json` | AI / Python 算法，20 条知识、20 道题。 |

内置 3 个岗位、60 条知识、60 道题。每个岗位按 L1 至 L5 排列，分别有 2、5、7、5、1 道题。题库顺序方便专项练习，完整面试仍按阶段与策略选题。没有公共题库。修改现有岗位时只编辑对应的一个文件。

## 新增岗位

1. 新建 `positions/<id>.json`，写入 `position`、`knowledge` 和 `questions`。参考现有文件的字段，使用独立的知识和题目 ID。准备技术、项目深挖和行为题以支持各类练习。
2. 在 `index.json` 的 `positions` 数组里登记一项，如 `{ "id": "example", "title": "示例岗位", "file": "positions/example.json", "enabled": true }`。文件路径相对知识目录，标题用于清单，界面显示 `position.name`。`enabled` 默认为 true。

运行 `pnpm test` 并重启服务加载修改。`pnpm package:linux` 会复制整个知识目录，目录里只放可发布的内容。用户配置、密钥、真实问答和数据库请放在目录外。

## 编写与校验

- `position` 保存岗位名称、技术栈、能力项和项目模板。岗位 ID 必须与清单一致且唯一，能力权重合计 100。至少启用一个岗位，每个启用岗位需有可用面试官。限制角色时，`positionIds` 只能引用已登记的岗位。
- `knowledge` 每条记录包含领域、标题、关键词、摘要、要点、来源、版本。教学案例应标明示例性质。
- `phase` 为 `early`（前期基础）、`mid`（中期进阶）或 `late`（后期综合），缺省为 `mid`。`stage` 描述具体考察主题，`difficulty` 是 1–5 的难度。常规面试按前、中、后、后推进，优先选择项目与协作作为最后两题。自定义岗位通过面试设置的“其他”维护，按当前用户存入 SQLite。
- `questions` 包含题干、阶段、难度、题型、评分项、误区、追问和三档回答。每题的 `rubric` 权重合计 100。`knowledgeIds` 至少关联一条本文件的知识，`competencyId` 必须属于本岗位。无需手写 `positionIds` 或 `competencyByPosition`，导入时自动补齐。
- 知识和题目的 ID 在所有启用岗位中保持唯一。已上线的 ID 应保持稳定。旧版本公共题在薄弱题复习时按岗位映射到新题，原报告不改写。

## 加载和检索

启动时按清单读取文件，完成结构、路径、权重和引用校验后，在事务内刷新 SQLite 知识表。保留用户资料、会话快照和报告。

`GET /api/v1/questions`、`GET /api/v1/knowledge` 和 `POST /api/v1/retrieve` 指定 `positionId` 时只查询该岗位，省略时查询全部启用岗位。检索按题目关联、关键词、领域和标题计算匹配度，默认返回前三条正分结果。面试按所选岗位取题及检索，模型不可用时界面标明规则估分。
