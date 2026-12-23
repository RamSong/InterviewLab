import { useState } from 'react'
import { ArrowRight, Landmark, PanelLeft, Settings, Smartphone } from 'lucide-react'
import { YouthAvatar } from '../../../components/Avatars'
import { Breadcrumb, WorkspaceFrame } from '../../../App'
import { DebugOverlay } from '../../../components/DebugOverlay'
import { navigation } from '../../../components/Icons'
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

const menuGroups = [
  ['面试测评', ['home', 'simulation', 'coaching', 'practice']],
  ['知识与复盘', ['knowledge', 'records', 'growth']],
  ['个人与系统', ['profile', 'settings']],
] as const

function XinchuangShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const [collapsed, setCollapsed] = useState(false)
  if (ctx.mobile || ctx.live) return <WorkspaceFrame ctx={ctx} className="xc-shell" header={null} />
  const level = ctx.meta.candidates.find(item => item.id === ctx.profile.candidateId)?.name
  return <div className="app-shell xc-shell xc-desktop">
    {ctx.proMode && ctx.settings.debug.enabled && <DebugOverlay page={ctx.title} session={null} />}
    <header className="xc-banner no-print">
      <button aria-label="切换导航栏" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><PanelLeft size={18}/></button>
      <button className="xc-brand" onClick={() => ctx.navigate('home')}><Landmark size={24}/> InterviewLab <span>政企信创测评平台</span></button>
      {ctx.session && <button className="xc-resume" onClick={ctx.resumeLive}>继续面试</button>}
      <button className="xc-user" onClick={() => ctx.navigate('profile')}><YouthAvatar/><span>{ctx.profile.name}</span><small>{level}</small></button>
      <button title="切换手机版预览" onClick={ctx.togglePreview}><Smartphone size={17}/></button>
      <button title="系统设置" onClick={() => ctx.navigate('settings')}><Settings size={17}/></button>
    </header>
    <div className="xc-frameset">
      {!collapsed && <aside className="xc-sidebar no-print">
        <nav aria-label="主导航">
          {menuGroups.map(([group, ids]) => <section key={group}>
            <h2>{group}</h2>
            {ids.map(id => {
              const { name, icon: Icon } = navigation[id]
              const active = ctx.page === id || (ctx.page === 'report' && id === 'records')
              return <button className="xc-nav" key={id} aria-current={active ? 'page' : undefined}
                onClick={() => ctx.navigate(ctx.session?.config.mode === id ? 'live' : id)}>
                <Icon size={16}/>{name}{ctx.session?.config.mode === id && <small>进行中</small>}
              </button>
            })}
          </section>)}
        </nav>
        <div className="xc-foot"><ThemeSwitcher variant="sidebar" /></div>
      </aside>}
      {collapsed && <ThemeSwitcher variant="floating" />}
      <div className="xc-workspace">
        <div className="xc-toolbar no-print">
          <span>当前位置</span><Breadcrumb ctx={ctx} />
          <div>{(['simulation','coaching','profile'] as const).map((id,i) => <button key={id} className="xc-link" onClick={() => ctx.navigate(id)}>{['模拟面试','实时指导','修改简历'][i]}</button>)}</div>
        </div>
        {ctx.error && <div className="workspace-error" role="alert">{ctx.error}<button className="xc-link" onClick={ctx.clearError}>关闭</button></div>}
        <main aria-busy={ctx.busy} inert={ctx.busy}>{ctx.renderPage()}</main>
        <footer className="xc-status no-print"><span>系统状态 {ctx.error ? '操作异常' : ctx.busy ? '处理中' : '运行正常'}</span><span>当前模块 {ctx.title}</span><span>InterviewLab 本地测评终端</span></footer>
      </div>
    </div>
  </div>
}

const modules = [
  ['simulation', '完整模拟面试', '独立完成全程面试，结束后查看综合评估。'],
  ['coaching', '实时指导面试', '逐轮查看教练点评，修改回答后再次评估。'],
  ['practice', '专项练习', '选择薄弱项、项目深挖、随机刷题或自由训练。'],
] as const

