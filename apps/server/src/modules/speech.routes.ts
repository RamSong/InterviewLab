import {AsrSchema,TtsSchema,RuntimeSettingsSchema} from '@interviewlab/shared'
import type {FastifyInstance} from 'fastify'
import {Settings} from '../config/settings'
import type {Store} from '../database/db'
import {attachRealtimeAsrWebSocket,recognizeSentence} from '../providers/asr'
import {synthesizeSpeech} from '../providers/tts'
import {ensure,AppError} from '../errors'
const preview={settings:RuntimeSettingsSchema.optional()}
export function speechRoutes(app:FastifyInstance,store:Store){
 app.post('/api/v1/speech/asr',{bodyLimit:3400000},async r=>{
  const {audioBase64,format,settings}=AsrSchema.extend(preview).parse(r.body)
  const config=new Settings(store,r.owner).effective(settings).asr
  ensure(config.enabled && config.secretId && config.secretKey,'请启用并配置语音识别')
  ensure(config.engineType!=='16k_zh_large','一句话识别请选择通用中文或英语引擎')
  try{return {text:await recognizeSentence(audioBase64,format,config)}}catch{throw new AppError('识别失败，请检查语音长度、格式和腾讯云权限',502,'ASR_FAILED')}
 })
 app.post('/api/v1/speech/tts',async r=>{
  const {text,settings}=TtsSchema.extend(preview).parse(r.body)
  const config=new Settings(store,r.owner).effective(settings).tts
  ensure(config.enabled&&config.secretId&&config.secretKey,'请启用并配置语音合成')
  try{return await synthesizeSpeech(text,config)}catch{throw new AppError('合成失败，请检查音色、采样率和腾讯云权限',502,'TTS_FAILED')}
 })
 app.get('/ws/v1/asr',{websocket:true},(client,r)=>{
  const config=new Settings(store,r.owner).effective().asr
  if(!config.enabled||!config.secretId||!config.secretKey){client.send(JSON.stringify({type:'error',message:'请启用并配置语音识别'}));client.close();return}
  attachRealtimeAsrWebSocket(client,config)
 })
}
