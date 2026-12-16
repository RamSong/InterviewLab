import {z} from 'zod'
import type {FastifyInstance} from 'fastify'
import {ProfileSchema,dimensionNames,type Dashboard,type ReportDto,type Dimensions,type Progress,type WeakTopic,type UserProfile} from '@interviewlab/shared'
import type {Store} from '../database/db'
import {ensure} from '../errors'
import {summary} from './reports.routes'
// Resolve retired shared questions only when building the practice list. Reports stay immutable.
const legacyQuestionMap: Record<string, Record<string, string>> = {
  'java-backend': { 'q-common-proj-01': 'q-java-proj-01', 'q-common-hr-01': 'q-java-hr-01', 'q-net-https-01': 'q-java-https-01', 'q-net-tcp-02': 'q-java-tcp-02' },
  'web-frontend': { 'q-common-proj-01': 'q-fe-proj-01', 'q-common-hr-01': 'q-fe-hr-01', 'q-net-https-01': 'q-fe-https-01', 'q-net-tcp-02': 'q-fe-tcp-02' },
  'ai-algorithm': { 'q-common-proj-01': 'q-ai-proj-01', 'q-common-hr-01': 'q-ai-hr-01' },
}
const avg=(scores:number[])=>Math.round(scores.reduce((sum,s)=>sum+s,0)/scores.length)
export function validateProfile(store:Store,owner:string,p:Pick<UserProfile,'positionId'|'candidateId'|'companyId'>){
 const meta=store.assetsFor(owner).meta
 ensure(Object.hasOwn(meta.positions,p.positionId)&&meta.companies.some(c=>c.id===p.companyId)&&meta.candidates.some(c=>c.id===p.candidateId),'岗位、企业或候选人级别不存在')
}

function positionStats(store: Store, owner: string) {
  const allReports = store.reports(owner)
  const assets=store.assetsFor(owner)
  const ids = Object.keys(assets.meta.positions)
  const positionCounts = Object.fromEntries(ids.map(id => [id, 0]))
  const firstSeen = new Map<string, number>()
  // Reports arrive newest first. Stable ordering preserves the catalog order for empty positions.
  allReports.forEach(({ config }, index) => {
    const id = config.positionId
    if (!Object.hasOwn(positionCounts, id)) return
    if (!firstSeen.has(id)) firstSeen.set(id, index)
    positionCounts[id]++
  })
  const [topPositionId] = ids.sort((a, b) => positionCounts[b] - positionCounts[a] ||
    (firstSeen.get(a) ?? allReports.length) - (firstSeen.get(b) ?? allReports.length))
  return { allReports, positionCounts, topPositionId, assets }
}

function reportStats(assets: Store['assets'], reports: ReportDto[]) {
  const topics = new Map<string, WeakTopic>()
  for (const report of reports) {
    const positionId = report.config.positionId
    const bundle = assets.byPosition[positionId]
    if (!bundle) continue
    const currentId = (id: string) => legacyQuestionMap[positionId]?.[id] ?? id
    // Only use the latest attempt per question, including its follow-ups.
    for (const turn of report.turns) {
      const questionId = currentId(turn.questionId)
      if (topics.has(questionId) || !bundle.questions.some(q => q.id === questionId)) continue
      const scores = report.turns.filter(t => currentId(t.questionId) === questionId).map(t => t.analysis.totalScore)
      topics.set(questionId, { questionId, positionId, title: turn.title, score: avg(scores) })
    }
  }
  return {
    count: reports.length,
    average: reports.length ? avg(reports.map(r => r.overallScore)) : null,
    minutes: Math.round(reports.reduce((n, r) => n + r.durationSec, 0) / 60),
    recent: reports.slice(0, 4).map(summary),
    weakTopics: [...topics.values()].filter(t => t.score < 80).sort((a,b) => a.score - b.score).slice(0, 5),
  }
}

function dashboardSummary(store: Store, owner: string): Dashboard {
  const { allReports, positionCounts, topPositionId, assets } = positionStats(store, owner)
  return { ...reportStats(assets, allReports), positionCounts, topPositionId }
}

export function progress(store: Store, owner: string, position?: string): Progress {
  const { allReports, positionCounts, topPositionId, assets } = positionStats(store, owner)
  const positionId = position || topPositionId
  const role = assets.meta.positions[positionId]
  ensure(Object.hasOwn(assets.meta.positions, positionId), '岗位不存在')
  const reports = allReports.filter(r => r.config.positionId === positionId)
  const turns = reports.flatMap(r => r.turns)
  const dimensions = reports.length ? Object.fromEntries((Object.keys(dimensionNames) as (keyof Dimensions)[])
    .map(d => [d, avg(reports.map(r => r.dimensions[d]))])) as Dimensions : null
  return {
    ...reportStats(assets, reports), positionId, positionCounts, dimensions,
    trend: reports.slice(0, 30).reverse().map(summary),
    competencies: role.competencies.map(({ id, name }) => {
      const scores = turns.filter(t => t.competencyId === id).map(t => t.analysis.totalScore)
      return { id, name, score: scores.length ? avg(scores) : null }
    }),
  }
}

export function userRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/profile', async r => store.profile(r.owner))
  app.put('/api/v1/profile', async r => {
    const owner=r.owner, p = ProfileSchema.parse(r.body)
    if (!store.assetsFor(owner).byPosition[p.positionId]) p.positionId = Object.keys(store.assetsFor(owner).meta.positions)[0]
    validateProfile(store, r.owner, p)
    store.saveProfile(r.owner, p)
    return p
  })
  app.get('/api/v1/dashboard', async r => dashboardSummary(store, r.owner))
  app.get('/api/v1/progress', async r => {
    const { positionId } = z.object({ positionId: z.string().optional() }).parse(r.query)
    return progress(store, r.owner, positionId)
  })
}
