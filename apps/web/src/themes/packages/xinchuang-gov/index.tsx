import { Breadcrumb, WorkspaceFrame } from '../../../App'
import { DebugOverlay } from '../../../components/DebugOverlay'
import { navigation, type Destination } from '../../../components/Icons'
import { ThemeSwitcher } from '../../../components/ThemeSwitcher'
import {
  AdvancedChoices,
  Interaction,
  PositionChoices,
  QuestionChoices,
  StrategyChoices,
} from '../../../pages/Setup'
import { useHomeModel, useSetupController } from '../../headless'
import type { ThemeHomeProps, ThemePackage, ThemeRuntimeContext, ThemeSetupProps } from '../../types'
import './theme.css'

const groups = [
  ['面试训练', ['home', 'simulation', 'coaching', 'practice']],
  ['知识与复盘', ['knowledge', 'records', 'growth']],
  ['账号与设置', ['profile', 'settings']],
] as const

const icons: Record<Destination, string> = {
  home: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  simulation: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
  coaching: 'M3 9v6M7 5v14M12 2v20M17 5v14M21 9v6',
  practice: 'M18 10a8 8 0 1 1-4-5M14 12a4 4 0 1 1-3-3M11 13l9-10M16 7V3M16 7h5',
  knowledge: 'M3 4q5-1 9 2 4-3 9-2v15q-5-1-9 2-4-3-9-2zM12 6v15',
  records: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h4',
  growth: 'M3 3v18h18M6 16l5-6 4 3 6-8M16 5h5v5',
  profile: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0z',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
}

function XinchuangGovShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  if (ctx.mobile || ctx.live) return <WorkspaceFrame ctx={ctx} className="xg-shell" header={null} />
  const level = ctx.meta.candidates.find((item) => item.id === ctx.profile.candidateId)?.name
  return (
    <div className="app-shell xg-shell xg-desktop">
      {ctx.settings.debug.enabled && <DebugOverlay page={ctx.title} session={null} />}
      <header className="xg-topbar no-print">
        <button className="xg-brand" title="返回工作台" onClick={() => ctx.navigate('home')}>
          <svg
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M3 11v6M8 7v14M14 3v22M20 7v14M25 11v6" />
          </svg>
          InterviewLab
        </button>
        <div className="xg-account">
          <span>
            {ctx.profile.name}
            {level && <small> · {level}</small>}
          </span>
          {ctx.session && <button onClick={ctx.resumeLive}>继续面试</button>}
          <button onClick={() => ctx.navigate('profile')}>个人档案</button>
          <button onClick={() => ctx.navigate('settings')}>系统设置</button>
          <button title="切换手机版预览" onClick={ctx.togglePreview}>
            手机版预览
          </button>
        </div>
      </header>
      <div className="xg-body">
        <aside className="xg-sidebar no-print">
          <nav aria-label="主导航">
            {groups.map(([title, ids]) => (
              <section className="xg-nav-group" key={title}>
                <h2>{title}</h2>
                {ids.map((id) => (
                  <button
                    key={id}
                    className="xg-nav-btn"
                    aria-current={
                      ctx.page === id || (id === 'records' && ctx.page === 'report') ? 'page' : undefined
                    }
                    onClick={() => ctx.navigate(id === ctx.session?.config.mode ? 'live' : id)}
                  >
                    <svg
                      width="17"
                      height="17"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path d={icons[id]} />
                    </svg>
                    {navigation[id].name}
                    {ctx.session?.config.mode === id && <small>进行中</small>}
                  </button>
                ))}
              </section>
            ))}
          </nav>
          <div className="xg-sidebar-foot">
            <ThemeSwitcher variant="sidebar" />
          </div>
        </aside>
        <div className="xg-main">
          <div className="xg-crumbbar no-print">
            当前位置：
            <Breadcrumb ctx={ctx} />
          </div>
          {ctx.error && (
            <div role="alert" className="workspace-error">
              {ctx.error}
              <button className="xg-link" onClick={ctx.clearError}>
                关闭提示
              </button>
            </div>
          )}
          <main aria-busy={ctx.busy} inert={ctx.busy}>
            {ctx.renderPage()}
          </main>
        </div>
      </div>
    </div>
  )
}

