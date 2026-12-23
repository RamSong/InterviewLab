# InterviewLab 页面主题包开发标准

主题包只改变导航布局、页面信息层级与视觉呈现。内置三套差异化主题共用底层面试、语音、账号和评估数据逻辑。保留 InterviewLab 的功能名称、业务文案和操作流程。主题使用原生控件、表格、CSS 与 Lucide / 自绘 SVG，无需引入第三方 UI 库。

| 内置主题 | 桌面外壳 | 首页与配置页 | 面试现场（`Live`） |
| --- | --- | --- | --- |
| [云会议室](../apps/web/src/themes/packages/cloud-meeting/index.tsx) | 桌面居中窗口与左侧图标导航 | 双栏会议大厅（2×2 功能入口、简历编辑和近期记录）与双栏会议参数页 | 独立视频会议室：顶部信息/计时栏、左侧面试官、右侧面试者双画面（支持纯本地摄像头预览）、可折叠右侧栏（完整模拟默认收起、实时指导仅在宽屏默认展开）、底部经典会控栏 |
| [极简工作台](../apps/web/src/themes/packages/studio-light/index.tsx) | 可折叠侧栏和面包屑，内建「多强调色」即时切换开关 | 单栏入口、统计条和记录列表，默认配置表单；开启「多强调色」后即时切换为暖白蓝黄配色 | 共享极简对话 / 实时指导双栏界面（支持多强调色气泡覆写） |
| [政企信创](../apps/web/src/themes/packages/xinchuang/index.tsx) | 政务蓝顶栏、可折叠分组导航和面包屑 | 训练统计、面试入口、个人简历、近期记录和双栏配置表单 | 共享面试现场，使用蓝色顶栏和白色对话面板 |

## 启动与切换

1. [首屏脚本](../apps/web/index.html) 读取 `localStorage` 的 `interviewlab.theme` 与 `interviewlab.studioAccent`。旧值 `xinchuang-gov`、`xinchuang-ent` 自动迁移至 `xinchuang`，`multi-accent` 自动迁移至 `studio-light` 并开启 `interviewlab.studioAccent = "multi"`，其余未知或已移除值回退至 `studio-light`。脚本同步写入根元素 `data-theme`、`data-scheme`（以及 `studio-light` 下的 `data-accent`），并用内联底色避免加载闪白。
2. [前端入口](../apps/web/src/main.tsx) 加载公共样式和 [基础变量](../apps/web/src/themes/tokens.css)，调用 [loadActiveTheme](../apps/web/src/themes/registry.ts)。Vite 根据字面量动态导入拆分每个主题的 JS 和 CSS，只请求当前激活主题包。若包缺失或 ID 不匹配，界面提供重试和恢复默认主题操作。
3. [App](../apps/web/src/App.tsx) 管理工作台数据、页面、会话恢复与提交，渲染 `theme.Shell`。外壳在主内容区调用一次 `ctx.renderPage()`。主题包通过 `pages.Home`、`pages.Setup` 与 `pages.Live` 可选替换首页、面试配置页和面试现场，未提供时回退到公共实现。专项练习、知识中心、报告、档案与设置使用共享页面，并可通过主题 CSS 变量与选择器进行深度视觉定制。
4. [切换器](../apps/web/src/components/ThemeSwitcher.tsx) 调用 `switchTheme`。重复选择当前主题直接返回。切换大主题时把 `{ page, practiceSub, reportId }` 存入 `sessionStorage` 的 `interviewlab.reload_nav`，保存主题 ID，更新根属性并执行 `window.location.reload()`。而在 `studio-light` 内切换「多强调色」开关仅切换 `data-accent` 属性并持久化至 `localStorage`，不触发整页重载、不中断录音或播放。
5. 新文档通过 `consumeReloadNav()` 一次性读取并删除快照，仅恢复合法页面、专项子页和报告编号。当前面试沿用 `interviewlab.active` 和服务端会话恢复机制。禁止把密钥、简历、回答和音频写入主题存储。

> [!WARNING]
> 切换大主题触发的整页重载会释放麦克风、AudioWorklet、WebSocket 和播放资源。面试中切换前必须提示录音、播放会停止，未提交的回答可能丢失；取消时保持当前文档。

## 包目录和 TypeScript 契约

每个主题在 `apps/web/src/themes/packages/<id>/` 下提供 `index.tsx` 和 `theme.css`。入口文件只导入本包样式，默认导出满足 `ThemePackage` 的对象。允许在包内拆分视图，禁止跨主题包引用实现。

[types.ts](../apps/web/src/themes/types.ts) 是契约的唯一类型来源。

| 类型 | 必须提供的字段和含义 |
| --- | --- |
| `ThemeManifest` | 稳定 `id`（`cloud-meeting` / `studio-light` / `xinchuang`）、`name`、`tagline`、`scheme`、`layout`（`meeting` / `sidebar` / `intranet`）、`preview`（chrome、canvas、card、accent 色值及像素 radius）和返回 `Promise<{ default: ThemePackage }>` 的 `load()` |
| `ThemePackage` | 与清单一致的 `id`，接受 `{ ctx: ThemeRuntimeContext }` 的 `Shell`，以及可选的 `pages.Home`、`pages.Setup`、`pages.Live` |
| `ThemeHomeProps` | `meta`、`profile`、`dashboard`、`session`、`navigate`、`onResume`、`onReport`、`onPractice` |
| `ThemeSetupProps` | `meta`、`profile`、`mode`、`busy`、`refresh`、`onStart` |
| `ThemeLiveProps` | `session`、`meta`、`settings`、`candidateName?`、`onChange`、`onExit` |
| `ThemeRuntimeContext` | 页面状态、工作台只读数据与导航/恢复/刷新操作 |

## 无头逻辑复用

- [headless.ts](../apps/web/src/themes/headless.ts) 提供 `useHomeModel(props)` 与 `useSetupController(props)`，统一管理统计指标、岗位选择、弹窗、题库检测与创建面试参数。
- [Live.tsx](../apps/web/src/pages/Live.tsx) 导出 `useLiveController(props)` 及可复用子组件（`Timer`、`Turn`、`ExpressionCheck`、`CoachFeedback`）。所有自定义面试现场（如 `cloud-meeting`）必须复用 `useLiveController`，不得在主题包内另起录音、识别或 TTS 链路，保证语音和评估状态永远只有一份共享实现。本地摄像头预览仅限浏览器端 `<video>` 展示，严禁上传视频帧或音频流。

## 发布前验证

- 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与 `git diff --check`。
- 在构建产物 `apps/web/dist/assets/` 中核对三个主题包各自拆分出独立 JS/CSS chunk，确保运行时仅加载当前激活主题包。
- 核对三套主题的桌面端、390px 手机预览、打印样式以及面试中录音/播报/取消切换/重载恢复。
