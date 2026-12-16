// Explicit opt-in. Use actual providers, an ephemeral DB and synthetic input only.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {RuntimeSettingsSchema} from '@interviewlab/shared'
import {buildApp} from '../src/app'
import {loadEnv} from '../src/config/env'
import type {WebSocket} from 'ws'
const env=loadEnv();env.db=':memory:';env.defaults.tencent.appId=''
const app=await buildApp(env)
let cookie=''
async function call(path:string,payload?:object){
 const res=await app.inject({url:'/api/v1'+path,method:payload?'POST':'GET',headers:{cookie},payload})
 if(res.headers['set-cookie'])cookie=String(res.headers['set-cookie']).split(';')[0]
 if(res.statusCode!==200)throw new Error(path+' '+res.json().error?.message)
 return res.json().data
}
async function stream(ws:WebSocket,pcm:Buffer){
 return new Promise<string>((resolve,reject)=>{
  const timeout=setTimeout(()=>{ws.terminate();reject(new Error('stream timed out'))},30000)
  ws.on('message',async raw=>{
   const msg=JSON.parse(raw.toString());if(msg.type==='ready'){
    for(let p=0;p<pcm.length && ws.readyState===1;p+=1920){ws.send(pcm.subarray(p,p+1920));await delay(60)}
    if(ws.readyState===1)ws.send(JSON.stringify({type:'end'}))
   }
   if(msg.type==='error')reject(new Error(msg.message))
   if(msg.type==='final'){clearTimeout(timeout);resolve(msg.text)}
  });ws.on('error',reject);ws.once('close',()=>{clearTimeout(timeout);reject(new Error('closed before final'))})
 })
}
try{
 assert.equal((await call('/health')).status,'ok')
 const {appId}=await call('/settings/query-appid',{});assert.ok(/^\d+$/.test(appId));console.log('CAM lookup OK')
 const speech=await call('/speech/tts',{text:'你好，欢迎参加模拟面试。',settings:RuntimeSettingsSchema.parse({tts:{codec:'wav',sampleRate:16000,voiceType:101016}})})
 const wav=Buffer.from(speech.audioBase64,'base64');assert.ok(wav.length>10000);console.log('TTS WAV bytes',wav.length)
 const {text}=await call('/speech/asr',{audioBase64:speech.audioBase64,format:'wav'});assert.ok(text.includes('面试'));console.log('Sentence recognition OK')
 const start=wav.indexOf('data')+8;assert.ok(start>8)
 const result=await stream(await app.injectWS('/ws/v1/asr',{headers:{cookie}}),wav.subarray(start));assert.ok(result.includes('面试'));console.log('Streaming ASR final OK')
 const {models}=await call('/settings/llm-models',{});assert.ok(models.length);console.log('Available models',models.length)
 const {reply,elapsedMs}=await call('/settings/test-llm',{message:'请只回复 OK'});assert.ok(reply.trim());console.log('Visible LLM reply in ms',elapsedMs)
 const session=await call('/interviews',{mode:'coaching',positionId:'java-backend',practice:'topic',questionId:'q-java-db-01'});const path='/interviews/'+session.id
 const evaluated=await call(path+'/answer',{version:0,answer:'B+ 树的非叶节点只保存索引键和指针，扇出大，树高低，一次查询的磁盘读取就少。'})
 assert.equal(evaluated.coachAnalysis.source,'llm');assert.ok(evaluated.coachAnalysis.feedback);console.log('LLM evaluation OK',evaluated.coachAnalysis.decision)
 await call(path+'/finish',{version:1});const report=await call('/reports/'+session.id);assert.equal(report.summarySource,'llm');console.log('LLM report OK')
}finally{await app.close()}
