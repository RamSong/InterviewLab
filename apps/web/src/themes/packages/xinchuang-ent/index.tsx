import { WorkspaceFrame, primaryDestinations } from '../../../App'
import { navigation } from '../../../components/Icons'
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

function XinchuangEntShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const header = (
    <header className="xe-header no-print">
      <div className="xe-upper">
        <button className="xe-brand" onClick={() => ctx.navigate('home')} title="返回工作台">
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" fill="currentColor">
            <path d="M2 11h3v7H2zM7 7h3v14H7zM12.5 3h3v22h-3zM18 7h3v14h-3zM23 11h3v7h-3z" />
          </svg>
          InterviewLab
        </button>
        <div className="xe-account">
          <span>{ctx.profile.name}</span>
          <button onClick={() => ctx.navigate('profile')}>个人档案</button>
          <button onClick={() => ctx.navigate('settings')}>系统设置</button>
          <button onClick={ctx.togglePreview} title="切换手机版预览">
            手机版预览
          </button>
        </div>
      </div>
      <div className="xe-nav">
        <nav className="xe-tabs" aria-label="主导航">
          {primaryDestinations.map((id) => (
            <button
              className="xe-tab"
              key={id}
              aria-current={
                ctx.page === id || (id === 'records' && ctx.page === 'report') ? 'page' : undefined
              }
              onClick={() => ctx.navigate(id === ctx.session?.config.mode ? 'live' : id)}
            >
              {navigation[id].name}
            </button>
          ))}
        </nav>
        {ctx.session && (
          <button className="xe-link" onClick={ctx.resumeLive}>
            继续面试
          </button>
        )}
      </div>
    </header>
  )
  return <WorkspaceFrame ctx={ctx} className="xe-shell" header={header} />
}

const modules = [
  {
    id: 'simulation',
    path: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
    description: '专注回答面试问题，结束后查看多维评估报告。',
  },
  {
    id: 'coaching',
    path: 'M3 10v4M7 6v12M12 3v18M17 6v12M21 10v4',
    description: '每轮获得 AI 教练反馈，修改回答后可再次评估。',
  },
  {
    id: 'practice',
    path: 'M4 4h16v16H4zM8 9h8M8 14l2 2 5-5',
    description: '从目标岗位的题库选一道题，拆解知识点与评分要点。',
  },
] as const

function XinchuangEntHome(props: ThemeHomeProps) {
  const { profile, dashboard, navigate, onReport, onPractice } = props
  const { bio, stats, recent, weak } = useHomeModel(props)
  return (
    <div className="xe-container">
      <section className="xe-panel xe-overview">
        <div>
          <h1>准备好下一场面试了吗，{profile.name}？</h1>
          <p>{bio || '选择面试模式开始训练，下方汇总全部岗位的练习记录。'}</p>
          {props.session && (
            <button className="xe-link" onClick={props.onResume}>
              继续面试
            </button>
          )}
        </div>
        <div className="xe-metrics">
          {stats.map(([label, value]) => (
            <div key={label}>
              {label}
              <strong>{dashboard ? value : '—'}</strong>
            </div>
          ))}
        </div>
      </section>
      <div className="xe-triple">
        {modules.map(({ id, path, description }) => (
          <section className="xe-panel" key={id}>
            <h2 className="xe-panel-head">
              <span>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={path} />
                </svg>
                {navigation[id].name}
              </span>
            </h2>
            <div className="xe-panel-body">
              <p>{description}</p>
              <button
                className={id === 'simulation' ? 'btn btn-primary' : 'btn'}
                onClick={() => navigate(id)}
              >
                {id === 'practice' ? '全部专项' : `${navigation[id].name}面试`}
              </button>
            </div>
          </section>
        ))}
      </div>
      <div className="xe-split">
        <section className="xe-panel">
          <h2 className="xe-panel-head">
            最近面试
            <button className="xe-link" onClick={() => navigate('records')}>
              全部记录
            </button>
          </h2>
          {recent.length ? (
            <table className="xe-table" aria-label="最近面试">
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
                    <td>
                      {new Date(item.date).toLocaleString('zh-CN', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </td>
                    <td>{item.overallScore}</td>
                    <td>
                      <button className="xe-link" onClick={() => onReport(item.id)}>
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
        <section className="xe-panel">
          <h2 className="xe-panel-head">继续提升</h2>
          <div className="xe-panel-body">
            <strong>{weak ? '薄弱项训练' : '岗位知识与题库'}</strong>
            <p>{weak?.title ?? '浏览各岗位的核心知识与面试题，开始针对性练习。'}</p>
            {weak && (
              <button className="xe-link" onClick={() => onPractice(weak.positionId, weak.questionId)}>
                重练此题
              </button>
            )}
            <div className="xe-buttons">
              <button className="btn" onClick={() => navigate('knowledge')}>
                知识中心
              </button>
              <button className="btn" onClick={() => navigate('growth')}>
                能力成长
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

function XinchuangEntSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="xe-container">
      <header>
        <h1>{navigation[props.mode].name}</h1>
        <p>
          {c.coaching
            ? '作答时同步查看表达提示。每轮提交后可根据教练建议修改，确认后再进入下一轮。'
            : '面试中隐藏评分和提示，结束后统一查看完整评估报告。'}
        </p>
      </header>
      <div className="xe-setup-grid">
        <section className="xe-panel">
          <h2 className="xe-panel-head">岗位与参数设置</h2>
          <div className="xe-panel-body setup-options">
            <PositionChoices controller={c} />
            <AdvancedChoices controller={c} includeStrategy={false} />
          </div>
        </section>
        <section className="xe-panel xe-launch">
          <h2 className="xe-panel-head">
            模式与启动 <small>{c.position.shortName}</small>
          </h2>
          <div className="xe-panel-body">
            <details className="xe-weights" open={c.coaching}>
              <summary>岗位能力权重</summary>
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
            </details>
            <Interaction value={c.interaction} onSelect={c.setInteraction} />
            <QuestionChoices controller={c} />
            <StrategyChoices controller={c} />
            <button className="btn btn-primary btn-lg" disabled={props.busy} onClick={c.start}>
              {props.busy ? '正在创建…' : c.coaching ? '进入实时指导' : '开始完整模拟'}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

export default {
  id: 'xinchuang-ent',
  Shell: XinchuangEntShell,
  pages: { Home: XinchuangEntHome, Setup: XinchuangEntSetup },
} satisfies ThemePackage
