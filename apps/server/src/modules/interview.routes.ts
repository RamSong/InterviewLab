import {decideBankQuestion} from '../providers/decision'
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
 function context(owner:string,position:string,weak=false):Context{
  const assets=store.assetsFor(owner),bundle=assets.byPosition[position]
  ensure(bundle,'该岗位不存在或已停用')
  const {llm,decision,debug}=new Settings(store,owner).effective()
  const hasLlm = Boolean(complete || (llm.baseUrl && llm.model))
  const ctx:Context={hasLlm,meta:assets.meta,questions:bundle.questions,weakTopics:weak?progress(store,owner,position).weakTopics:[],
   debug:debug.enabled?{serverMs:0}:undefined,
   retrieve:(q,ids,p)=>retrieve(assets,q,ids,p),
   decideQuestion:decision.apiKey&&decision.baseUrl?(input,qs)=>decideBankQuestion(decision,input,qs):undefined,
   complete:async(system,prompt)=>{
    const start=ctx.debug?performance.now():0
    try{return await (complete?complete(system,prompt):chatCompletionJson(llm,system,prompt))}
    finally{if(ctx.debug)ctx.debug.llmMs=(ctx.debug.llmMs??0)+Math.round(performance.now()-start)}
   }}
  return ctx
 }
 function response(state:State,ctx:Context,start:number){
  if(ctx.debug){ctx.debug.serverMs=Math.round(performance.now()-start);ctx.debug.questionMode=state.config.questionMode??'bank'}
  return view(state,ctx.debug)
 }
 app.post('/api/v1/interviews',async r=>{
  const start=performance.now()
  const cfg=CreateInterviewSchema.parse(r.body);validateProfile(store,r.owner,cfg)
  const meta=store.assetsFor(r.owner).meta
  const interviewer = Object.hasOwn(meta.interviewers, cfg.interviewerId) ? meta.interviewers[cfg.interviewerId] : undefined
  ensure(interviewer && (!interviewer.positionIds?.length || interviewer.positionIds.includes(cfg.positionId)), '面试官不适用于该岗位')
  ensure(meta.strategies.some(s => s.id === cfg.strategyId), '面试策略不存在')
  cfg.projectSummary??=store.profile(r.owner).projectSummary
  const ctx=context(r.owner,cfg.positionId,cfg.practice==='weak')
  const state=await create(cfg,ctx);store.create(r.owner,state);return response(state,ctx,start)
 })
 app.get<WithId>('/api/v1/interviews/:id',async r=>view(store.get<State>('interviews',r.owner,r.params.id)))
 for(const action of ['answer','confirm-round','finish'] as const){
  app.post<WithId>(`/api/v1/interviews/:id/${action}`,async r=>{
   const start=performance.now()
   const {id}=r.params,state=store.get<State>('interviews',r.owner,id)
   const input=action==='answer'?SubmitAnswerSchema.parse(r.body):RevisionSchema.parse(r.body)
   if(action==='finish'&&view(state).status==='completed')return view(state)
   ensure(!locks.has(id)&&state.version===input.version&&view(state).status==='in_progress','本轮已处理或正在处理中，请刷新查看进度',409,'STALE_SESSION')
   locks.add(id)
   try{
    const ctx=context(r.owner,state.config.positionId)
    const report=await advance(state,action,'answer' in input?SubmitAnswerSchema.parse(input):{},ctx)
    store.save(r.owner,state,input.version,report);return response(state,ctx,start)
   }finally{locks.delete(id)}
  })
 }
}
