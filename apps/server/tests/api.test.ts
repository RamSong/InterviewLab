import assert from 'node:assert/strict'
import test from 'node:test'
import {cpSync,writeFileSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {PositionBundleSchema,type PositionBundle} from '@interviewlab/shared'
import {buildApp} from '../src/app'
import {loadEnv} from '../src/config/env'
import {Settings} from '../src/config/settings'
import {catalog,Store} from '../src/database/db'
import {progress} from '../src/modules/users.routes'
import {MASK,RuntimeSettingsSchema} from '@interviewlab/shared'
const env=()=>loadEnv(process.cwd(),{DATABASE_PATH:':memory:',TENCENTCLOUD_SECRET_ID:'test-global',TENCENTCLOUD_SECRET_KEY:'test-secret',INTERVIEWLAB_LLM_API_KEY:'private-env-key'})
function client(app:Awaited<ReturnType<typeof buildApp>>,initial=''){
 let cookie=initial
 const call=async (url:string,payload?:object,status=200,method:'GET'|'POST'|'PUT'|'DELETE'=payload?'POST':'GET')=>{
  const res=await app.inject({url:'/api/v1'+url,method,payload,headers:{cookie}})
  if(res.headers['set-cookie'])cookie=String(res.headers['set-cookie']).split(';')[0]
  assert.equal(res.statusCode,status,url+' '+res.statusCode+' '+(res.json().error?.message??''));assert.equal(res.json().success,status<300);assert.ok(res.json().requestId)
  return res.json().data
 }
 return {call,cookie:()=>cookie}
}
const config={positionId:'java-backend',mode:'coaching'}

test('health, scoped knowledge and retrieval, missing routes, cross-origin writes',async t=>{
 const app=await buildApp(env());t.after(()=>app.close());const {call}=client(app)
 assert.equal((await call('/health')).status,'ok');assert.equal((await call('/dashboard')).count,0)
 const questions=await call('/questions?positionId=web-frontend');assert.ok(questions.length>=5);assert.ok(questions.every((q:{positionIds:string[]})=>q.positionIds.includes('web-frontend')))
 const hits=await call('/retrieve',{query:'InnoDB B+树 叶子节点 磁盘',preferredIds:['kb-mysql-bplus']});assert.equal(hits[0].id,'kb-mysql-bplus');assert.ok(hits[0].source)
 await call('/missing',undefined,404);await call('/interviews',{...config,positionId:'constructor'},400)
 assert.equal((await app.inject({url:'/api/v1/settings/reset',method:'POST',headers:{origin:'https://other.example'},payload:{}})).statusCode,403)
})
test('settings and profile survive restart, authenticated cookie boundaries, no plain text secrets',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'il-'));const load=()=>loadEnv(process.cwd(),{DATA_DIR:dir,LLM_API_KEY:'server-only'})
 let app=await buildApp(load());t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})})
 const a=client(app);await a.call('/profile',{name:'小林'},200,'PUT')
 const s=await a.call('/settings');assert.ok(!JSON.stringify(s).includes('server-only'))
 assert.equal(s.tts.autoPlay, true)
 s.tts.autoPlay = false
 Object.assign(s.llm,{useCustom:true,baseUrl:'https://model.example/v1',apiKey:'private-test-value',model:'personal'})
 const saved=await a.call('/settings',s,200,'PUT');assert.equal(saved.llm.apiKey,MASK)
 saved.llm.model='edited';await a.call('/settings',saved,200,'PUT')
 saved.llm.baseUrl='https://second.example';await a.call('/settings',saved,400,'PUT')
 saved.llm.apiKey='';saved.llm.baseUrl='http://127.0.0.1:3000';await a.call('/settings',saved,400,'PUT')
 await app.close();assert.ok(!readFileSync(load().db).includes('private-test-value'));app=await buildApp(load())
 const b=client(app,a.cookie());assert.equal((await b.call('/profile')).name,'小林');assert.equal((await b.call('/settings')).llm.model,'edited')
 assert.equal((await b.call('/settings')).tts.autoPlay, false)
 const other=client(app,a.cookie()+'tamper');assert.equal((await other.call('/settings')).llm.apiKey,'');assert.notEqual((await other.call('/profile')).name,'小林')
 assert.equal((await b.call('/settings/reset',{})).llm.useCustom,false)
})
test('independent and custom credentials cannot inherit secrets from env',()=>{
 const store=new Store(env());try{
 store.profile('owner');const prefs=new Settings(store,'owner');const draft=RuntimeSettingsSchema.parse({})
 assert.equal(prefs.effective().tts.secretId,'test-global');draft.tencent.useCustom=true;draft.tencent.secretId='personal';draft.tencent.secretKey='personal-speech';draft.asr.useIndependentCreds=true
 assert.equal(prefs.effective(draft).tts.secretId,'personal');assert.equal(prefs.effective(draft).asr.secretKey,'');assert.throws(()=>prefs.save(draft))
 draft.asr.secretId='asr-id';draft.asr.secretKey='asr-secret';draft.llm.useCustom=true;draft.llm.baseUrl='https://example.org/v1';draft.llm.model='m';const masked=prefs.save(draft);prefs.save(masked)
 assert.equal(prefs.effective().llm.apiKey,'');assert.equal(prefs.effective().asr.secretKey,'asr-secret');assert.equal(masked.asr.secretId,MASK)
 }finally{store.db.close()}
})
test('simulation hides evaluation, rejects stale answers and persists scoped report',async t=>{
 const app=await buildApp(env());t.after(()=>app.close());const {call}=client(app),other=client(app)
 const session=await call('/interviews',{...config,mode:'simulation'});const url='/interviews/'+session.id
 await other.call(url,undefined,404);await call(url+'/finish',{version:0},400)
 const input={version:0,answer:'不知道'};const next=await call(url+'/answer',input);assert.equal(next.version,1);assert.equal(next.history.length,1)
 assert.doesNotMatch(JSON.stringify(await call(url)),/coachAnalysis|totalScore|sampleAnswer|rubric|ragHits|feedback|queue/)
 await call(url+'/answer',input,409);const done=await call(url+'/finish',{version:1});await call(url+'/finish',{version:1});assert.equal(done.reportId,session.id)
 const report=await call('/reports/'+session.id);assert.equal(report.turns.length,1);assert.equal(report.turns[0].analysis.source,'rubric');assert.ok(report.turns[0].analysis.ragHits.length)
 await other.call('/reports/'+session.id,undefined,404);assert.equal((await other.call('/reports')).length,0);assert.equal((await call('/progress?positionId=web-frontend')).count,0)
 assert.equal((await call('/dashboard')).count,1);assert.equal((await call('/interviews',{...config,practice:'weak'})).current.questionId,session.current.questionId)
})
test('coaching replaces drafts, confirms once, ends with pending answer included',async t=>{
 const app=await buildApp(env());t.after(()=>app.close());const {call}=client(app);const s=await call('/interviews',config);const url='/interviews/'+s.id
 const first=await call(url+'/answer',{version:0,answer:'不知道'});assert.equal(first.history.length,0)
 const answer=first.coachAnalysis.sampleAnswer;const better=await call(url+'/answer',{version:1,isRevision:true,answer});assert.equal(better.coachAnalysis.prevScore,first.coachAnalysis.totalScore);assert.ok(better.coachAnalysis.totalScore>first.coachAnalysis.totalScore)
 const follow=await call(url+'/confirm-round',{version:2});assert.equal(follow.history[0].answer,answer);assert.equal(follow.current.followUp,1);await call(url+'/confirm-round',{version:2},409)
 await call(url+'/answer',{version:3,answer:'再举一个例子'});await call(url+'/finish',{version:4});const report=await call('/reports/'+s.id);assert.equal(report.turns.length,2);assert.equal(report.turns[1].question,follow.current.question)
})
test('structured model response and end of queue generate a single complete report',async t=>{
 const app=await buildApp(env(),async (_system,prompt)=>JSON.parse(prompt).turns?{highlights:['有依据'],improvements:['补充例子'],recommendation:'练习复述'}:{dimensions:{correctness:80,depth:80,logic:80,communication:80,fit:80},rubricHits:['r1'],hasMisconception:false,feedback:'依据明确',decision:'next_topic',decisionReason:'继续',dynamicFollowUpQuestion:''})
 t.after(()=>app.close());const {call}=client(app);let s=await call('/interviews',{...config,mode:'simulation',projectSummary:'订单服务'});const url='/interviews/'+s.id
 for(let i=0;i<4;i++)s=await call(url+'/answer',{version:i,answer:'我先解释原理'})
 assert.equal(s.status,'completed');const report=await call('/reports/'+s.id);assert.equal(report.summarySource,'llm');assert.equal(report.overallScore,80);assert.ok(report.turns[2].question.includes('订单服务'))
})

