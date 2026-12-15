import type {FastifyInstance} from 'fastify'
import {CreateInterviewSchema,SubmitAnswerSchema,RevisionSchema} from '@interviewlab/shared'
import type {Store} from '../database/db'
import {Settings} from '../config/settings'
import {ensure} from '../errors'
import {create,view,advance,type Context,type State} from './interview.service'
import {chatCompletionJson} from '../providers/llm'
import {progress,validateProfile} from './users.routes'
import {retrieve} from './knowledge.routes'

type WithId={Params:{id:string}}
export function interviewRoutes(app:FastifyInstance,store:Store,complete?:Context['complete']){
 const locks=new Set<string>()
 function context(owner:string,position:string):Context{
  const bundle = store.assets.byPosition[position]
  ensure(bundle, '该岗位不存在或已停用')
  const config=new Settings(store,owner).effective().llm
  return {meta:store.assets.meta,questions:bundle.questions,weakTopics:progress(store,owner,position).weakTopics,retrieve:(q,ids,p)=>retrieve(store,q,ids,p),complete:complete??((system,prompt)=>chatCompletionJson(config,system,prompt))}
 }
 app.post('/api/v1/interviews',async r=>{
  const cfg=CreateInterviewSchema.parse(r.body);validateProfile(store,cfg)
  const meta=store.assets.meta
  const interviewer = Object.hasOwn(meta.interviewers, cfg.interviewerId) ? meta.interviewers[cfg.interviewerId] : undefined
  ensure(interviewer && (!interviewer.positionIds?.length || interviewer.positionIds.includes(cfg.positionId)), '面试官不适用于该岗位')
  ensure(meta.strategies.some(s => s.id === cfg.strategyId), '面试策略不存在')
  cfg.projectSummary??=store.profile(r.owner).projectSummary
  const state=create(cfg,context(r.owner,cfg.positionId));store.create(r.owner,state);return view(state)
 })
 app.get<WithId>('/api/v1/interviews/:id',async r=>view(store.get<State>('interviews',r.owner,r.params.id)))
 for(const action of ['answer','confirm-round','finish'] as const){
  app.post<WithId>(`/api/v1/interviews/:id/${action}`,async r=>{
   const {id}=r.params,state=store.get<State>('interviews',r.owner,id)
   const input=action==='answer'?SubmitAnswerSchema.parse(r.body):RevisionSchema.parse(r.body)
   if(action==='finish'&&view(state).status==='completed')return view(state)
   ensure(!locks.has(id)&&state.version===input.version&&view(state).status==='in_progress','本轮已处理或正在处理中，请刷新查看进度',409,'STALE_SESSION')
   locks.add(id)
   try{
    const report=await advance(state,action,'answer' in input?SubmitAnswerSchema.parse(input):{},context(r.owner,state.config.positionId))
    store.save(r.owner,state,input.version,report);return view(state)
   }finally{locks.delete(id)}
  })
 }
}