function XinchuangHome(props: ThemeHomeProps) {
  const { profile, dashboard, session, navigate, onResume, onReport, onPractice } = props
  const { bio, stats, recent, weak } = useHomeModel(props)
  return <div className="xc-page">
    <section className="xc-box xc-welcome">
      <div><h1>你好，{profile.name}</h1><p>{bio || '选择面试方式，开始今天的练习。'}</p>
        {session && <button className="btn btn-primary" onClick={onResume}>继续上次面试</button>}
      </div>
      <div className="xc-stats">{stats.map(([label,value]) => <div key={label}>{label}<strong>{dashboard ? value : '—'}</strong></div>)}</div>
    </section>
    <div className="xc-modules">{modules.map(([id,title,desc]) => {
      const Icon = navigation[id].icon
      return <button key={id} className="xc-box" onClick={() => navigate(id)}>
        <span><Icon size={20}/>{title}<ArrowRight size={16}/></span>{desc}
      </button>
    })}</div>
    <section className="xc-box xc-profile"><YouthAvatar className="home-avatar"/>
      <div><strong>个人简历</strong><p>{profile.skills || bio || '补充教育背景、专业技能和项目经历'}</p></div>
      <button className="btn" onClick={() => navigate('profile')}>修改个人简历</button>
    </section>
    <div className="xc-split">
      <section className="xc-box">
        <header className="xc-box-head"><h2>最近面试记录</h2><button className="xc-link" onClick={() => navigate('records')}>查看全部</button></header>
        {recent.length ? <div className="xc-table-wrap"><table>
          <thead><tr><th>面试岗位</th><th>方式</th><th>面试时间</th><th>评分</th><th>报告</th></tr></thead>
          <tbody>{recent.slice(0,5).map(item => <tr key={item.id}>
            <td>{item.positionName}</td><td>{navigation[item.config.mode].name}</td>
            <td>{new Date(item.date).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'})}</td>
            <td>{item.overallScore}</td><td><button className="xc-link" onClick={() => onReport(item.id)}>查看</button></td>
          </tr>)}</tbody>
        </table></div> : <div className="empty-state">{dashboard ? '完成面试后，可在这里查看评估报告。' : '正在加载记录…'}</div>}
      </section>
      <section className="xc-box">
        <header className="xc-box-head"><h2>薄弱项复盘</h2></header>
        <div className="xc-box-body">
          {weak ? <><strong>{weak.title}</strong><p>上次得分 {weak.score} 分</p><button className="btn" onClick={() => onPractice(weak.positionId,weak.questionId)}>重新练习</button></> : <p>暂无薄弱项，可先到知识中心熟悉岗位题库。</p>}
          <div className="xc-links"><button className="xc-link" onClick={() => navigate('knowledge')}>知识中心</button><button className="xc-link" onClick={() => navigate('growth')}>能力成长</button></div>
        </div>
      </section>
    </div>
  </div>
}

function XinchuangSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="xc-page">
      <div className="xc-box xc-form-header">
        <h1>{navigation[props.mode].name}</h1>
        <p>
          {c.coaching
            ? '从自我介绍到反问收尾，按完整流程练习。计分环节可查看反馈并修改回答。'
            : '面试过程中隐藏实时提示与得分，全部轮次结束后统一生成评估报告。'}
        </p>
      </div>

      <div className="xc-setup-grid">
        <section className="xc-box">
          <header className="xc-box-head">
            <h2>面试设置</h2>
          </header>
          <div className="xc-box-body setup-options">
            <PositionChoices controller={c} />
            <Interaction value={c.interaction} onSelect={c.setInteraction} />
            <QuestionChoices controller={c} />
            <StrategyChoices controller={c} />
            <AdvancedChoices controller={c} includeStrategy={false} />
          </div>
        </section>

        <section className="xc-box xc-setup-side">
          <header className="xc-box-head">
            <h2>确认面试信息</h2>
            <span>{c.position.shortName}</span>
          </header>
          <div className="xc-box-body">
            <table className="xc-summary-table" aria-label="面试配置核对">
              <tbody>
                <tr><th scope="row">岗位名称</th><td>{c.position.name}</td></tr>
                <tr><th scope="row">交互方式</th><td>{c.interaction === 'immersive' ? '沉浸模式（纯语音）' : '标准模式（语音 + 文字）'}</td></tr>
                <tr><th scope="row">出题模式</th><td>{c.questionMode === 'ai' ? '生成式面试' : '标准题库'}</td></tr>
                {c.questionMode === 'ai' && c.focusTopic.trim() && (
                  <tr><th scope="row">聚焦主题</th><td>{c.focusTopic.trim()}</td></tr>
                )}
                <tr><th scope="row">面试官</th><td>{c.interviewer?.name ?? 'AI 面试官'}</td></tr>
                <tr><th scope="row">追问策略</th><td>{c.strategy?.name ?? '自适应'}</td></tr>
              </tbody>
            </table>
            <table className="xc-weight-table" aria-label="岗位能力权重">
              <thead>
                <tr>
                  <th>考核能力维度</th>
                  <th>权重占比</th>
                </tr>
              </thead>
              <tbody>
                {c.position.competencies.map((item) => (
                  <tr key={item.id}>
                    <td>{item.name}</td>
                    <td className="tabular">{item.weight}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="xc-submit-bar">
              <button
                type="button"
                className="btn btn-primary btn-lg"
                disabled={props.busy}
                onClick={c.start}
              >
                {props.busy ? '正在创建会话…' : c.coaching ? '确认并进入实时指导' : '确认并开始完整模拟'}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

export default {
  id: 'xinchuang',
  Shell: XinchuangShell,
  pages: {
    Home: XinchuangHome,
    Setup: XinchuangSetup,
  },
} satisfies ThemePackage