test('both interview modes preserve standard and immersive interaction across a refresh', async t => {
  const app = await buildApp(env())
  t.after(() => app.close())
  const { call } = client(app)
  for (const mode of ['simulation', 'coaching']) {
    for (const interaction of ['standard', 'immersive', 'voice', 'text']) {
      const session = await call('/interviews', { ...config, mode, interaction })
      const restored = await call('/interviews/' + session.id)
      assert.equal(restored.config.interaction, interaction)
      assert.equal(restored.config.mode, mode)
    }
  }
  assert.equal((await call('/interviews', config)).config.interaction, 'standard')
  await call('/interviews', { ...config, interaction: 'unknown' }, 400)
})


test('position bundles isolate questions, knowledge and preferred retrieval hits', async t => {
  const settings = env()
  const assets = catalog(settings.knowledge)
  const app = await buildApp(settings)
  t.after(() => app.close())
  const { call } = client(app)
  const enabled = assets.index.positions.filter(p => p.enabled).map(p => p.id)
  assert.deepEqual(Object.keys((await call('/meta')).positions), enabled)
  const asIds = (rows: { id: string }[]) => rows.map(row => row.id)
  const preferredIds = ['kb-java-star', 'kb-fe-star', 'kb-ai-star']
  for (const id of ['java-backend', 'web-frontend', 'ai-algorithm']) {
    const bundle = assets.byPosition[id]
    const questions = await call('/questions?positionId=' + id)
    const knowledge = await call('/knowledge?positionId=' + id)
    assert.deepEqual(asIds(questions), asIds(bundle.questions))
    assert.deepEqual(asIds(knowledge), asIds(bundle.knowledge))
    for (const q of questions) {
      assert.deepEqual(q.positionIds, [id])
      assert.deepEqual(q.competencyByPosition, { [id]: q.competencyId })
      for (const k of q.knowledgeIds) assert.ok(asIds(knowledge).includes(k))
    }
    const local = preferredIds.filter(k => asIds(knowledge).includes(k))
    assert.equal(local.length, 1)
    assert.deepEqual(asIds(await call('/retrieve', { positionId: id, preferredIds })), local)
  }
  assert.deepEqual(asIds(await call('/retrieve', { preferredIds })).sort(), [...preferredIds].sort())
  assert.deepEqual(asIds(await call('/knowledge')), asIds(assets.knowledge))
  assert.deepEqual(asIds(await call('/questions')), asIds(assets.questions))
  assert.deepEqual(await call('/knowledge?positionId=constructor'), [])
})

