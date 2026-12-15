import {z} from 'zod'
import type {FastifyInstance} from 'fastify'
import type {ReportDto,ReportSummary} from '@interviewlab/shared'
import type {Store} from '../database/db'
export function summary(report:ReportDto):ReportSummary{
 const {id,date,config,positionName,durationSec,overallScore,grade,dimensions,weakTopics,turnCount}=report
 return {id,date,config,positionName,durationSec,overallScore,grade,dimensions,weakTopics,turnCount}
}
export function reportRoutes(app:FastifyInstance,store:Store){
 app.get('/api/v1/reports',async r=>{
  const {positionId,q,mode}=z.object({positionId:z.string().optional(),q:z.string().max(256).default(''),mode:z.enum(['coaching','simulation']).optional()}).parse(r.query)
  return store.reports(r.owner,positionId).filter(i=>(!mode||i.config.mode===mode)&&[i.date,i.positionName,...i.turns.map(t=>t.question)].join(' ').toLowerCase().includes(q.toLowerCase())).map(summary)
 })
 app.get<{Params:{id:string}}>('/api/v1/reports/:id',async r=>store.get<ReportDto>('reports',r.owner,r.params.id))
}
