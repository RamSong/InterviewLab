import {Agent,request} from 'undici'
import {lookup} from 'node:dns'
import {isIP} from 'node:net'
import ip from 'ipaddr.js'
import {z} from 'zod'
import type {RuntimeSettings} from '@interviewlab/shared'
import {AppError,ensure} from '../errors'

type Config=RuntimeSettings['llm'] & {trustedBase:string|string[]}
const publicAddress=(address:string)=>ip.process(address).range()==='unicast'
export function trustedUrl(value:string,trusted:string|string[]){return Array.isArray(trusted)?trusted.includes(value):value===trusted}
export function checkWsUrl(value:string,trusted:string|string[]){
 ensure(URL.canParse(value),'请检查 WebSocket 地址')
 const url=new URL(value)
 ensure(!url.username&&!url.password&&!url.search&&!url.hash&&['ws:','wss:'].includes(url.protocol),'WebSocket 地址不能包含凭据、查询参数或片段')
 if(!trustedUrl(value,trusted)){
  const host=url.hostname.replace(/^\[|\]$/g,'')
  ensure(url.protocol==='wss:'&&(!isIP(host)||publicAddress(host))&&!/^localhost\.?$/i.test(host),'请使用公网 WSS 或管理员配置的完整地址')
 }
 return url.href
}
export function checkBase(value:string,trusted:string|string[]){
 ensure(URL.canParse(value),'请检查模型服务地址')
 const url=new URL(value)
 ensure(!url.username&&!url.password&&!url.search&&!url.hash&&['https:','http:'].includes(url.protocol),'模型地址不能包含凭据、查询参数或片段')
 if(!trustedUrl(value,trusted)){
  const host=url.hostname.replace(/^\[|\]$/g,'')
  ensure(url.protocol==='https:'&&(!isIP(host)||publicAddress(host))&&!/^localhost\.?$/i.test(host),'个人接口请使用公网 HTTPS 地址或管理员配置的模型地址')
 }
 return url.href.replace(/\/+$/,'').replace(/\/(chat\/completions|responses|models)$/,'')
}
// Check DNS at connection time. The socket uses the vetted addresses directly.
const poolOptions={keepAliveTimeout:60000,keepAliveMaxTimeout:120000,connections:32}
const trustedPool=new Agent(poolOptions)
export const publicLookup:import('node:net').LookupFunction=(host,options,cb)=>{
 lookup(host,{all:true},(err,records)=>{
  if(err||!records.length||records.some(r=>!publicAddress(r.address)))return cb(err||new Error('Invalid address'),'',0)
  if(options.all)cb(null,records);else cb(null,records[0].address,records[0].family)
 })
}
const publicPool=new Agent({...poolOptions,connect:{lookup:publicLookup}})
export function dispatcher(config:Pick<Config,'baseUrl'|'trustedBase'>){return trustedUrl(config.baseUrl,config.trustedBase)?trustedPool:publicPool}
async function invoke(config:Config,suffix:string,body?:unknown){
 const endpoint=checkBase(config.baseUrl,config.trustedBase)+'/'+suffix
 const agent=dispatcher(config)
 try{
  const res=await request(endpoint,{dispatcher:agent,method:body?'POST':'GET',headers:{'content-type':'application/json',...(config.apiKey?{authorization:`Bearer ${config.apiKey}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(config.timeoutSec*1000)})
  if(res.statusCode!==200){await res.body.dump({limit:4096});throw new AppError(`模型接口返回 HTTP ${res.statusCode}，请检查地址、密钥和模型权限`,502,'LLM_HTTP')}
  const chunks:Buffer[]=[];let size=0
  for await (const chunk of res.body){size+=chunk.length;ensure(size<4_194_304,'模型返回内容过大',502);chunks.push(chunk)}
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown
 }catch(error){
  if(error instanceof AppError)throw error
  throw new AppError('模型连接失败，请检查网络、超时和服务地址',502,'LLM_UNAVAILABLE')
 }
}
export async function listModels(c:Config){
 const result=z.object({data:z.array(z.object({id:z.string()}))}).safeParse(await invoke(c,'models'))
 ensure(result.success,'模型列表格式不兼容',502);return result.data.data.map(m=>m.id)
}
const ResponseSchema=z.object({choices:z.array(z.object({message:z.object({content:z.string().nullish()})})).optional(),output_text:z.string().optional(),output:z.array(z.object({type:z.string(),content:z.array(z.object({type:z.string(),text:z.string().optional()})).optional()})).optional()})
const modelNames=new Map<string,string>()
export async function chatCompletionText(c:Config,system:string,prompt:string){
 ensure(c.model && c.baseUrl,'尚未配置大语言模型',503,'LLM_MISSING')
 const messages=[{role:'system',content:[system,c.systemPromptExtra].filter(Boolean).join('\n')},{role:'user',content:prompt}],responses=c.api==='responses'
 const key=`${c.baseUrl}::${c.model}`
 const call=(model:string)=>invoke(c,responses?'responses':'chat/completions',{
  model,[responses?'input':'messages']:messages,
  ...(c.maxOutputTokens?{[responses?'max_output_tokens':c.maxTokensField]:c.maxOutputTokens}:{}),
  ...(c.reasoningEffort?responses?{reasoning:{effort:c.reasoningEffort}}:{reasoning_effort:c.reasoningEffort}:{})
 })
 const requested=modelNames.get(key)??c.model
 const data=await call(requested).catch(async error=>{
  if(!(error instanceof AppError)||error.code!=='LLM_HTTP'||!error.message.includes('404'))throw error
  const match=(await listModels(c)).find(m=>m.toLowerCase()===c.model.toLowerCase())
  if(!match||match===requested)throw error
  const reply=await call(match)
  if(modelNames.size>=128)modelNames.clear()
  modelNames.set(key,match)
  return reply
 })
 const parsed=ResponseSchema.safeParse(data)
 ensure(parsed.success,'模型返回格式不兼容',502)
 const d=parsed.data
 const text=(responses?d.output_text||d.output?.filter(m=>m.type==='message').flatMap(m=>m.content?.filter(t=>t.type==='output_text').map(t=>t.text)||[]).join(''):d.choices?.[0]?.message.content)?.replace(/<think>[\s\S]*?<\/think>/gi,'').trim()
 ensure(text,'没有收到可见的模型回复，请调整输出上限或检查模型',502,'LLM_EMPTY');return text
}
export async function chatCompletionJson(c:Config,system:string,prompt:string):Promise<unknown>{
 const text=await chatCompletionText(c,system,prompt)
 return JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1))
}
