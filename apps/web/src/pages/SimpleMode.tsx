import { useState } from 'react'
import { ArrowRight, Check, MessagesSquare, Sparkles, Target, Video } from 'lucide-react'
import type { CreateInterviewInput } from '@interviewlab/shared'
import type { ThemeHomeProps } from '../themes/types'
import './simple-mode.css'

const modes = [
  { id: 'full-sim', title: '全真模拟', tag: '完整流程', icon: Video, description: '从自我介绍到反问，走完七个环节，结束后查看报告。' },
  { id: 'ai-sim', title: 'AI 定制模拟', tag: '智能出题', icon: Sparkles, description: '根据岗位和你的回答实时出题，顺着细节继续追问。' },
  { id: 'coach', title: '实时辅导', tag: '边答边改', icon: MessagesSquare, description: '每轮先看快评，再结合详细建议修改、重答。' },
  { id: 'targeted', title: '专项突破', tag: '集中练习', icon: Target, description: '重练薄弱题，或单独练习项目介绍和指定问题。' },
] as const
const topics = [['weak', '薄弱项重练'], ['random', '随机刷题'], ['project', '项目深挖'], ['free', '自由出题']] as const
type Preset = typeof modes[number]['id']
type Topic = typeof topics[number][0]
type Props = Omit<ThemeHomeProps, 'onPractice'> & {
  busy: boolean
  initialPreset?: Preset
  onStart: (config: CreateInterviewInput) => void
  onEnablePro: () => void
}

export default function SimpleMode({ meta, profile, dashboard, session, busy, initialPreset = 'full-sim', navigate, onStart, onResume, onReport, onEnablePro }: Props) {
  const positions = Object.values(meta.positions).slice(0, 3)
  const [preset, choose] = useState<Preset>(initialPreset)
  const [positionId, setPosition] = useState(() => positions.find(p => p.id === profile.positionId)?.id ?? positions[0]?.id)
  const [topic, setTopic] = useState<Topic>('weak')
  const [selected, setSelected] = useState('')
  const [question, setQuestion] = useState('')
  const targeted = preset === 'targeted'
  const coaching = targeted || preset === 'coach'
  const weak = dashboard?.weakTopics.filter(item => item.positionId === positionId).slice(0, 3) ?? []
  const weakId = (weak.find(item => item.questionId === selected) ?? weak[0])?.questionId
  const practice = !targeted ? 'normal' : topic === 'weak' && !weakId ? 'random' : topic
  const title = modes.find(mode => mode.id === preset)?.title
  function start() {
    onStart({
      positionId, practice, mode: coaching ? 'coaching' : 'simulation',
      questionMode: preset === 'ai-sim' || practice === 'project' ? 'ai' : 'bank',
      strategyId: 'adaptive', interviewerId: coaching ? 'coach' : 'tech-senior', interaction: 'standard',
      candidateId: profile.candidateId, companyId: profile.companyId, projectSummary: profile.projectSummary,
      questionId: practice === 'weak' ? weakId : undefined,
      freeQuestion: practice === 'free' ? question.trim() : undefined,
    })
  }
  return <div className="page-container simple-mode">
    <header className="simple-row">
      <h1 className="page-h1">你好，{profile.name}</h1>
      <span className="pill">默认模式</span>
      <button className="btn btn-sm btn-ghost" onClick={onEnablePro}>切回专业模式</button>
    </header>
    <p className="page-subtitle">选一种练习方式和目标岗位，就可以开始了。</p>
    {session && <button className="flat-row bordered" onClick={onResume}>继续上次面试 · {meta.positions[session.config.positionId]?.shortName}<ArrowRight size={16} /></button>}
    <h2>选择练习模式</h2>
    <div className="simple-cards">
      {modes.map(({ id, title, tag, icon: Icon, description }) => <button key={id} aria-pressed={preset === id}
        className={`select-card ${preset === id ? 'selected' : ''}`} onClick={() => choose(id)}>
        <span className="simple-row"><Icon size={19} /><strong>{title}</strong><span className="pill">{tag}</span></span>
        <span className="row-detail">{description}</span>
      </button>)}
    </div>
    <h2>选择目标岗位</h2>
    <div className="simple-row">{positions.map(p => <button key={p.id} className="btn" aria-pressed={positionId === p.id}
      onClick={() => { setPosition(p.id); setSelected('') }}>{positionId === p.id && <Check size={15} />}{p.shortName}</button>)}</div>
    {targeted && <section className="simple-topics">
      <div className="simple-row">{topics.map(([key, label]) => <button key={key} className="btn btn-sm" aria-pressed={topic === key} onClick={() => setTopic(key)}>{label}</button>)}</div>
      {topic === 'weak' && (weak.length ? weak.map(item => <button key={item.questionId} className="flat-row bordered"
        aria-pressed={weakId === item.questionId} onClick={() => setSelected(item.questionId)}>
        {item.title} · {item.score} 分{weakId === item.questionId && <Check size={16} />}
      </button>) : <span className="row-detail">{dashboard ? '该岗位暂无历史薄弱题，开始后将自动随机抽题。' : '正在加载薄弱题…'}</span>)}
      {topic === 'free' && <textarea className="textarea-field" aria-label="面试问题" rows={2} maxLength={800} placeholder="输入想练习的问题" value={question} onChange={e => setQuestion(e.target.value)} />}
    </section>}
    <button className="btn btn-primary btn-lg simple-start" disabled={busy || !positionId || (practice === 'free' && !question.trim()) || (targeted && topic === 'weak' && !dashboard)} onClick={start}>
      {busy ? '正在准备…' : `开始${preset === 'ai-sim' ? ' ' : ''}${title}`}<ArrowRight size={16} />
    </button>
    {!!dashboard?.recent.length && <section>
      <div className="simple-row"><h2>最近评估</h2><button className="btn btn-ghost btn-sm" onClick={() => navigate('records')}>全部记录</button></div>
      {dashboard.recent.slice(0, 3).map(report => <button key={report.id} className="flat-row" onClick={() => onReport(report.id)}>
        {report.positionName} · {new Date(report.date).toLocaleDateString('zh-CN')}<strong>{report.overallScore} 分</strong>
      </button>)}
    </section>}
  </div>
}
