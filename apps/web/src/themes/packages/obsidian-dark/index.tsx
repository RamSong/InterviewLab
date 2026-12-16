import { ArrowRight, ArrowUpRight, Settings, UserRound } from 'lucide-react'
import { PreviewToggle, WorkspaceFrame, primaryDestinations } from '../../../App'
import { BrandMark, navigation } from '../../../components/Icons'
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

function ObsidianShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const level = ctx.meta.candidates.find((item) => item.id === ctx.profile.candidateId)?.name
  const header = (
    <header className="cmd-header no-print">
      <button className="cmd-brand" onClick={() => ctx.navigate('home')} title="返回工作台">
        <BrandMark /> InterviewLab {level && <small>{level}</small>}
      </button>
      <nav className="cmd-nav-track" aria-label="主导航">
        {primaryDestinations.map((id) => {
          const active = ctx.page === id || (ctx.page === 'report' && id === 'records')
          return (
            <button
              className="cmd-nav-pill"
              key={id}
              aria-current={active ? 'page' : undefined}
              onClick={() => ctx.navigate(id === ctx.session?.config.mode ? 'live' : id)}
            >
              {navigation[id].name}
            </button>
          )
        })}
      </nav>
      <div className="cmd-actions">
        {ctx.session && (
          <button className="btn btn-sm" title="继续面试" onClick={ctx.resumeLive}>
            <i className="status-dot" />
            <span>继续面试</span>
          </button>
        )}
        <button className="icon-btn" title="个人档案" onClick={() => ctx.navigate('profile')}>
          <UserRound className="icon" />
        </button>
        <button className="icon-btn" title="系统设置" onClick={() => ctx.navigate('settings')}>
          <Settings className="icon" />
        </button>
        <PreviewToggle ctx={ctx} />
      </div>
    </header>
  )
  return <WorkspaceFrame ctx={ctx} className="cmd-shell" header={header} />
}

function ObsidianHome(props: ThemeHomeProps) {
  const { navigate, profile, session, dashboard, onResume, onReport, onPractice } = props
  const { weak, bio, stats, recent } = useHomeModel(props)
  return (
    <div className="page-container cmd-bento">
      <section className="cmd-hero-panel">
        <h1>欢迎回来，{profile.name}</h1>
        <p>{bio || '选择面试模式，开始今天的训练。'}</p>
        {session && (
          <button className="btn" onClick={onResume}>
            继续{navigation[session.config.mode].name}
            <ArrowRight className="icon" />
          </button>
        )}
      </section>
      <section className="cmd-kpi-grid" aria-label="训练统计">
        {stats.map(([label, value]) => (
          <div className="cmd-kpi-box" key={label}>
            {label}
            <strong>{dashboard ? value : '—'}</strong>
          </div>
        ))}
      </section>
      <div className="cmd-deck-grid">
        {(['simulation', 'coaching'] as const).map((mode) => {
          const { icon: Icon, name } = navigation[mode]
          const simulation = mode === 'simulation'
          return (
            <button className="cmd-deck-card" key={mode} onClick={() => navigate(mode)}>
              <span className="cmd-deck-title">
                <Icon size={23} />
                {name}面试
              </span>
              <span>
                {simulation
                  ? '连续完成多轮问答，结束后统一查看评估报告。'
                  : '每轮获得表达建议和评分，修改回答后再次评估。'}
              </span>
              <span className="cmd-tags">
                {(simulation ? ['独立作答', '综合评估'] : ['逐轮反馈', '支持重答']).map((tag) => (
                  <span key={tag} className="pill">
                    {tag}
                  </span>
                ))}
              </span>
              <strong>
                配置并进入
                <ArrowRight size={17} />
              </strong>
            </button>
          )
        })}
      </div>
      <div className="cmd-split-row">
        <section className="card">
          <h2>
            近期面试时间轴
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('records')}>
              全部记录
              <ArrowUpRight className="icon" />
            </button>
          </h2>
          {recent.slice(0, 4).map((report) => (
            <button className="cmd-timeline-item" key={report.id} onClick={() => onReport(report.id)}>
              <span>
                {report.positionName}
                <small className="row-detail">
                  {navigation[report.config.mode].name} ·{' '}
                  {new Date(report.date).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
                </small>
              </span>
              <strong>{report.overallScore} 分</strong>
            </button>
          ))}
          {!recent.length && (
            <p className="empty-state">
              {dashboard ? '完成一场面试后，在这里查看评估报告。' : '正在加载记录…'}
            </p>
          )}
        </section>
        <section className="card">
          <h2>定向突破与训练矩阵</h2>
          <button
            className="flat-row bordered"
            onClick={() => (weak ? onPractice(weak.positionId, weak.questionId) : navigate('knowledge'))}
          >
            <span>
              {weak ? '薄弱项训练' : '浏览岗位题库'}
              <small className="row-detail">{weak?.title ?? '从知识点开始准备下一场面试'}</small>
            </span>
            <ArrowRight className="icon" />
          </button>
          <div className="cmd-quick-grid">
            {(['practice', 'knowledge', 'growth', 'profile'] as const).map((id) => {
              const { icon: Icon, name } = navigation[id]
              return (
                <button className="btn" key={id} onClick={() => navigate(id)}>
                  <Icon className="icon" />
                  {name}
                </button>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

function ObsidianSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="page-container cmd-setup-split">
      <section className="setup-options">
        <h1 className="page-h1">{navigation[props.mode].name}</h1>
        <p className="page-subtitle">
          {c.coaching ? '逐轮检查表达、调整回答，确认后进入下一轮。' : '完成整场面试后，统一查看反馈和评分。'}
        </p>
        <PositionChoices controller={c} />
        <AdvancedChoices controller={c} includeStrategy={false} />
      </section>
      <aside className="card cmd-launch-console">
        <h2>
          启动控制台 <small>{c.position.shortName}</small>
        </h2>
        <div className="cmd-weights" aria-label="岗位能力权重">
          {c.position.competencies.map((item) => (
            <div key={item.id}>
              <span>{item.name}</span>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${item.weight}%` }} />
              </div>
              {item.weight}%
            </div>
          ))}
        </div>
        <QuestionChoices controller={c} />
        <Interaction value={c.interaction} onSelect={c.setInteraction} />
        <StrategyChoices controller={c} />
        <button className="btn btn-primary btn-lg" disabled={props.busy} onClick={c.start}>
          {props.busy ? '正在创建…' : c.coaching ? '进入实时指导' : '开始完整模拟'}
          <ArrowRight className="icon" />
        </button>
      </aside>
    </div>
  )
}

export default {
  id: 'obsidian-dark',
  Shell: ObsidianShell,
  pages: { Home: ObsidianHome, Setup: ObsidianSetup },
} satisfies ThemePackage
