import { ArrowRight } from 'lucide-react'
import { PreviewToggle, WorkspaceFrame, primaryDestinations } from '../../../App'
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

const chapters = ['壹', '贰', '叁', '肆', '伍', '陆', '柒']
function EditorialShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const header = (
    <header className="ed-masthead no-print">
      <div className="ed-title-row">
        <button className="ed-title" onClick={() => ctx.navigate('home')}>
          InterviewLab
        </button>
        <span>技术面试研习与评估手札</span>
        <div className="ed-tools">
          {ctx.session && <button onClick={ctx.resumeLive}>继续面试</button>}
          <button onClick={() => ctx.navigate('profile')}>个人档案</button>
          <button onClick={() => ctx.navigate('settings')}>系统设置</button>
          <PreviewToggle ctx={ctx} />
        </div>
      </div>
      <nav className="ed-chapter-ribbon" aria-label="主导航">
        {primaryDestinations.map((id, index) => (
          <button
            key={id}
            aria-current={ctx.page === id || (id === 'records' && ctx.page === 'report') ? 'page' : undefined}
            onClick={() => ctx.navigate(id === ctx.session?.config.mode ? 'live' : id)}
          >
            <span>{chapters[index]} · </span>
            {id === 'home' ? '首页总览' : id === 'knowledge' ? '知识文库' : navigation[id].name}
          </button>
        ))}
      </nav>
    </header>
  )
  return <WorkspaceFrame ctx={ctx} className="ed-shell" header={header} />
}

function EditorialHome(props: ThemeHomeProps) {
  const { profile, navigate, dashboard, session, onResume, onReport, onPractice } = props
  const { weak, recent, bio, stats } = useHomeModel(props)
  return (
    <div className="page-container ed-folio">
      <header className="ed-lead">
        <h1>{profile.name}，今天想练习什么？</h1>
        <p>{bio || '选择一项训练，记录每一次面试的收获。'}</p>
      </header>
      <div className="ed-spread">
        <section aria-label="面试研习">
          {session && (
            <button className="flat-row bordered" onClick={onResume}>
              继续上一次{navigation[session.config.mode].name}
              <ArrowRight className="icon" />
            </button>
          )}
          {(['simulation', 'coaching', 'practice'] as const).map((id, index) => (
            <article className="ed-chapter-card" key={id}>
              <span aria-hidden="true">0{index + 1}</span>
              <div>
                <h2>{id === 'practice' ? '专项研习与薄弱项攻克' : `${navigation[id].name}面试`}</h2>
                <p>
                  {id === 'simulation'
                    ? '独立完成一场连贯的问答。结束后，对照评估报告回看每道题的思路。'
                    : id === 'coaching'
                      ? '每答一题，停下来读一读教练的建议。可以重新组织回答，再进入下一轮。'
                      : weak
                        ? `上次面试中值得再练的题目：${weak.title}`
                        : '从项目经历、行为面试或岗位知识中挑一项，集中练习。'}
                </p>
                <button className="btn" onClick={() => navigate(id)}>
                  {id === 'simulation' ? '筹备模拟' : id === 'coaching' ? '筹备指导' : '选择专项'}
                  <ArrowRight className="icon" />
                </button>
                {id === 'practice' && weak && (
                  <button
                    className="btn btn-ghost"
                    onClick={() => onPractice(weak.positionId, weak.questionId)}
                  >
                    重练此题
                  </button>
                )}
              </div>
            </article>
          ))}
        </section>
        <aside>
          <section className="ed-dossier">
            <h2>个人研习档案袋</h2>
            <dl>
              {stats.map(([title, value]) => (
                <div key={title}>
                  <dt>{title}</dt>
                  <dd>{dashboard ? value : '—'}</dd>
                </div>
              ))}
            </dl>
            <button className="btn btn-ghost" onClick={() => navigate('growth')}>
              查看能力成长
              <ArrowRight className="icon" />
            </button>
          </section>
          <section className="ed-ledger">
            <h2>近期评估手札</h2>
            {recent.slice(0, 4).map((report) => (
              <button key={report.id} className="ed-entry" onClick={() => onReport(report.id)}>
                <span>
                  {report.positionName}
                  <small className="row-detail">
                    {new Date(report.date).toLocaleDateString('zh-CN')} ·{' '}
                    {navigation[report.config.mode].name}
                  </small>
                </span>
                <strong>{report.overallScore} 分</strong>
              </button>
            ))}
            {!recent.length && <p>{dashboard ? '完成面试后，评估报告会收录在这里。' : '正在加载记录…'}</p>}
            <button className="btn btn-ghost" onClick={() => navigate('records')}>
              全部记录
              <ArrowRight className="icon" />
            </button>
          </section>
        </aside>
      </div>
    </div>
  )
}

function EditorialSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="page-container ed-folio">
      <article className="ed-prep-sheet setup-options">
        <header>
          <h1 className="page-h1">{navigation[props.mode].name} · 面试筹备单</h1>
          <p>
            {c.coaching
              ? '每轮作答后可阅读建议、修改回答，再确认进入下一轮。'
              : '独立作答，结束后统一查阅评估报告。'}
          </p>
        </header>
        <section>
          <h2>第一章 · 遴选目标岗位</h2>
          <PositionChoices controller={c} />
        </section>
        <section>
          <h2>第二章 · 交互与出题机制</h2>
          <div className="ed-pair">
            <Interaction value={c.interaction} onSelect={c.setInteraction} />
            <QuestionChoices controller={c} />
          </div>
        </section>
        <section>
          <h2>第三章 · 策略与背景附注</h2>
          <StrategyChoices controller={c} />
          {c.coaching && (
            <dl className="ed-weights" aria-label="岗位能力权重">
              {c.position.competencies.map((item) => (
                <div key={item.id}>
                  <dt>{item.name}</dt>
                  <dd>{item.weight}%</dd>
                </div>
              ))}
            </dl>
          )}
          <AdvancedChoices controller={c} includeStrategy={false} />
        </section>
        <footer className="setup-footer">
          <span>
            {c.position.name} · {navigation[props.mode].name} · {c.candidate?.name}
          </span>
          <button className="btn btn-primary btn-lg" disabled={props.busy} onClick={c.start}>
            {props.busy ? '正在创建…' : c.coaching ? '进入实时指导' : '开始完整模拟'}
            <ArrowRight className="icon" />
          </button>
        </footer>
      </article>
    </div>
  )
}

export default {
  id: 'editorial-paper',
  Shell: EditorialShell,
  pages: { Home: EditorialHome, Setup: EditorialSetup },
} satisfies ThemePackage
