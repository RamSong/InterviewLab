# InterviewLab 页面主题包开发标准

主题包只改变导航布局、页面信息层级与视觉呈现。六个内置主题共用面试、账号和数据逻辑。保留 InterviewLab 的功能名称、业务文案和操作流程。主题可使用原生控件、表格与自绘 SVG，无需引入第三方 UI 或图标库。新主题的设计稿应同时说明桌面导航、首页信息顺序、面试配置区、手机布局以及需要复用的页面。

| 参考主题 | 桌面外壳 | 首页 | 完整模拟和实时指导 |
| --- | --- | --- | --- |
| [极简工作台](../apps/web/src/themes/packages/studio-light/index.tsx) | 可折叠侧栏和面包屑 | 单栏入口、统计条和记录列表 | 默认配置表单，实时指导带反馈说明 |
| [暗夜指挥舱](../apps/web/src/themes/packages/obsidian-dark/index.tsx) | 顶部横向导航 | 12 栏看板、指标卡、时间轴与快捷入口 | 左侧岗位矩阵，右侧启动控制台 |
| [暖纸书卷](../apps/web/src/themes/packages/editorial-paper/index.tsx) | 两层报头和编号导航 | 左侧研习章节，右侧档案及评估记录 | 三章筹备单和底部确认栏 |
| [政务信创](../apps/web/src/themes/packages/xinchuang-gov/index.tsx) | 政务红顶栏、左侧分组导航和面包屑 | 三项统计、双栏面试入口、最近面试表格 | 分区表单，实时指导显示岗位能力权重 |
| [政企信创](../apps/web/src/themes/packages/xinchuang-ent/index.tsx) | 深蓝品牌栏、白底水平导航 | 三栏训练入口、浅色标题栏和交替行底色 | 左侧岗位与高级选项，右侧模式与启动 |
| [多强调色](../apps/web/src/themes/packages/multi-accent/index.tsx) | 可折叠侧栏和面包屑 | 暖白底色、蓝黄双强调色卡片入口 | 柔和蓝黄配色配置表单与气泡样式 |

## 启动与切换

1. [首屏脚本](../apps/web/index.html) 读取 `localStorage` 的 `interviewlab.theme`。旧值 `light`、`dark` 对应 `studio-light`、`obsidian-dark`，已删除的主题和未知值回退并写回 `studio-light`。脚本设置根元素的 `data-theme` 和 `data-scheme`，内联底色覆盖主题资源加载期间的空白窗口。
2. [前端入口](../apps/web/src/main.tsx) 加载公共样式和 [基础变量](../apps/web/src/themes/tokens.css)，调用 [loadActiveTheme](../apps/web/src/themes/registry.ts)。Vite 根据字面量动态导入拆分每个主题的 JS 和 CSS，只请求当前主题的包。首次加载仍需获取该包。若包缺失或 ID 不匹配，界面提供重试和恢复默认主题操作。
3. [App](../apps/web/src/App.tsx) 管理工作台数据、页面、会话恢复与提交，渲染 `theme.Shell`。外壳在主内容区调用一次 `ctx.renderPage()`。通过 `pages.Home`、`pages.Setup` 替换首页、完整模拟及实时指导配置。未提供时回退到公共页面。专项练习、知识中心、报告、档案、设置和面试现场使用共享页面。若要扩展可替换页面，在类型契约和 `renderPage()` 中同时添加插槽和默认实现。
4. [切换器](../apps/web/src/components/ThemeSwitcher.tsx) 调用 `switchTheme`。重复选择当前主题直接返回。切换时把 `{ page, practiceSub, reportId }` 存入 `sessionStorage` 的 `interviewlab.reload_nav`，保存主题 ID，更新根属性并执行 `window.location.reload()`。存储写入失败时保留当前界面并提示用户。
5. 新文档通过 `consumeReloadNav()` 一次性读取并删除快照。只恢复合法页面、专项子页和报告编号。当前面试沿用 `interviewlab.active` 和服务器会话恢复机制。表单草稿、筛选条件、预览开关和滚动位置不在快照中。禁止把密钥、简历、回答和音频写入主题存储。

> [!WARNING]
> 整页重载会释放麦克风、AudioWorklet、WebSocket 和播放资源。面试中切换前必须提示录音、播放会停止，未提交的回答可能丢失。取消时保持当前文档。已提交的轮次由服务端恢复，不能承诺录音跨刷新连续。

## 包目录和 TypeScript 契约

每个主题在 `apps/web/src/themes/packages/<id>/` 下提供 `index.tsx` 和 `theme.css`。入口文件只导入本包样式，默认导出满足 `ThemePackage` 的对象。允许在包内拆分视图，禁止跨主题包引用实现。

[types.ts](../apps/web/src/themes/types.ts) 是契约的唯一类型来源。

| 类型 | 必须提供的字段和含义 |
| --- | --- |
| `ThemeManifest` | 稳定 `id`、名称 `name`、短描述 `tagline`、`scheme`（light 或 dark）、`layout`（sidebar、topnav、masthead、frameset 或 portal）、`preview`（chrome、canvas、card、accent 色值及像素 radius）和返回 `Promise<{ default: ThemePackage }>` 的 `load()` |
| `ThemePackage` | 与清单一致的 `id`，接受 `{ ctx: ThemeRuntimeContext }` 的 `Shell`，可选的 `pages.Home` 和 `pages.Setup`。视图返回 `ReactNode` |
| `ThemeHomeProps` | `meta`、`profile`、`dashboard`、`session`、`navigate`、`onResume`、`onReport`、`onPractice`。数据刷新时允许 `dashboard` 为空 |
| `ThemeSetupProps` | `meta`、`profile`、`mode`、`busy`、`refresh`、`onStart`。启动按钮在 `busy` 时禁用 |
| `ThemeRuntimeContext` 页面状态 | `page`、`title`、`practiceSub`、`live`、`busy`、`error`、`mobile`、`small`、`preview`。`PageId` 包含导航目标及 `report`、`live` |
| `ThemeRuntimeContext` 数据 | `meta`、`profile`、`trainingProfile`、`settings`、`dashboard`、`session`。只读使用，设置只接收公开视图 |
| `ThemeRuntimeContext` 操作 | `navigate`、`setPracticeSub`、`openReport`、`togglePreview`、`clearError`、`refreshDashboard`、`resumeLive`、`renderPage`。恢复面试与新建面试分开处理 |

