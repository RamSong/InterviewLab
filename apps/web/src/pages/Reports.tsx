import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, ChevronRight, Download, History, Printer, Search, Target, TrendingUp } from 'lucide-react'
import {
  dimensionNames, type Citation, type Dimensions, type Meta, type Progress, type ReportDto,
  type ReportSummary, type Turn, type WeakTopic
} from '@interviewlab/shared'
import { Dropdown } from '../components/Dropdown'
import { api } from '../lib/api'
import { dimensionKeys, GrowthChart, RadarChart, ScoreRing } from '../lib/charts'
import './reports.css'

import type { ThemeReportProps } from '../themes/types'
type Practice = ThemeReportProps['onPractice']
export const sourceNames = {decision: '智能决策模型', llm: '大语言模型', rubric: '评分规则'}
export const modeNames = {coaching: '实时指导', simulation: '完整模拟'}
export const reportDateFormat = new Intl.DateTimeFormat('zh-CN', {dateStyle: 'medium', timeStyle: 'short', hour12: false})

export function sessionInfo(report: ReportSummary) {
  const {config, durationSec, turnCount} = report
  const duration = durationSec < 60 ? `${durationSec} 秒` : `${Math.floor(durationSec / 60)} 分 ${durationSec % 60} 秒`
  return `${modeNames[config.mode]} · ${turnCount} 轮 · ${duration}`
}

export function scenario(report: ReportSummary, meta: Meta) {
  const {candidateId, companyId, interviewerId, strategyId} = report.config
  return [meta.candidates.find(c => c.id === candidateId)?.name, meta.companies.find(c => c.id === companyId)?.name,
    meta.interviewers[interviewerId]?.name, meta.strategies.find(s => s.id === strategyId)?.name].filter(Boolean).join(' · ')
}

export function ReportLoader<T>({path, children}: {path: string; children: (data: T) => ReactNode}) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    api<T>(path).then(value => {
      if (active) setData(value)
    }).catch(reason => {
      if (active) setError(reason instanceof Error ? reason.message : '加载失败')
    })
    return () => { active = false }
  }, [path, attempt])
  if (error) return <div className="empty-state reports-empty" role="alert">
    {error}<button className="btn" onClick={() => { setError(''); setAttempt(value => value + 1) }}>重新加载</button>
  </div>
  return data === undefined ? <div className="empty-state" role="status">正在加载…</div> : children(data)
}

export function Reports(props: ThemeReportProps) {
  const {page, reportId, meta, onPractice} = props
  return <div className="page-container reports">
    {page === 'records' && <Records {...props} />}
    {page === 'growth' && <Growth {...props} />}
    {page === 'report' && (reportId ? <ReportLoader<ReportDto> key={reportId} path={`/reports/${encodeURIComponent(reportId)}`}>
      {report => <Detail report={report} meta={meta} onPractice={onPractice} />}
    </ReportLoader> : <div className="empty-state">请从面试记录中选择一份评估报告。</div>)}
  </div>
}