function tempCatalog() {
  const settings = env()
  const dir = mkdtempSync(join(tmpdir(), 'il-catalog-'))
  cpSync(settings.knowledge, dir, { recursive: true })
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  const write = (name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data))
  return { settings: { ...settings, knowledge: dir }, dir, read, write, clean: () => rmSync(dir, { recursive: true, force: true }) }
}

test('catalog rejects foreign references, duplicate ids, invalid weights and escaping paths', t => {
  const { dir, read, write, clean } = tempCatalog()
  t.after(clean)
  const path = 'positions/web-frontend.json'
  const original = read(path)
  for (const id of ['kb-mysql-bplus', 'missing']) {
    const b = structuredClone(original)
    b.questions[0].knowledgeIds = [id]
    write(path, b)
    assert.throws(() => catalog(dir), /本岗位知识/)
  }
  const b = structuredClone(original)
  b.questions[0].rubric[0].weight++
  write(path, b)
  assert.throws(() => catalog(dir), /题目权重/)
  b.position.competencies[0].weight++
  write(path, b)
  assert.throws(() => catalog(dir), /岗位权重/)
  original.knowledge[0].id = 'kb-mysql-bplus'
  write(path, original)
  assert.throws(() => catalog(dir), /ID 重复/)
  const index = read('index.json')
  index.interviewersFile = '..\\outside.json'
  write('index.json', index)
  assert.throws(() => catalog(dir), /路径越界/)
})

test('optional interviewer restrictions and disabled default position', async t => {
  const { settings, read, write, clean } = tempCatalog()
  t.after(clean)
  const people = read('interviewers.json')
  people.architect.positionIds = ['web-frontend']
  people.hr.positionIds = []
  write('interviewers.json', people)
  const index = read('index.json')
  index.positions.find((p: {id: string}) => p.id === 'java-backend').enabled = false
  write('index.json', index)
  const app = await buildApp(settings)
  try {
    const { call } = client(app)
    assert.equal((await call('/dashboard')).count, 0)
    assert.equal((await call('/progress')).count, 0)
    await call('/interviews', config, 400)
    await call('/interviews', { ...config, positionId: 'ai-algorithm', interviewerId: 'architect' }, 400)
    await call('/interviews', { ...config, positionId: 'web-frontend', interviewerId: 'architect' })
    await call('/interviews', { ...config, positionId: 'ai-algorithm', interviewerId: 'hr' })
  } finally { await app.close() }
})

test('dashboard combines positions while growth prefers count then most recent practice', async t => {
  const app = await buildApp(env())
  t.after(() => app.close())
  const { call } = client(app)
  const java = 'java-backend', web = 'web-frontend'
  assert.equal((await call('/profile')).positionId, java)
  assert.equal((await call('/progress')).positionId, java)
  async function finish(positionId: string) {
    const session = await call('/interviews', { ...config, positionId })
    const path = '/interviews/' + session.id
    await call(path + '/answer', { version: 0, answer: '不知道' })
    await call(path + '/finish', { version: 1 })
    return session.id
  }
  const first = await finish(java)
  const second = await finish(web)
  assert.equal((await call('/progress')).positionId, web)
  const last = await finish(web)
  const dashboard = await call('/dashboard')
  assert.equal(dashboard.count, 3)
  assert.deepEqual(dashboard.recent.map((r: {id: string}) => r.id), [last, second, first])
  assert.equal(dashboard.topPositionId, web)
  assert.equal(dashboard.positionCounts[web], 2)
  assert.equal(dashboard.positionCounts[java], 1)
  assert.equal(dashboard.positionCounts['ai-algorithm'], 0)
  assert.deepEqual(new Set(dashboard.weakTopics.map((q: {positionId: string}) => q.positionId)), new Set([java, web]))
  const growth = await call('/progress')
  assert.equal(growth.positionId, web)
  assert.equal(growth.count, 2)
  assert.equal((await call('/progress?positionId=' + java)).count, 1)
  assert.equal((await call('/progress?positionId=ai-algorithm')).count, 0)
  assert.equal((await call('/profile')).positionId, java)
  assert.equal((await client(app).call('/dashboard')).count, 0)
  await finish('ai-algorithm')
  assert.equal((await call('/progress')).positionId, web)
})

test('legacy project answers map to the current position for weak-topic practice', t => {
  const store = new Store(env())
  t.after(() => store.db.close())
  const turns = ['q-common-proj-01', 'q-fe-proj-01'].map((questionId, i) => ({
    questionId, title: '项目', analysis: { totalScore: 50 + 20 * i },
  }))
  t.mock.method(store, 'reports', () => [{ turns, config: { positionId: 'web-frontend' }, dimensions: {}, durationSec: 60 }])
  const result = progress(store, 'test', 'web-frontend')
  assert.deepEqual(result.weakTopics, [{ questionId: 'q-fe-proj-01', positionId: 'web-frontend', title: '项目', score: 60 }])
  assert.equal(turns[0].questionId, 'q-common-proj-01')
})