[headless.ts](../apps/web/src/themes/headless.ts) 提供可复用的业务逻辑。

- `useHomeModel(props)` 生成个人摘要、级别、总时长、指标、最近记录与首个薄弱项。空记录时展示引导，跨岗位统计保持一致。
- `useSetupController(props)` 管理内置及自定义岗位、弹窗、交互方式、问题模式、题库检测和回退、追问策略、级别、企业、面试官过滤与项目经历。页面通过 `start()` 提交统一请求，不自行拼接接口参数。
- [配置控件](../apps/web/src/pages/Setup.tsx) 提供 `PositionChoices`、`Interaction`、`QuestionChoices`、`StrategyChoices`、`AdvancedChoices`。若策略已经单独呈现，给高级选项传 `includeStrategy={false}`。自定义岗位弹窗由 `PositionChoices` 统一接入。

## 添加一个独立布局

1. 在 `ThemeId` 增加稳定的小写短横线 ID。新建同名包目录，入口 `import './theme.css'`。使用 `export default { id, Shell, pages: { Home, Setup } } satisfies ThemePackage`。从参考包复制接口用法，按设计重新组织页面。
2. 在 [注册表](../apps/web/src/themes/registry.ts) 增加清单，使用 `load: () => import('./packages/your-id')`。在首屏脚本同步登记明暗与底色。新布局类型同步扩展 `ThemeLayoutKind` 和切换器中的 SVG 预览。
3. 用 `:root[data-theme="your-id"]` 覆盖变量，结构类使用包专属前缀。保持表单焦点、危险操作、图表和选中态可辨识。不要向公共样式添加单个主题的结构规则。
4. 可复用 `WorkspaceFrame`，传入 `ctx`、`className`、桌面 `header` 和可选的 `sidebar`、`collapsed`。自建外壳应保留品牌返回、全部导航、会话恢复、错误提示、调试面板、忙碌状态、左下角切换器及面试全屏。手机分支以 `ctx.mobile` 为准，兼容真实窄屏和 390px 预览。抽屉关闭时不可聚焦，手机面试时隐藏底栏和悬浮入口。

## 发布前验证

- 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`。在构建产物中按包内容核对独立 JS 和 CSS。文件名可能只有入口名与哈希。浏览器网络面板应只出现当前主题包和公共资源。切换主题会重新请求页面及业务数据。
- 检查切换后首页、配置、报告与专项子页恢复，重复选择不刷新。核对 390px 预览、键盘导航、抽屉、底部安全区、短屏滚动和打印白底深字。装饰性顶栏使用 `no-print`。
- 业务组件不订阅主题。保持 [语音模块](../apps/web/src/lib/audio.ts) 和面试现场独立，不在主题包中创建录音、识别或播放实例。在测试会话中单独验证录音、合成、取消切换与确认重载后的已提交轮次恢复。

## 变量速查

| 用途 | CSS 自定义属性 |
| --- | --- |
| 页面、辅助底色、卡片、弱背景、悬停 | `--bg`、`--bg-canvas`、`--surface`、`--surface-subtle`、`--surface-hover` |
| 顶栏与遮罩 | `--topbar-bg`、`--backdrop-bg` |
| 侧栏宽度、底色、边界和内部分隔 | `--sidebar-width`、`--sidebar-bg`、`--sidebar-border`、`--sidebar-divider` |
| 侧栏文字由强到弱 | `--sidebar-text`、`--sidebar-text-secondary`、`--sidebar-text-muted`、`--sidebar-faint` |
| 侧栏悬停、选中背景及文字 | `--sidebar-hover`、`--sidebar-active-bg`、`--sidebar-active-text` |
| 边框 | `--border`、`--border-subtle`、`--border-strong`、`--border-width` |
| 卡片、轻阴影、弹层和对话框 | `--card-shadow`、`--shadow-xs`、`--shadow-sm`、`--shadow-popover`、`--shadow-modal` |
| 正文、标题、等宽字体 | `--font-sans`、`--font-heading`、`--font-mono` |
| 标题字号、字重、字距 | `--h1-size`、`--h1-weight`、`--h1-tracking` |
| 从小到大的圆角 | `--radius-xs`、`--radius-sm`、`--radius`、`--radius-lg` |
| 按钮、标签、分段控件及选项圆角 | `--btn-radius`、`--pill-radius`、`--seg-radius`、`--seg-btn-radius` |
| 桌面卡片内边距、顶栏高度 | `--card-padding`、`--topbar-height` |
| 主体文字由强到弱 | `--text`、`--text-secondary`、`--text-muted`、`--text-faint` |
| 主按钮底色、悬停与前景色 | `--ink-primary`、`--ink-primary-hover`、`--ink-inverse` |
| 成功、警告、错误与中性提示 | `--sem-green`、`--sem-amber`、`--sem-red`、`--sem-slate` |
| 危险操作边框及悬停底色 | `--danger-border`、`--danger-hover-bg` |
| 雷达图与趋势图填色、趋势线和节点 | `--chart-accent`、`--chart-line` |