function Records({meta, onReport}: ThemeReportProps) {
  const [query, setQuery] = useState('')
  const [positionId, setPositionId] = useState('')
  const search = query.trim().toLowerCase()
  return <>
    <h1 className="page-h1">面试记录</h1>
    <p className="page-subtitle">选择一场面试，查看综合评分、逐题反馈和改进建议。</p>
    <div className="reports-filters">
      <label><Search className="icon" />
        <input type="search" aria-label="搜索面试记录" className="input-field" placeholder="搜索岗位、面试官或知识点" value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <Dropdown ariaLabel="筛选岗位" align="end" value={positionId} onChange={setPositionId}
        options={[{ id: '', name: '全部岗位' }, ...Object.values(meta.positions).map(p => ({ id: p.id, name: p.shortName }))]} />
    </div>
    <ReportLoader<ReportSummary[]> path="/reports">{reports => {
      if (!reports.length) return <div className="card empty-state reports-empty">
        <History /><strong>还没有面试记录</strong>完成一次模拟面试或实时指导后，报告会保存在这里。
      </div>
      const rows = reports.filter(r => (!positionId || r.config.positionId === positionId) &&
        [r.positionName, meta.positions[r.config.positionId]?.shortName, scenario(r, meta), modeNames[r.config.mode], ...r.weakTopics]
          .some(value => value?.toLowerCase().includes(search)))
      if (!rows.length) return <div className="empty-state reports-empty" role="status">
        没有符合条件的面试记录<button className="btn" onClick={() => { setQuery(''); setPositionId('') }}>清空筛选</button>
      </div>
      return <div className="flat-row-list">
        {rows.map(r => <button key={r.id} className="flat-row bordered" onClick={() => onReport(r.id)}>
          <span className="reports-stack">
            <time className="reports-caption tabular" dateTime={r.date}>{reportDateFormat.format(new Date(r.date))}</time>
            <strong>{r.positionName}</strong>
            <span className="reports-caption">{[sessionInfo(r), meta.interviewers[r.config.interviewerId]?.name].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="reports-action"><strong className="reports-score tabular">{r.overallScore}</strong><ChevronRight className="icon" /></span>
        </button>)}
      </div>
    }}</ReportLoader>
  </>
}

function Growth({meta, dashboard, onPractice, onReport}: ThemeReportProps) {
  const [selectedId, setSelectedId] = useState('')
  const target = selectedId || dashboard?.topPositionId
  const path = target ? `/progress?positionId=${encodeURIComponent(target)}` : '/progress'
  return <ReportLoader<Progress> key={path} path={path}>{progress => {
    const {trend, count, competencies, weakTopics, dimensions, positionCounts, positionId} = progress
    const latest = trend.at(-1)
    const delta = latest ? latest.overallScore - trend[0].overallScore : 0
    const positions = Object.values(meta.positions).sort((a, b) => positionCounts[b.id] - positionCounts[a.id])
    return <>
      <header className="reports-header">
        <div><h1 className="page-h1">我的能力成长</h1>
          <div className="reports-caption">按岗位查看训练趋势和能力画像</div>
        </div>
        <Dropdown ariaLabel="选择岗位" className="growth-position-select" align="end"
          value={positionId} onChange={setSelectedId}
          options={positions.map(p => ({
            id: p.id, name: p.name, meta: positionCounts[p.id] ? `${positionCounts[p.id]} 次` : undefined,
          }))} />
      </header>
      {!latest ? <div className="card empty-state reports-empty">
        <TrendingUp /><strong>这个岗位还没有训练数据</strong>完成首次面试后，就能查看评分和能力画像。
      </div> : <div className="reports-sections">
        <div className="stat-strip">
          <div><div className="stat-label">最新评分</div><div className="stat-value">{latest.overallScore}</div></div>
          <div><div className="stat-label">{count > trend.length ? '阶段变化' : '较首次变化'}</div>
            <div className="stat-value" style={{color: delta > 0 ? 'var(--sem-green)' : delta < 0 ? 'var(--sem-red)' : undefined}}>
              {trend.length < 2 ? '—' : `${delta > 0 ? '+' : ''}${delta}`}
            </div>
          </div>
          <div><div className="stat-label">累计训练</div><div className="stat-value">{count} 次</div></div>
        </div>
        <section className="card">
          <div className="reports-row"><h2>成长趋势{count > trend.length && ` · 最近 ${trend.length} 次`}</h2>
            <button className="btn btn-ghost btn-sm" onClick={() => onReport(latest.id)}>最新报告<ArrowUpRight className="icon" /></button>
          </div>
          <GrowthChart trend={trend} count={count} />
        </section>
        <div className="grid-2">
          <section className="card"><h2>岗位能力画像</h2>
            {competencies.map(c => <div className="meter-row" key={c.id}>
              <div className="meter-head"><span>{c.name}</span><strong className="tabular">{c.score === null ? '未评估' : `${c.score} / 100`}</strong></div>
              <div className="meter-track">{c.score !== null && <div className="meter-fill" style={{width: `${c.score}%`}} />}</div>
            </div>)}
            {!competencies.length && <p className="reports-caption">暂无能力评估</p>}
          </section>
          <section className="card"><h2>五维平均得分</h2>
            {dimensions ? <RadarChart dimensions={dimensions} /> : <p className="reports-caption">暂无维度评分</p>}
          </section>
        </div>
        <section className="card"><h2>个人提升计划</h2>
          {weakTopics.length ? <PracticeList topics={weakTopics} onPractice={onPractice} /> : <p className="reports-caption">目前没有需要专项巩固的题目。</p>}
        </section>
      </div>}
    </>
  }}</ReportLoader>
}

function PracticeList({topics, onPractice}: {topics: WeakTopic[]; onPractice: Practice}) {
  return <div className="flat-row-list">{topics.map(topic => <button key={topic.questionId} className="flat-row" onClick={() => onPractice(topic.positionId, topic.questionId)}>
    <span className="reports-action"><Target className="icon" />{topic.title}</span>
    <span className="reports-action reports-caption">{topic.score} 分<span className="no-print">再练一次</span><ChevronRight className="icon no-print" /></span>
  </button>)}</div>
}

export function dimensionsText(dimensions: Dimensions) {
  return dimensionKeys.map(key => `${dimensionNames[key]} ${dimensions[key]}`).join(' · ')
}

export function citationInfo(citation: Citation) {
  return [citation.source, citation.version].filter(Boolean).join(' · ')
}

function TurnReview({turn, index}: {turn: Turn; index: number}) {
  const {analysis} = turn
  return <article className="card reports-turn">
    <div className="reports-row">
      <h2>Q{index + 1}. {turn.title}</h2>
      <span className="reports-action">
        <span className="reports-caption">{sourceNames[analysis.source]}评估</span>
        <span className="pill tabular">{analysis.totalScore} 分</span>
      </span>
    </div>
    <p>{turn.question}</p>
    <div className="compare-grid">
      <div className="compare-box"><strong>我的回答</strong><p>{turn.answer}</p></div>
      <div className="compare-box"><strong>参考回答</strong><p>{analysis.sampleAnswer || '暂无参考回答'}</p></div>
    </div>
    <p className="reports-caption tabular">{dimensionsText(analysis.dimensions)}</p>
    {analysis.prevScore !== undefined && <p>修改前得分 {analysis.prevScore} 分</p>}
    {analysis.statusTags?.map(tag => <span className="pill" key={tag}>{tag}</span>)}
    <p><strong>评分依据 </strong>{analysis.feedback}</p>
    {!!analysis.hitLabels.length && <p><strong className="reports-good">已覆盖 </strong>{analysis.hitLabels.join('、')}</p>}
    {!!analysis.missedLabels.length && <p><strong className="reports-warn">待补充 </strong>{analysis.missedLabels.join('、')}</p>}
    {analysis.hasMisconception && <p><strong className="reports-warn">需核对的常见误区 </strong>{analysis.misconceptions.join('；') || '请结合评分依据核对回答。'}</p>}
    {!!analysis.ragHits.length && <div className="reports-references">
      <strong className="reports-action"><BookOpen className="icon" />知识来源</strong>
      {analysis.ragHits.map(hit => <div className="reports-stack" key={hit.id}>
        <span>{hit.title} <span className="reports-caption">{citationInfo(hit)}</span></span>
        <span className="reports-caption">{hit.summary}</span>
      </div>)}
    </div>}
  </article>
}

function Notes({items}: {items: string[]}) {
  return items.length ? <ul>{items.map((note, i) => <li key={i}>{note}</li>)}</ul> : <p className="reports-caption">暂无相关记录</p>
}

export function practiceTopics(report: ReportDto): WeakTopic[] {
  if (report.config.practice === 'free') return []
  const byQuestion = new Map<string, WeakTopic>()
  for (const turn of report.turns) {
    const {questionId, title, analysis} = turn
    byQuestion.set(questionId, {questionId, title, positionId: report.config.positionId, score: analysis.totalScore})
  }
  return Array.from(byQuestion.values()).sort((a,b) => a.score - b.score).slice(0, 3)
}

export const reportTabs = ['综合评估', '逐题分析', '知识诊断', '改进计划']
function Detail({report, meta, onPractice}: {report: ReportDto; meta: Meta; onPractice: Practice}) {
  const [tab, setTab] = useState(0)
  const topics = practiceTopics(report)
  const sections = [
    <>
      <div className="report-hero">
        <ScoreRing score={report.overallScore} />
        <div className="reports-summary">
          <div className="reports-action"><strong>综合评级 {report.grade}</strong><span className="pill">{sourceNames[report.summarySource]}总结</span></div>
          <p>{report.recommendation}</p>
        </div>
      </div>
      <div className="grid-2">
        <section className="card"><h2>多维能力评估</h2><RadarChart dimensions={report.dimensions} /></section>
        <section className="card"><h2>本场亮点</h2><Notes items={report.highlights} />
          <h2>下一步提升方向</h2><Notes items={report.improvements} />
        </section>
      </div>
      {!!topics.length && <div className="card no-print"><h2>优先练习</h2><PracticeList topics={topics.slice(0, 1)} onPractice={onPractice} /></div>}
    </>,
    <>{report.turns.length ? report.turns.map((turn, i) => <TurnReview key={i} turn={turn} index={i} />) : <div className="empty-state">本场面试没有逐题记录。</div>}</>,
    <>
      <div className="grid-2">
        <section className="card"><h2 className="reports-good">已覆盖的要点</h2><Notes items={[...new Set(report.turns.flatMap(t => t.analysis.hitLabels))]} /></section>
        <section className="card"><h2 className="reports-warn">遗漏的知识点</h2><Notes items={[...new Set(report.turns.flatMap(t => t.analysis.missedLabels))]} /></section>
      </div>
      <section className="card"><h2>薄弱主题</h2><Notes items={report.weakTopics} /></section>
    </>,
    <section className="card">
      <h2>个性化改进计划</h2><p>{report.recommendation}</p><Notes items={report.improvements} />
      {!!topics.length && <><h2>专项练习</h2><p className="reports-caption">按每道题最后一轮得分从低到高排列。先练习得分较低的题目，再用完整模拟检验进步。</p>
        <PracticeList topics={topics} onPractice={onPractice} /></>}
    </section>
  ]
  return <>
    <header className="reports-header">
      <div><div className="reports-caption">面试评估报告</div>
        <h1 className="page-h1">{report.positionName}</h1>
        <div className="reports-caption">{sessionInfo(report)} · {reportDateFormat.format(new Date(report.date))}</div>
        <div className="reports-caption">{scenario(report, meta)}</div>
      </div>
      <div className="reports-action no-print">
        <button className="btn btn-sm" onClick={() => downloadReport(report, meta)}><Download className="icon" />导出 Markdown</button>
        <button className="btn btn-sm" onClick={() => window.print()}><Printer className="icon" />打印 / PDF</button>
      </div>
    </header>
    <nav className="tabs-inline no-print" aria-label="评估报告章节">
      {reportTabs.map((label, i) => <button key={label} className={`tab-btn ${tab === i ? 'active' : ''}`} aria-pressed={tab === i} onClick={() => setTab(i)}>{label}</button>)}
    </nav>
    {sections.map((section,i) => <section key={reportTabs[i]} className={`reports-sections ${tab === i ? '' : 'reports-print-only'}`} aria-label={reportTabs[i]}>
      <h2 className="reports-print-only">{reportTabs[i]}</h2>{section}
    </section>)}
  </>
}

// Treat answers and model output as plain text even when the file is rendered as Markdown.
function markdownText(text: string) {
  return text.replace(/[\\`*_{}[\]()<>!#|~]/g, '\\$&').replace(/\r?\n/g, '  \n  ')
}

export function downloadReport(report: ReportDto, meta: Meta) {
  const list = (items: string[]) => items.length ? items.map(item => `- ${markdownText(item)}`).join('\n') : '暂无相关记录'
  const lines = [
    '# InterviewLab 面试评估报告', markdownText(report.positionName),
    `${reportDateFormat.format(new Date(report.date))} · ${sessionInfo(report)}`, markdownText(scenario(report, meta)),
    '## 综合评估', `综合评分 ${report.overallScore} / 100 · 评级 ${markdownText(report.grade)} · ${sourceNames[report.summarySource]}总结`,
    dimensionsText(report.dimensions), '### 本场亮点', list(report.highlights), '## 逐题分析'
  ]
  report.turns.forEach(({title, question, answer, analysis}, index) => {
    lines.push(`### Q${index + 1}. ${markdownText(title)}`, markdownText(question),
      `${analysis.totalScore} 分 · ${sourceNames[analysis.source]}评估`, dimensionsText(analysis.dimensions),
      `**我的回答** ${markdownText(answer)}`, `**参考回答** ${markdownText(analysis.sampleAnswer || '暂无参考回答')}`,
      `**评分依据** ${markdownText(analysis.feedback)}`)
    if (analysis.prevScore !== undefined) lines.push(`修改前得分 ${analysis.prevScore} 分`)
    if (analysis.hitLabels.length) lines.push(`**已覆盖** ${markdownText(analysis.hitLabels.join('、'))}`)
    if (analysis.missedLabels.length) lines.push(`**待补充** ${markdownText(analysis.missedLabels.join('、'))}`)
    if (analysis.hasMisconception) lines.push('**需核对的常见误区**', list(analysis.misconceptions))
    if (analysis.ragHits.length) lines.push('**知识来源**', list(analysis.ragHits.map(hit => `${hit.title} · ${citationInfo(hit)} · ${hit.summary}`)))
  })
  lines.push('## 知识诊断', '### 薄弱主题', list(report.weakTopics), '## 改进计划', markdownText(report.recommendation), list(report.improvements))
  const topics = practiceTopics(report)
  if (topics.length) lines.push('### 专项练习', list(topics.map(t => `${t.title} · ${t.score} 分`)))
  const url = URL.createObjectURL(new Blob([lines.join('\n\n')], {type: 'text/markdown;charset=utf-8'}))
  const link = document.createElement('a')
  link.href = url
  link.download = `InterviewLab-评估报告-${report.id}.md`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