function customBank():PositionBundle {
 const b=PositionBundleSchema.parse(JSON.parse(readFileSync('knowledge/positions/web-frontend.json','utf8')))
 b.position.id='test-job'
 for(const k of b.knowledge)k.id='test-'+k.id
 for(const q of b.questions){q.id='test-'+q.id;q.knowledgeIds=q.knowledgeIds.map(id=>'test-'+id)}
 return b
}
test('private position CRUD, retrieval, protected builtins and ownership',async t=>{
 const app=await buildApp(env());t.after(()=>app.close())
 const {call}=client(app),other=client(app),b=customBank()
 const list=await call('/positions');assert.equal(list.length,3);assert.ok(list.every((p:{builtin:boolean})=>p.builtin))
 await call('/positions/java-backend',list[0],400,'PUT');await call('/positions/java-backend',undefined,400,'DELETE')
 await call('/positions',b);await call('/positions',b,409)
 b.position.name='测试岗位';await call('/positions/test-job',b,200,'PUT')
 assert.equal((await call('/meta')).positions['test-job'].name,'测试岗位')
 assert.equal((await other.call('/positions')).length,3)
 await other.call('/positions/test-job',undefined,404,'DELETE')
 const first=b.knowledge[0].id
 assert.equal((await call('/retrieve',{positionId:'test-job',preferredIds:[first]}))[0].id,first)
 assert.equal((await other.call('/retrieve',{positionId:'test-job',preferredIds:[first]})).length,0)
 const session=await call('/interviews',{...config,positionId:'test-job'})
 assert.ok(session.current.questionId.startsWith('test-'))
 await other.call('/interviews',{...config,positionId:'test-job'},400)
 await call('/positions/test-job',undefined,200,'DELETE');assert.equal((await call('/positions')).length,3)
})
test('AI bundle fixes weights, scopes references and is ready for training',async t=>{
 const b=customBank();b.position.competencies[0].weight=55;b.questions[0].rubric[0].weight=47;b.questions[0].knowledgeIds=['missing']
 const app=await buildApp(env(),async()=>b);t.after(()=>app.close());const {call}=client(app)
 const {bundle}=await call('/positions/generate',{title:'测试开发',requirements:'自动化与接口测试'})
 const result=PositionBundleSchema.parse(bundle)
 for(const rows of [result.position.competencies,...result.questions.map(q=>q.rubric)])assert.equal(rows.reduce((n,r)=>n+r.weight,0),100)
 assert.ok(result.knowledge.some(k=>k.id===result.questions[0].knowledgeIds[0]))
 await call('/interviews',{...config,positionId:result.position.id})
})
const evaluation={dimensions:{correctness:72,depth:75,logic:70,communication:82,fit:73},rubricHits:['r1'],hasMisconception:false,feedback:'继续练习',decision:'next_topic',decisionReason:'已完成',dynamicFollowUpQuestion:''}
test('decision selection and fallback use distinct staged questions without score leaks',async t=>{
 let fail=false,chosen=''
 const server=createServer(async(req,res)=>{
  let body='';for await(const part of req)body+=part
  if(fail){res.destroy();return}
  const keys=Object.keys(JSON.parse(body).questions.pick.criteria);chosen=keys.at(-1)!
  res.end(JSON.stringify({errorCode:0,answers:{pick:{choice:chosen,confidence:0.92}},latency_ms:12}))
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close()})
 const addr=server.address();assert.ok(addr&&typeof addr==='object')
 const e=env();Object.assign(e.defaults.decision,{baseUrl:`http://127.0.0.1:${addr.port}`,apiKey:'private-test-key'})
 const app=await buildApp(e,async()=>evaluation);t.after(()=>app.close());const {call}=client(app)
 const settings=await call('/settings');assert.ok(!JSON.stringify(settings).includes('private-test-key'));settings.debug.enabled=true;await call('/settings',settings,200,'PUT')
 assert.equal((await call('/decision/probe',{})).ok,true)
 let s=await call('/interviews',{...config,mode:'simulation'})
 assert.equal(s.current.questionId,chosen);assert.equal(s.debugMeta.decision.confidence,0.92)
 fail=true;const ids=new Set()
 for(const phase of ['early','mid','late','late']){
  assert.equal(s.debugMeta.decision.phase,phase);ids.add(s.current.questionId)
  if(phase==='mid')assert.equal(s.debugMeta.decision.fallback,true)
  assert.doesNotMatch(JSON.stringify(s),/totalScore|sampleAnswer|rubricHits/)
  s=await call(`/interviews/${s.id}/answer`,{answer:'回答',version:s.version})
 }
 assert.equal(ids.size,4);assert.equal(s.status,'completed')
})
test('personalized questions are generated alongside evaluation and archived',async t=>{
 const q=customBank().questions[0];let calls=0
 const app=await buildApp(env(),async(_system,prompt)=>{
  const input=JSON.parse(prompt);calls++
  if(input.turns)return {highlights:['亮点'],improvements:['改进'],recommendation:'练习'}
  const question={...q,question:`定制问题 ${calls}`,sampleAnswer:'参考回答'}
  return input.answer?{...evaluation,nextQuestion:question}:question
 });t.after(()=>app.close());const {call}=client(app)
 let s=await call('/interviews',{...config,questionMode:'ai'})
 for(let i=1;i<=4;i++){
  assert.equal(s.current.question,`定制问题 ${i}`)
  const path='/interviews/'+s.id
  s=await call(path+'/answer',{version:s.version,answer:'回答'})
  assert.equal(calls,i+1);assert.equal(s.current.question,`定制问题 ${i}`)
  s=await call(path+'/confirm-round',{version:s.version})
 }
 assert.equal(calls,6);assert.equal((await call('/reports/'+s.id)).turnCount,4)
})


