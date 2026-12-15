import {z} from 'zod'
import type {FastifyInstance} from 'fastify'
import {ProfileSchema,dimensionNames,type Dimensions,type Progress,type WeakTopic,type UserProfile} from '@interviewlab/shared'
import type {Store} from '../database/db'
import {ensure} from '../errors'
import {summary} from './reports.routes'
const avg=(scores:number[])=>Math.round(scores.reduce((sum,s)=>sum+s,0)/scores.length)
export function validateProfile(store:Store,p:Pick<UserProfile,'positionId'|'candidateId'|'companyId'>){
 const meta=store.assets.meta
 ensure(Object.hasOwn(meta.positions,p.positionId)&&meta.companies.some(c=>c.id===p.companyId)&&meta.candidates.some(c=>c.id===p.candidateId),'岗位、企业或候选人级别不存在')
}
export function progress(store:Store,owner:string,position:string):Progress{
 const role=store.assets.meta.positions[position];ensure(Object.hasOwn(store.assets.meta.positions,position),'岗位不存在')
 const reports=store.reports(owner,position),turns=reports.flatMap(i=>i.turns),count=reports.length
 const topics=new Map<string,WeakTopic>()
 for(const report of reports)for(const turn of report.turns){
  if(!store.assets.questions.some(q=>q.id===turn.questionId)||topics.has(turn.questionId))continue
  const scores=report.turns.filter(t=>t.questionId===turn.questionId).map(t=>t.analysis.totalScore)
  topics.set(turn.questionId,{questionId:turn.questionId,positionId:position,title:turn.title,score:avg(scores)})
 }
 const dimensions=count?Object.fromEntries((Object.keys(dimensionNames) as (keyof Dimensions)[]).map(d=>[d,avg(reports.map(i=>i.dimensions[d]))])) as Dimensions:null
 return {count,average:count?avg(reports.map(i=>i.overallScore)):null,minutes:Math.round(reports.reduce((n,i)=>n+i.durationSec,0)/60),recent:reports.slice(0,4).map(summary),weakTopics:[...topics.values()].filter(t=>t.score<80).sort((a,b)=>a.score-b.score).slice(0,5),trend:reports.slice(0,30).reverse().map(summary),dimensions,competencies:role.competencies.map(({id,name})=>{
  const scores=turns.filter(t=>t.competencyId===id).map(t=>t.analysis.totalScore)
  return {id,name,score:scores.length?avg(scores):null}
 })}
}
export function userRoutes(app:FastifyInstance,store:Store){
 app.get('/api/v1/profile',async r=>store.profile(r.owner))
 app.put('/api/v1/profile',async r=>{const p=ProfileSchema.parse(r.body);validateProfile(store,p);store.saveProfile(r.owner,p);return p})
 app.get('/api/v1/dashboard',async r=>{
  const {count,average,minutes,recent,weakTopics}=progress(store,r.owner,store.profile(r.owner).positionId)
  return {count,average,minutes,recent,weakTopics}
 })
 app.get('/api/v1/progress',async r=>progress(store,r.owner,z.object({positionId:z.string().optional()}).parse(r.query).positionId||store.profile(r.owner).positionId))
}
