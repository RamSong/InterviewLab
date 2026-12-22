import type {ServerDebugMeta} from '@interviewlab/shared'
let enabled=false
const listeners=new Set<()=>void>()
const blank=()=>({metrics:{} as Record<string,string>,events:[] as string[]})
let state=blank()
export const debugging=()=>enabled
export const snapshot=()=>state
export function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
function emit(){for(const fn of listeners)fn()}
export function clear(){state=blank();emit()}
export function setDebug(on:boolean){enabled=on;if(!on)clear()}
export function metric(key:string,value:string){
 if(!enabled)return
 state={...state,metrics:{...state.metrics,[key]:value}};emit()
}
export function trace(path:string,ms:number,data?:{debugMeta?:ServerDebugMeta;elapsedMs?:number;latencyMs?:number;ok?:boolean}){
 if(!enabled)return
 const d=data?.debugMeta,decision=d?.decision
 const metrics={...state.metrics,'API 往返':`${ms} ms`}
 const extra:Record<string,string>={}
 if(d){extra['服务端']=`${d.serverMs} ms`;if(d.llmMs!==undefined)extra['模型生成 / 评估']=`${d.llmMs} ms`;if(d.questionSource)extra['题目来源']=({'decision':'智能决策','phase-random':'阶段题库','ai-realtime':'AI 实时生成','ai-generative':'生成式出题','bank-fallback':'AI 降级至题库'})[d.questionSource]}
 if(decision)extra['选题']=`${decision.phase} · ${decision.reason} · ${decision.latencyMs} ms${decision.confidence===undefined?'':` · ${(decision.confidence*100).toFixed(1)}%`}`
 if(path==='/decision/probe')extra['决策探测']=`${data?.ok?'就绪':'不可用'} · ${data?.latencyMs??ms} ms`
 if(path==='/positions/generate')extra['岗位生成']=`${data?.elapsedMs??ms} ms`
 state={metrics:{...metrics,...extra},events:[`${path.split('?')[0].replace(/\/[0-9a-f-]{36}/g,'')} · ${ms} ms${data?'':' · 失败'}`,...state.events].slice(0,8)};emit()
}