test('zero-env startup defaults to browser speech, random role questions, and local RAG evaluation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'il-no-env-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const empty = loadEnv(root, { DATABASE_PATH: ':memory:', KNOWLEDGE_DIR: join(process.cwd(), 'knowledge') })
  const app = await buildApp(empty)
  t.after(() => app.close())
  const { call } = client(app)
  const settings = await call('/settings')
  assert.equal(settings.hasEnvLlm, false)
  assert.equal(settings.hasEnvTencent, false)
  assert.equal(settings.hasEnvDecision, false)
  assert.equal(settings.asr.mode, 'browser')
  assert.equal(settings.tts.mode, 'browser')
  assert.equal(settings.tts.browserVoice, '')
  const cloud = env().defaults
  assert.equal(cloud.asr.mode, 'realtime_ws')
  assert.equal(cloud.tts.mode, 'tencent')
  for (const browser of [false, true, false]) {
    settings.tts.mode = browser ? 'browser' : 'tencent'
    settings.tts.browserVoice = 'Microsoft Xiaoxiao'
    settings.asr.mode = browser ? 'browser' : 'realtime_ws'
    await call('/settings', settings, 200, 'PUT')
    const saved = await call('/settings')
    assert.equal(saved.asr.mode, settings.asr.mode)
    assert.equal(saved.tts.mode, settings.tts.mode)
    assert.equal(saved.tts.browserVoice, settings.tts.browserVoice)
  }
  const defaults = await call('/settings/reset', {})
  assert.equal(defaults.asr.mode, 'browser')
  assert.equal(defaults.tts.mode, 'browser')
  assert.equal(defaults.tts.browserVoice, '')
  const status = await call('/settings/test-llm', {})
  assert.equal(status.local, true)
  assert.equal(status.elapsedMs, 0)
  assert.match(status.reply, /本地知识库 RAG/)
  defaults.debug.enabled = true
  await call('/settings', defaults, 200, 'PUT')
  const bank = catalog(empty.knowledge).byPosition[config.positionId].questions
  for (const questionMode of ['ai', 'bank']) {
    const mode = questionMode === 'ai' ? 'simulation' : 'coaching'
    let session = await call('/interviews', { ...config, mode, questionMode, interviewerId: 'coach' })
    const path = '/interviews/' + session.id
    const ids = new Set<string>()
    for (const phase of ['early', 'mid', 'late', 'late']) {
      assert.equal(session.current.followUp, 0)
      assert.equal(session.debugMeta.llmMs, undefined)
      assert.equal(session.debugMeta.decision.used, false)
      assert.equal(session.debugMeta.decision.phase, phase)
      const q = bank.find(item => item.id === session.current.questionId)
      assert.ok(q)
      assert.equal(q.phase, phase)
      ids.add(q.id)
      for (const answer of ['不知道', q.sampleAnswers.excellent]) {
        session = await call(path + '/answer', { answer, version: session.version })
        assert.equal(session.debugMeta.llmMs, undefined)
        if (mode === 'coaching') {
          assert.equal(session.coachAnalysis.source, 'rubric')
          assert.match(session.coachAnalysis.feedback, /AI 指导教练/)
          session = await call(path + '/confirm-round', { version: session.version })
        } else assert.equal(session.coachAnalysis, undefined)
      }
    }
    assert.equal(ids.size, 4)
    assert.equal(session.status, 'completed')
    const report = await call('/reports/' + session.reportId)
    assert.equal(report.summarySource, 'rubric')
    assert.equal(report.turnCount, 8)
    const first = report.turns[0].analysis
    assert.equal(first.source, 'rubric')
    assert.ok(first.ragHits.length > 0)
    assert.match(first.feedback, /本地 RAG 评估/)
    assert.ok(first.totalScore < 30 && first.totalScore < report.turns[1].analysis.totalScore)
    assert.ok(report.highlights.length && report.improvements.length && report.recommendation.trim())
    assert.ok(report.overallScore >= 0 && report.overallScore <= 100)
  }
})


