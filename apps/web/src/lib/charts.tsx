import { useEffect, useId, useRef, useState } from 'react'
import { dimensionNames, type Dimensions, type ReportSummary } from '@interviewlab/shared'

export const dimensionKeys = Object.keys(dimensionNames) as (keyof Dimensions)[]

export function ScoreRing({score}: {score: number}) {
  const stroke = score >= 75 ? 'var(--sem-green)' : score >= 60 ? 'var(--sem-amber)' : 'var(--sem-red)'
  return <svg width="110" height="110" viewBox="0 0 110 110" role="img" aria-label={`综合评分 ${score} 分`}>
    <circle cx="55" cy="55" r="47" fill="none" stroke="var(--border-subtle)" strokeWidth="7" />
    {score > 0 && <circle cx="55" cy="55" r="47" fill="none" stroke={stroke} strokeWidth="7" strokeLinecap="round"
      pathLength="100" strokeDasharray={`${score} 100`} transform="rotate(-90 55 55)" />}
    <text x="55" y="55" textAnchor="middle" fill="var(--text)" fontSize="26" fontWeight="700">{score}</text>
    <text x="55" y="74" textAnchor="middle" fill="var(--text-muted)" fontSize="11">综合评分</text>
  </svg>
}

export function RadarChart({dimensions}: {dimensions: Dimensions}) {
  const axes = dimensionKeys.map((key, i) => {
    const angle = (i * 2 * Math.PI) / dimensionKeys.length - Math.PI / 2
    return {key, point: (percent: number) => ({
      x: 180 + Math.cos(angle) * percent * 0.93,
      y: 136 + Math.sin(angle) * percent * 0.93
    })}
  })
  const polygon = (level?: number) => axes.map(({key, point}) => {
    const {x, y} = point(level ?? dimensions[key])
    return `${x},${y}`
  }).join(' ')
  return <svg className="reports-radar" viewBox="0 0 360 255" role="img"
    aria-label={dimensionKeys.map(key => `${dimensionNames[key]} ${dimensions[key]} 分`).join('，')}>
    {[25, 50, 75, 100].map(level => <polygon key={level} points={polygon(level)} stroke="var(--border)" fill="none" />)}
    {axes.map(({key, point}) => <line key={key} x1="180" y1="136" x2={point(100).x} y2={point(100).y} stroke="var(--border)" />)}
    <polygon points={polygon()} fill="var(--chart-accent)" fillOpacity="0.14" stroke="var(--chart-accent)" strokeWidth="2" strokeLinejoin="round" />
    {axes.map(({key, point}, i) => {
      const dot = point(dimensions[key]), label = point(118)
      return <g key={key} textAnchor={i === 0 ? 'middle' : label.x < 180 ? 'end' : 'start'}>
        <circle cx={dot.x} cy={dot.y} r="4" fill="var(--chart-accent)" stroke="var(--surface)" strokeWidth="1.5" />
        <text x={label.x} y={label.y - 6} fontSize="13" fill="var(--text-secondary)">{dimensionNames[key]}</text>
        <text x={label.x} y={label.y + 12} fontSize="14" fontWeight="600" fill="var(--text)">{dimensions[key]}</text>
      </g>
    })}
  </svg>
}

export function GrowthChart({trend, count}: {trend: ReportSummary[]; count: number}) {
  const gradient = useId()
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const empty = trend.length === 0
  useEffect(() => {
    if (empty) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.floor(entry.contentRect.width))))
    if (container.current) observer.observe(container.current)
    return () => observer.disconnect()
  }, [empty])

  if (empty) return <div className="empty-state">暂无历史数据</div>
  const plotWidth = width - 68
  const last = trend.length - 1
  const yAt = (score: number) => 176 - score * 1.5
  const points = trend.map((report, i) => ({
    report, x: 36 + plotWidth * (last ? i / last : 0.5), y: yAt(report.overallScore)
  }))
  const line = points.map(({x, y}) => `${x},${y}`).join(' ')
  // Keep the first and last labels visible when many sessions share a narrow chart.
  const slots = Math.max(1, Math.floor(plotWidth / 64))
  const labels = new Set(Array.from({length: slots + 1}, (_, i) => Math.round(i * last / slots)))
  return <div ref={container}>
    <svg width="100%" viewBox={`0 0 ${width} 210`} role="img" aria-label={`按训练时间排列的综合评分，${trend.map(item => item.overallScore).join('、')}`}>
      <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="var(--chart-accent)" stopOpacity="0.18" /><stop offset="1" stopColor="var(--chart-accent)" stopOpacity="0" />
      </linearGradient></defs>
      {[0, 25, 50, 75, 100].map(score => <g key={score}>
        <line x1="36" x2={width - 32} y1={yAt(score)} y2={yAt(score)} stroke="var(--border-subtle)" />
        <text x="25" y={yAt(score) + 4} fontSize="11" fill="var(--text-muted)" textAnchor="end">{score}</text>
      </g>)}
      {last > 0 && <>
        <polygon points={`36,176 ${line} ${width - 32},176`} fill={`url(#${gradient})`} />
        <polyline points={line} fill="none" stroke="var(--chart-line)" strokeWidth="2" strokeLinejoin="round" />
      </>}
      {points.map(({report, x, y}, i) => <g key={report.id} textAnchor="middle">
        <title>{`${new Date(report.date).toLocaleString('zh-CN')} · ${report.overallScore} 分`}</title>
        <circle cx={x} cy={y} r={labels.has(i) ? 4 : 2} fill="var(--chart-line)" stroke="var(--surface)" strokeWidth="1.5" />
        {labels.has(i) && <>
          <text x={x} y={y - 10} fontSize="12" fontWeight="600" fill="var(--text)">{report.overallScore}</text>
          <text x={x} y="200" fontSize="11" fill="var(--text-muted)">第 {count - last + i} 次</text>
        </>}
      </g>)}
    </svg>
  </div>
}
