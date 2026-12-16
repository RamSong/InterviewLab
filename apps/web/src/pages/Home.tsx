import { ArrowRight, ChevronRight, History, Target } from 'lucide-react'
import type { Dashboard, InterviewSessionDto, Meta, UserProfile } from '@interviewlab/shared'
import { navigation, type Destination } from '../components/Icons'

type HomeProps = {
  profile: UserProfile
  meta: Meta
  dashboard: Dashboard | null
  session: InterviewSessionDto | null
  navigate: (page: Destination) => void
  onResume: () => void
  onReport: (id: string) => void
  onPractice: (positionId: string, questionId: string) => void
}

export function Home({
  profile,
  meta,
  dashboard,
  session,
  navigate,
  onResume,
  onReport,
  onPractice,
}: HomeProps) {
  const weak = dashboard?.weakTopics[0]
  const level = meta.candidates.find(c => c.id === profile.candidateId)?.name
  const bio = [profile.school, profile.major, level].filter(Boolean).join(' · ')
  const minutes = dashboard?.minutes ?? 0
  const stats = [
    ['面试次数', dashboard?.count],
    ['累计训练', minutes >= 60 ? `${(minutes / 60).toFixed(1)}h` : `${minutes} 分钟`],
    ['最近评分', dashboard?.recent[0]?.overallScore ?? '—'],
  ]
  return (
    <div className="page-container">
      <div className="profile-strip">
        <div>
          <h1 className="page-h1">准备好下一场面试了吗，{profile.name}？</h1>
          <p className="home-caption">
            {bio || '选择面试模式开始训练，下方汇总全部岗位的练习记录。'}
          </p>
        </div>
      </div>
      {session && (
        <button className="flat-row bordered" onClick={onResume}>
          <span className="mode-entry-head-left">
            <span className="status-dot" />
            继续面试 · {meta.positions[session.config.positionId]?.shortName} ·{' '}
            {navigation[session.config.mode].name}
          </span>
          <ArrowRight className="icon" />
        </button>
      )}
      <div className="mode-entry-grid">
        {(['simulation', 'coaching'] as const).map((mode) => {
          const { icon: Icon, name } = navigation[mode]
          return (
            <button key={mode} className="mode-entry-card" onClick={() => navigate(mode)}>
              <span className="mode-entry-head">
                <span className="mode-entry-head-left">
                  <Icon className="icon" />
                  {name}面试
                </span>
                <ArrowRight className="icon" />
              </span>
              <span className="mode-entry-sub">
                {mode === 'simulation'
                  ? '专注回答面试问题，结束后查看多维评估报告。'
                  : '每轮获得 AI 教练反馈，修改回答后可再次评估。'}
              </span>
            </button>
          )
        })}
      </div>
      {dashboard && (
        <>
          <div className="stat-strip">
            {stats.map(([name, value]) => (
              <div key={name}>
                <div className="stat-label">{name}</div>
                <div className="stat-value">{value}</div>
              </div>
            ))}
          </div>
          <div className="section-title">
            继续提升
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('practice')}>
              全部专项
            </button>
          </div>
          <button
            className="flat-row bordered"
            onClick={() => (weak ? onPractice(weak.positionId, weak.questionId) : navigate('knowledge'))}
          >
            <span className="home-action">
              <Target className="icon" />
              <span>
                <strong>
                  {weak ? `${meta.positions[weak.positionId]?.shortName} · 薄弱项训练` : '岗位知识与题库'}
                </strong>
                <span className="row-detail">
                  {weak
                    ? `${weak.title} · ${weak.score} 分`
                    : '浏览各岗位的核心知识与面试题，开始针对性练习。'}
                </span>
              </span>
            </span>
            <ChevronRight className="icon" />
          </button>
          <div className="section-title">
            最近面试
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('records')}>
              全部记录
            </button>
          </div>
          <div className="flat-row-list">
            {dashboard.recent.slice(0, 4).map((report) => (
              <button key={report.id} className="flat-row" onClick={() => onReport(report.id)}>
                <span>
                  {report.positionName}
                  <span className="row-detail">
                    {navigation[report.config.mode].name} ·{' '}
                    {new Date(report.date).toLocaleString('zh-CN', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </span>
                </span>
                <span className="home-score tabular">
                  {report.durationSec < 60
                    ? `${report.durationSec} 秒`
                    : `${Math.round(report.durationSec / 60)} 分钟`}
                  <strong>{report.overallScore} 分</strong>
                </span>
              </button>
            ))}
            {!dashboard.recent.length && (
              <div className="empty-state">
                <History className="icon" /> 完成面试后，可在这里查看评估报告。
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
