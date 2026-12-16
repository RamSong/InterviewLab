import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {MASK,RuntimeSettingsSchema,type RuntimeSettings,type PublicSettingsView} from '@interviewlab/shared'
import type {Store} from '../database/db'
import {ensure} from '../errors'
import {checkBase} from '../providers/llm'
const groups=['tencent','asr','tts'] as const
export class Settings {
 constructor(private store:Store,private owner:string){}
 private get env(){return this.store.env.defaults}
 private read():RuntimeSettings{
  const row=this.store.db.prepare('SELECT cipher FROM user_settings WHERE owner=?').get(this.owner)
  if(!row)return RuntimeSettingsSchema.parse({asr:this.env.asr,tts:this.env.tts,tencent:{region:this.env.tencent.region}})
  const data=Buffer.from(String(row.cipher),'base64')
  const dec=createDecipheriv('aes-256-gcm',this.store.env.key,data.subarray(0,12))
  dec.setAAD(Buffer.from(this.owner));dec.setAuthTag(data.subarray(12,28))
  return RuntimeSettingsSchema.parse(JSON.parse(Buffer.concat([dec.update(data.subarray(28)),dec.final()]).toString()))
 }
 private merge(input:unknown){
  const previous=this.read()
  if(input===undefined)return previous
  const draft=RuntimeSettingsSchema.parse(input)
  if(draft.decision.apiKey===MASK){
    ensure(previous.decision.baseUrl===draft.decision.baseUrl,'更改决策地址后请重新填写密钥')
    draft.decision.apiKey=previous.decision.apiKey
   }
   if(draft.llm.apiKey===MASK){
   ensure(previous.llm.baseUrl===draft.llm.baseUrl,'更改模型地址后，请重新填写个人 API Key')
   draft.llm.apiKey=previous.llm.apiKey
  }
  for(const k of groups)for(const key of ['secretId','secretKey'] as const)if(draft[k][key]===MASK)draft[k][key]=previous[k][key]
  return draft
 }
 save(input:unknown){
  const s=this.merge(input)
  if(s.decision.useCustom){ensure(s.decision.apiKey&&s.decision.model,'请填写决策模型和个人密钥');checkBase(s.decision.baseUrl,this.env.decision.baseUrl)}
   if(s.llm.useCustom){ensure(s.llm.model,'请填写模型名称');checkBase(s.llm.baseUrl,this.env.llm.baseUrl)}
  for(const k of groups)if(k==='tencent'?s.tencent.useCustom:s[k].useIndependentCreds)ensure(s[k].secretId && s[k].secretKey,'请填写完整的腾讯云 SecretId 和 SecretKey')
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.store.env.key,iv)
  cipher.setAAD(Buffer.from(this.owner))
  const body=Buffer.concat([cipher.update(JSON.stringify(s)),cipher.final()])
  const encrypted=Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64')
  this.store.db.prepare('INSERT OR REPLACE INTO user_settings VALUES(?,?)').run(this.owner,encrypted)
  return this.public()
 }
 reset(){this.store.db.prepare('DELETE FROM user_settings WHERE owner=?').run(this.owner);return this.public()}
 public():PublicSettingsView{
  const s=this.read(),e=this.env
  if(s.llm.apiKey)s.llm.apiKey=MASK
   if(s.decision.apiKey)s.decision.apiKey=MASK
  for(const k of groups)for(const key of ['secretId','secretKey'] as const)if(s[k][key])s[k][key]=MASK
  return {...s,hasEnvDecision:!!(e.decision.apiKey&&e.decision.baseUrl),hasEnvLlm:!!(e.llm.baseUrl&&e.llm.model),hasEnvTencent:!!(e.tencent.secretId&&e.tencent.secretKey),usingCustomLlm:s.llm.useCustom,usingCustomTencent:s.tencent.useCustom,envModel:e.llm.model}
 }
 effective(input?:unknown){
  const s=this.merge(input),e=this.env
  const llm=s.llm.useCustom?s.llm:{...s.llm,baseUrl:e.llm.baseUrl,model:e.llm.model,apiKey:e.llm.apiKey,api:e.llm.api}
  const tencent=s.tencent.useCustom?s.tencent:e.tencent
  function speech<T extends RuntimeSettings['asr']|RuntimeSettings['tts']>(value:T){
   const {appId,secretId,secretKey}=value.useIndependentCreds?value:tencent
   return {...value,region:tencent.region,appId,secretId,secretKey}
  }
  return {debug:s.debug,decision:{...(s.decision.useCustom?s.decision:e.decision),trustedBase:e.decision.baseUrl},llm:{...llm,trustedBase:e.llm.baseUrl},tencent,asr:speech(s.asr),tts:speech(s.tts)}
 }
}