test('provider environment prioritizes standard names, preserves legacy aliases and exact local addresses',async()=>{
 const {checkWsUrl,checkBase}=await import('../src/providers/llm')
 const load=(vars:NodeJS.ProcessEnv)=>loadEnv(process.cwd(),{DATABASE_PATH:':memory:',...vars})
 const legacy=load({DECISON_APIHOST:'example.org',DECISION_KEY:'old',TTS_MODE:'browser',ASR_MODE:'browser'})
 assert.equal(legacy.defaults.decision.baseUrl,'https://example.org/compatible-mode/v1')
 assert.equal(legacy.defaults.decision.apiKey,'old')
 const e=load({DECISION_BASE_URL:'https://maas-api.antdigital.com/v1',DECISION_API_KEY:'new',DECISION_KEY:'old',DECISION_OPENAIURL:'https://example.org',LOCAL_ASR_WS_URL:'ws://127.0.0.1:8999/asr',LOCAL_AUDIO_BASE_URL:'http://127.0.0.1:8999/v1',ASR_PROVIDER:'local',ASR_MODE:'realtime',TTS_PROVIDER:'aliyun',ALIYUN_API_KEY:'speech'})
 assert.equal(e.defaults.decision.apiKey,'new');assert.equal(e.defaults.decision.provider,'ant');assert.equal(e.defaults.decision.auth,'bearer')
 assert.equal(e.defaults.decision.model,'lingdt-decision-1.0')
 assert.equal(e.speechDefaults.asrProvider,'local');assert.equal(e.speechDefaults.ttsProvider,'aliyun')
 assert.equal(checkWsUrl(e.localAudio.asrWsUrl,e.trustedBases),e.localAudio.asrWsUrl)
 assert.equal(checkBase(e.localAudio.baseUrl,e.trustedBases),e.localAudio.baseUrl)
 assert.throws(()=>checkWsUrl('ws://127.0.0.1:8999/other',e.trustedBases))
 assert.throws(()=>checkBase('https://127.0.0.1:8999/v1',e.trustedBases))
 assert.throws(()=>checkWsUrl('wss://name:secret@example.org/ws',e.trustedBases))
})

test('provider CRUD isolates owners, masks secrets and resets only deleted active pointers',async t=>{
 const app=await buildApp(env());t.after(()=>app.close());const {call}=client(app),other=client(app)
 const path='/settings/providers',input={kind:'llm',name:'个人',apiKey:'sensitive-key',model:'m',baseUrl:'https://example.org/v1',activate:true}
 const created=await call(path,input),p=created.profiles[0]
 assert.equal(p.apiKey,MASK);assert.equal(created.activeProviders.llm,p.id)
 assert.ok(!JSON.stringify(created).includes(input.apiKey));assert.equal((await other.call('/settings')).profiles.length,0)
 await other.call(path+'/'+p.id,undefined,404,'DELETE');await other.call(path+'/activate',{kind:'llm',id:p.id},400)
 await call(path+'/activate',{kind:'asr',id:p.id},400);await call(path+'/activate',{kind:'llm',id:'browser'},400)
 await call(path+'/default',input,404,'PUT');await call(path+'/default',undefined,404,'DELETE')
 await call(path+'/'+p.id,{...p,baseUrl:'https://different.example/v1'},400,'PUT')
 const edited=await call(path+'/'+p.id,{...p,model:'changed'},200,'PUT');assert.equal(edited.profiles[0].model,'changed')
 for(const kind of ['asr','tts']){
  const local=await call(path+'/activate',{kind,id:'browser'})
  assert.equal(local.activeProviders[kind],'browser');assert.equal(local.activeProviders.llm,p.id)
 }
 const d=await call(path+'/activate',{kind:'llm',id:'default'});assert.equal(d.profiles.length,1)
 await call(path+'/activate',{kind:'llm',id:p.id})
 const removed=await call(path+'/'+p.id,undefined,200,'DELETE');assert.equal(removed.activeProviders.llm,'default');assert.equal(removed.activeProviders.tts,'browser')
 assert.equal(removed.profiles.length,0)
})

test('encrypted profiles survive restart and cached settings never share mutable credentials',t=>{
 const dir=mkdtempSync(join(tmpdir(),'il-profile-'))
 const e=loadEnv(process.cwd(),{DATA_DIR:dir});let store=new Store(e);store.profile('a')
 t.after(()=>{if(store.db.isOpen)store.db.close();rmSync(dir,{recursive:true,force:true})})
 const prefs=new Settings(store,'a'),second=new Settings(store,'a')
 assert.equal(second.effective().tts.provider,'browser')
 const value=prefs.saveProfile({kind:'tts',provider:'tencent',name:'test',secretId:'private-id',secretKey:'never-plaintext'},undefined,true)
 assert.equal(value.profiles[0].kind,'tts');assert.doesNotMatch(JSON.stringify(value),/private-id|never-plaintext/)
 const config=second.effective();assert.equal(config.tts.secretKey,'never-plaintext');config.tts.secretKey='mutated'
 assert.equal(prefs.effective().tts.secretKey,'never-plaintext')
 store.db.close();assert.ok(!readFileSync(e.db).includes('never-plaintext'))
 store=new Store(e);const next=new Settings(store,'a')
 assert.equal(next.effective().tts.secretKey,'never-plaintext');next.deleteProfile(value.profiles[0].id);assert.equal(next.effective().tts.provider,'browser')
})

test('System One handles raw and Bearer auth, HTTP 200 business errors and missing Ant error codes',async t=>{
 const {probeDecisionModel}=await import('../src/providers/decision')
 const auths:string[]=[];let errorCode:number|undefined=0
 const server=createServer((req,res)=>{auths.push(String(req.headers.authorization));res.end(JSON.stringify({errorCode,answers:{pick:{type:'choice',choice:'basic'}}}))})
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close()})
 const addr=server.address();assert.ok(addr&&typeof addr==='object');const baseUrl=`http://127.0.0.1:${addr.port}/v1`
 const defaults=env().defaults.decision
  assert.deepEqual([defaults.provider,defaults.auth,defaults.model],['ant','bearer','lingdt-decision-1.0'])
  const c={...defaults,baseUrl,trustedBase:baseUrl,apiKey:'demo'}
  c.provider='aliyun';c.auth='raw'
 assert.equal((await probeDecisionModel(c)).ok,true)
 c.provider='ant';c.auth='bearer';c.model='lingdt-decision-1.0'
 assert.equal((await probeDecisionModel(c)).ok,true);assert.deepEqual(auths,['demo','Bearer demo'])
 errorCode=1;assert.equal((await probeDecisionModel(c)).ok,false)
 errorCode=undefined;assert.equal((await probeDecisionModel(c)).ok,false)
})


