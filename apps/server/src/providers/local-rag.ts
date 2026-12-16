import type { z } from 'zod'
import type {
  AnalysisSchema,
  Citation,
  Dimensions,
  InterviewConfig,
  Meta,
  Question,
} from '@interviewlab/shared'
import type { State } from '../modules/interview.service'

type LocalInput = {
  q: Question
  answer: string
  priorAnswers: string[]
  ragHits: Citation[]
  interviewer?: Meta['interviewers'][string]
  mode: InterviewConfig['mode']
}

function normalize(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s，。！？、,.!?/-]/gu, '')
}

// Retrieval also sees the question. Only award points for evidence in the answer itself.
export function evaluateByRag({
  q,
  answer,
  priorAnswers,
  ragHits,
  interviewer,
  mode,
}: LocalInput): z.infer<typeof AnalysisSchema> {
  const text = normalize(answer)
  const prior = priorAnswers.map(normalize)
  const hasMisconception = [q.sampleAnswers.wrong, ...q.misconceptions].some(
    (item) => text && normalize(item) === text,
  )
  const rubricHits: string[] = []
  let total = 0,
    earned = 0
  for (const item of q.rubric) {
    const words = [...new Set(item.keywords.map(normalize).filter(Boolean))]
    const matches = words.filter((word) => text.includes(word))
    total += item.weight
    if (!matches.length) continue
    rubricHits.push(item.id)
    const elaborated = words.some(
      (word) => !matches.includes(word) && prior.some((part) => part.includes(word)),
    )
    earned += item.weight * (matches.length >= 2 || words.length === 1 || elaborated ? 1 : 0.7)
  }
  const terms = new Set(
    ragHits.flatMap((hit) => [hit.title, ...hit.keywords, ...hit.keyPoints]).map(normalize),
  )
  const matched = [...terms].filter((word) => word.length >= 2 && text.includes(word))
  const bonus = Math.min(18, matched.length * 3)
  const ungrounded = q.type === '自由提问' && !q.knowledgeIds.length
  const cap = text.length < 5 ? 15 : hasMisconception ? 35 : ungrounded ? 50 : 100
  const correctness = Math.min(cap, Math.round((100 * earned) / (total || 1)) + bonus)
  const markers = [
    '首先',
    '其次',
    '第一',
    '第二',
    '最后',
    '因为',
    '所以',
    '例如',
    '比如',
    '对比',
    '权衡',
    '因此',
  ].filter((k) => text.includes(k)).length
  const logic = Math.min(100, 25 + Math.min(40, Math.round(text.length / 3)) + markers * 10)
  const communication = Math.min(100, 35 + Math.min(45, Math.round(text.length / 2)) + markers * 6)
  const depth = Math.min(100, Math.round(correctness * 0.75 + Math.min(25, text.length / 6)))
  const fit = Math.round(correctness * 0.5 + depth * 0.3 + logic * 0.2)
  const dimensions = { correctness, depth, logic, communication, fit }
  const score = Math.round((40 * correctness + 25 * depth + 15 * logic + 10 * communication + 10 * fit) / 100)
  const missing = q.rubric.filter((item) => !rubricHits.includes(item.id)).map((item) => item.label)
  const reference = ragHits[0]
  const advice = hasMisconception
    ? '请对照参考答案检查前提，再解释推导过程。'
    : missing.length
      ? `建议补充「${missing.slice(0, 2).join('、')}」，再用具体场景验证结论。`
      : '请补充适用边界，并对比一种替代方案。'
  const roleHint =
    mode === 'coaching' && interviewer ? `按${interviewer.name}的关注点练习：${interviewer.style}。` : ''
  return {
    dimensions,
    rubricHits,
    hasMisconception,
    feedback:
      `【本地 RAG 评估】命中 ${rubricHits.length}/${q.rubric.length} 个考察点。` +
      (reference
        ? `关联知识「${reference.title}」，回答匹配 ${matched.length} 个知识词条。`
        : '缺少关联知识，技术结论待核实。') +
      advice +
      roleHint,
    decision: hasMisconception || score < 52 ? 'level_down' : score >= 82 ? 'level_up' : 'follow_up',
    decisionReason: hasMisconception
      ? '回答与已知误区匹配'
      : score >= 82
        ? '继续考察适用边界'
        : '继续核实关键依据与场景细节',
    dynamicFollowUpQuestion: '',
  }
}

export function summarizeByRag(state: State, dimensions: Dimensions) {
  const ranked = [...state.turns].sort((a, b) => a.analysis.totalScore - b.analysis.totalScore)
  const highlights = ranked
    .filter((t) => t.analysis.hitLabels.length && !t.analysis.hasMisconception)
    .reverse()
    .slice(0, 3)
    .map((t) => `「${t.title}」覆盖了${t.analysis.hitLabels.slice(0, 2).join('、')}。`)
  const improvements = ranked
    .filter(
      (t) => t.analysis.totalScore < 80 || t.analysis.missedLabels.length || t.analysis.hasMisconception,
    )
    .slice(0, 3)
    .map(({ title, analysis }) => {
      const focus = analysis.missedLabels.slice(0, 2).join('、') || '关键前提和适用边界'
      const point = analysis.ragHits[0]?.keyPoints[0]
      return `「${title}」建议补充${focus}。` + (point ? `复习要点：${point}` : '请用具体案例说明。')
    })
  const weakest = ranked[0]
  const topic = weakest.analysis.ragHits[0]?.title || weakest.title
  const focus = weakest.analysis.missedLabels[0] || '方案的适用条件与验证方式'
  const exercise =
    dimensions.logic < 60 ? '按结论、依据、例子分三步复述。' : '补充一个反例，说明原结论的适用范围。'
  return {
    summarySource: 'rubric' as const,
    highlights: highlights.length ? highlights : ['本次作答尚未匹配到明确的得分点。'],
    improvements: improvements.length ? improvements : [`围绕「${weakest.title}」${exercise}`],
    recommendation: `先复习「${topic}」，再围绕「${focus}」${exercise}最后重答「${weakest.title}」，对照参考答案查漏补缺。`,
  }
}