function XinchuangGovHome(props: ThemeHomeProps) {
  const { profile, dashboard, session, navigate, onResume, onPractice, onReport } = props
  const { bio, stats, recent, weak } = useHomeModel(props)
  return (
    <div className="xg-page">
      <div className="xg-welcome">
        <div>
          <h1>准备好下一场面试了吗，{profile.name}？</h1>
          <p>{bio || '选择面试模式开始训练，下方汇总全部岗位的练习记录。'}</p>
        </div>
        {session && (
          <button className="btn btn-primary" onClick={onResume}>
            继续面试
          </button>
        )}
      </div>
      <div className="xg-stat-grid">
        {stats.map(([name, value]) => (
          <div key={name}>
            {name}
            <strong>{dashboard ? value : '—'}</strong>
          </div>
        ))}
      </div>
      <div className="xg-mode-grid">
        {(['simulation', 'coaching'] as const).map((mode) => (
          <section key={mode} className="xg-panel">
            <header className="xg-heading">
              <h2 className="xg-section-title">{navigation[mode].name}面试</h2>
            </header>
            <div className="xg-inner">
              <p>
                {mode === 'simulation'
                  ? '专注回答面试问题，结束后查看多维评估报告。'
                  : '每轮获得 AI 教练反馈，修改回答后可再次评估。'}
              </p>
              <button
                className={mode === 'simulation' ? 'btn btn-primary' : 'btn'}
                onClick={() => navigate(mode)}
              >
                {navigation[mode].name}
              </button>
            </div>
          </section>
        ))}
      </div>
      <div className="xg-bottom-grid">
        <section className="xg-panel">
          <header className="xg-heading">
            <h2 className="xg-section-title">最近面试</h2>
            <button className="xg-link" onClick={() => navigate('records')}>
              全部记录
            </button>
          </header>
          {recent.length ? (
            <table className="xg-table" aria-label="最近面试">
              <thead>
                <tr>
                  <th>面试岗位</th>
                  <th>面试模式</th>
                  <th>面试时间</th>
                  <th>评分</th>
                  <th>报告</th>
                </tr>
              </thead>
              <tbody>
                {recent.slice(0, 4).map((item) => (
                  <tr key={item.id}>
                    <td>{item.positionName}</td>
                    <td>{navigation[item.config.mode].name}</td>
                    <td>{new Date(item.date).toLocaleDateString('zh-CN')}</td>
                    <td>{item.overallScore}</td>
                    <td>
                      <button className="xg-link" onClick={() => onReport(item.id)}>
                        查看
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="empty-state">
              {dashboard ? '完成面试后，可在这里查看评估报告。' : '正在加载…'}
            </div>
          )}
        </section>
        <section className="xg-panel">
          <header className="xg-heading">
            <h2 className="xg-section-title">继续提升</h2>
          </header>
          <div className="xg-inner">
            <strong>{weak ? '薄弱项训练' : '岗位知识与题库'}</strong>
            <p>{weak?.title ?? '浏览各岗位的核心知识与面试题，开始针对性练习。'}</p>
            {weak && (
              <button className="xg-link" onClick={() => onPractice(weak.positionId, weak.questionId)}>
                重练此题
              </button>
            )}
            <div className="xg-actions">
              <button className="btn" onClick={() => navigate('practice')}>
                专项练习
              </button>
              <button className="btn" onClick={() => navigate('knowledge')}>
                知识中心
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

function XinchuangGovSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="xg-page">
      <h1>{navigation[props.mode].name}</h1>
      <p>
        {c.coaching
          ? '作答时同步查看表达提示。每轮提交后可根据教练建议修改，确认后再进入下一轮。'
          : '面试中隐藏评分和提示，结束后统一查看完整评估报告。'}
      </p>
      <div className={`xg-setup-grid${c.coaching ? ' coaching' : ''}`}>
        <section className="xg-panel xg-setup-panel setup-options">
          <PositionChoices controller={c} />
          <Interaction value={c.interaction} onSelect={c.setInteraction} />
          <QuestionChoices controller={c} />
          {c.coaching && <StrategyChoices controller={c} />}
          <AdvancedChoices controller={c} />
          <div className="setup-footer">
            <strong>{c.position.name}</strong>
            <button className="btn btn-primary btn-lg" onClick={c.start} disabled={props.busy}>
              {props.busy ? '正在创建…' : c.coaching ? '进入实时指导' : '开始完整模拟'}
            </button>
          </div>
        </section>
        {c.coaching && (
          <aside className="xg-panel">
            <header className="xg-heading">
              <h2 className="xg-section-title">岗位能力权重</h2>
              {c.position.shortName}
            </header>
            <div className="xg-inner">
              {c.position.competencies.map((item) => (
                <div key={item.id} className="meter-row">
                  <div className="meter-head">
                    {item.name}
                    <span>{item.weight}%</span>
                  </div>
                  <div className="meter-track">
                    <div className="meter-fill" style={{ width: `${item.weight}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

export default {
  id: 'xinchuang-gov',
  Shell: XinchuangGovShell,
  pages: { Home: XinchuangGovHome, Setup: XinchuangGovSetup },
} satisfies ThemePackage