test('System One combines selection and scoring, caps red flags, and never waits for coaching prose', async t => {
  const requests: Record<string, {type:string; instructions:string; criteria:Record<string,string>}>[] = []
  let flag = 'misconception'
  const server = createServer(async(req,res)=>{
    let body=''
    for await(const part of req) body+=part
    const {questions}=JSON.parse(body)
    requests.push(questions)
    const answers=Object.fromEntries(Object.keys(questions).map(id=>{
      const {type, criteria}=questions[id]
      if(type==='score') return [id,{type,score:criteria.length-1}]
      if(type==='noul') return [id,{type,noul:id===flag?0.8:0.1}]
      return [id,{type,choice:id==='next_action'?'advance_stage':id==='tone'?'affirm_transition':Object.keys(criteria)[0]}]
    }))
    res.end(JSON.stringify({errorCode:0,answers}))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.closeAllConnections();server.close()})
  const addr=server.address();assert.ok(addr&&typeof addr==='object')
  const settings=loadEnv(process.cwd(),{DATABASE_PATH:':memory:',DECISION_BASE_URL:`http://127.0.0.1:${addr.port}/v1`,DECISION_API_KEY:'test'})
  let resolveFeedback!:(value:{feedback:string})=>void
  const deferred=new Promise<{feedback:string}>(resolve=>{resolveFeedback=resolve})
  const app=await buildApp(settings,async(_system,prompt)=>JSON.parse(prompt).turns?
    {highlights:['已有依据'],improvements:['继续复盘'],recommendation:'再次练习'}:deferred)
  t.after(async()=>{resolveFeedback({feedback:'结束'});await app.close()})
  const {call}=client(app)
  const s=await call('/interviews',{...config,practice:'project'})
  const path='/interviews/'+s.id
  const first=await call(path+'/answer',{answer:'这是第一份回答。',version:0})
  assert.equal(first.coachAnalysis.source,'decision')
  assert.equal(first.coachAnalysis.commentaryStatus,'pending')
  assert.equal(first.coachAnalysis.totalScore,40)
  assert.equal(first.coachAnalysis.nextAction,'advance_stage')
  assert.equal(first.coachAnalysis.tone,'affirm_transition')
  assert.equal(requests.length,1)
  for(const [i,label] of ['背景与边界','排查与归因','方案与权衡','量化与兜底'].entries())assert.ok(requests[0]['r'+(i+1)].instructions.includes(label))
  flag='buzzword_only'
  const revised=await call(path+'/answer',{answer:'这是修改过的回答。',version:1,isRevision:true})
  assert.equal(revised.coachAnalysis.totalScore,52)
  assert.equal(revised.coachAnalysis.prevScore,40)
  resolveFeedback({feedback:'补充对照依据。'})
  await new Promise(resolve=>setImmediate(resolve))
  const latest=await call(path)
  assert.equal(latest.version,2)
  assert.equal(latest.coachAnalysis.feedback,'补充对照依据。')
  assert.equal(latest.coachAnalysis.commentaryStatus,'ready')
  assert.equal(latest.coachAnalysis.totalScore,52)
  await call(path+'/finish',{version:2})
  assert.equal((await call('/reports/'+s.id)).overallScore,52)
  const sim=await call('/interviews',{...config,flow:'full',mode:'simulation'})
  const url='/interviews/'+sim.id
  const start=await call(url+'/answer',{answer:'我做过缓存项目。',version:0})
  const before=requests.length
  const next=await call(url+'/answer',{answer:'这是模拟回答。',version:1})
  assert.equal(requests.length,before+1)
  assert.ok(requests.at(-1)!.r4 && requests.at(-1)!.pick)
  const ids=Object.keys(requests.at(-1)!.pick.criteria)
  assert.ok(ids.length<=8 && !ids.includes(start.current.questionId))
  assert.equal(next.current.questionId,ids[0])
  assert.doesNotMatch(JSON.stringify(next),/coachAnalysis|quickScore|totalScore|statusTags|feedback/)
})


test('three complete role banks have 90 scored questions and 10 unscored prompts each',()=>{
  const assets=catalog(env().knowledge)
  assert.equal(assets.questions.length,300)
  for(const role of ['java-backend','web-frontend','ai-algorithm']){
    const {questions}=assets.byPosition[role]
    assert.equal(questions.length,100)
    assert.ok(questions.some(q=>q.isBenchmark && q.category==='tech'))
    const categories=Object.entries({intro:5,tech:55,project:15,scenario:15,behavioral:5,closing:5})
    assert.deepEqual(questions.map(q=>q.category),categories.flatMap(([key,n])=>Array(n).fill(key)))
    for(const q of questions){
      assert.ok(q.brief && q.brief.length<=40 && q.tags && q.tags.length>=3,q.id)
      assert.deepEqual(q.rubric.map(r=>r.id),['r1','r2','r3','r4'])
      assert.ok(q.rubric.every(r=>r.weight>0 && r.keywords.some(Boolean)),q.id)
      if(q.category==='project'||q.category==='scenario') assert.equal(q.rubricTemplate,'engineering',q.id)
      if(q.category==='tech')assert.equal(q.rubricTemplate,'knowledge',q.id)
      assert.ok(Object.values(q.followUps).every(Boolean)&&Object.values(q.sampleAnswers).every(Boolean),q.id)
    }
  }
})


test('generative focus anchors the first prompt and falls back to an unused topic match',async t=>{
  const prompts: Array<{focusTopic:string;references:unknown[];coveredTopics:string[];weakSpots:string[]}> = []
  const app=await buildApp(env(),async(_,prompt)=>{prompts.push(JSON.parse(prompt));return {}})
  t.after(()=>app.close())
  const {call}=client(app)
  const input={...config,questionMode:'ai',focusTopic:' Redis 高并发 ',maxRounds:6}
  await call('/interviews',{...input,maxRounds:11},400)
  await call('/interviews',{...input,focusTopic:'a'.repeat(121)},400)
  const s=await call('/interviews',input)
  assert.equal(s.current.total,6)
  assert.equal(prompts[0].focusTopic,'Redis 高并发')
  assert.ok(prompts[0].references.length>0&&prompts[0].references.length<=3)
  assert.deepEqual(prompts[0].coveredTopics,[])
  assert.deepEqual(prompts[0].weakSpots,[])
  assert.match(s.current.question,/Redis/i)
  assert.ok(s.generativeState.coveredTopics.length)
})

test('generative simulation bridges delayed questions, protects scoring and recovers from invalid output',async t=>{
  const tasks:Record<string,{criteria:Record<string,string>;instructions:string}>[]=[]
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part
    const {questions}=JSON.parse(body);tasks.push(questions)
    const answers=Object.fromEntries(Object.entries(questions).map(([id,task])=>{
      const {type}=task as {type:string}
      return [id,type==='score'?{type,score:id==='r1'?0:2}:type==='noul'?{type,noul:0.1}:{type,choice:id==='tone'?'direct_probe':'advance_stage'}]
    }))
    res.end(JSON.stringify({errorCode:0,answers}))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.closeAllConnections();server.close()})
  const addr=server.address();assert.ok(addr&&typeof addr==='object')
  const e=loadEnv(process.cwd(),{DATABASE_PATH:':memory:',DECISION_BASE_URL:`http://127.0.0.1:${addr.port}/v1`,DECISION_API_KEY:'test'})
  const q=catalog(e.knowledge).byPosition['java-backend'].questions.find(item=>item.isBenchmark)!
  const sample={...q,sampleAnswer:q.sampleAnswers.excellent}
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const prompts: Array<{weakSpots:string[];coveredTopics:string[];decisionAction:string}> = []
  const app=await buildApp(e,async(_,prompt)=>{
    const input=JSON.parse(prompt)
    if(input.score!==undefined)return {feedback:'补充依据'}
    prompts.push(input)
    if(input.round===1)return sample
    if(input.round===2){await gate;return {...sample,question:'动态第二题？',rubric:q.rubric.map(r=>({...r,label:'第二轮'+r.label}))}}
    return {}
  })
  t.after(async()=>{release();await app.close()})
  const {call}=client(app)
  const input={...config,mode:'simulation',questionMode:'ai',focusTopic:'Redis',maxRounds:6}
  const s=await call('/interviews',input),path='/interviews/'+s.id
  const next=await call(path+'/answer',{version:0,answer:q.sampleAnswers.excellent})
  assert.equal(next.current.questionStatus,'generating')
  assert.ok(next.current.bridgePrompt&&next.current.question===next.current.bridgePrompt)
  assert.deepEqual(next.generativeState.weakSpots,[])
  assert.doesNotMatch(JSON.stringify(next),/totalScore|rubric|feedback|sampleAnswer/)
  assert.equal(tasks.length,1);assert.ok(!tasks[0].pick)
  for(const k of ['misconception','buzzword_only'])assert.ok(tasks[0][k].criteria.true&&tasks[0][k].criteria.false)
  assert.equal(prompts[1].decisionAction,'advance_stage')
  assert.ok(prompts[1].weakSpots.length&&prompts[1].coveredTopics.length)
  await call(path+'/answer',{version:1,answer:'提前回答'},409)
  release();await new Promise(resolve=>setImmediate(resolve))
  const ready=await call(path)
  assert.equal(ready.version,1);assert.equal(ready.current.questionStatus,'ready');assert.equal(ready.current.question,'动态第二题？')
  await call(path+'/answer',{version:1,answer:q.sampleAnswers.excellent})
  assert.match(tasks[1].r1.instructions,/第二轮/)
  await new Promise(resolve=>setImmediate(resolve))
  const fallback=await call(path)
  assert.equal(fallback.current.questionStatus,'ready');assert.match(fallback.current.question,/Redis/i)
  const coach=await call('/interviews',{...input,mode:'coaching'})
  const url='/interviews/'+coach.id
  const draft=await call(url+'/answer',{version:0,answer:q.sampleAnswers.excellent})
  assert.equal(draft.coachAnalysis.source,'decision')
  await new Promise(resolve=>setImmediate(resolve))
  const confirmed=await call(url+'/confirm-round',{version:1})
  assert.equal(confirmed.current.question,'动态第二题？')
  assert.equal(confirmed.current.questionStatus,'ready')
})
