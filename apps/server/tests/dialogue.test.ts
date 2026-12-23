import test from 'node:test'
import assert from 'node:assert/strict'
import type { InterviewSessionDto, ReportDto } from '@interviewlab/shared'
import { buildApp } from '../src/app'
import { loadEnv } from '../src/config/env'

const env = () => loadEnv(process.cwd(), { DATABASE_PATH: ':memory:' })
const config = { flow: 'full', mode: 'simulation', positionId: 'java-backend' }
function browser(app: Awaited<ReturnType<typeof buildApp>>) {
  let cookie = ''
  return async function call<T = InterviewSessionDto>(path: string, payload?: object, status = 200): Promise<T> {
    const result = await app.inject({
      method: payload ? 'POST' : 'GET', url: '/api/v1' + (path.startsWith('/reports/') ? path : '/interviews' + path), payload, headers: { cookie },
    })
    if (result.headers['set-cookie']) cookie = String(result.headers['set-cookie']).split(';')[0]
    assert.equal(result.statusCode, status, path + ' ' + result.body.slice(0, 180))
    return result.json().data
  }
}

test('full simulation: unscored introduction, five stages, one reverse question and closing survive reload', async t => {
  const app = await buildApp(env())
  t.after(() => app.close())
  for (const positionId of ['java-backend','web-frontend','ai-algorithm']) {
    const call = browser(app)
    let session = await call('', { ...config, positionId, interaction: 'immersive' })
    const path = '/' + session.id
    const answer = async (answer: string) => { session = await call(path+'/answer', { version: session.version, answer }) }
    assert.equal(session.dialogue?.phase, 'intro')
    assert.equal(session.current?.index, 0)
    await answer('我在学校做了一个查询系统，用到了 Redis、React 和 Python。')
    await call(path+'/answer', { version: 0, answer: '重复介绍' }, 409)
    await call(path+'/finish', { version: session.version }, 400)
    const stages = ['基础知识','技术原理','项目深挖','业务场景','团队协作']
    const ids = new Set<string>()
    for (const stage of stages) {
      assert.equal(session.current?.stage, stage)
      assert.equal(session.current?.followUp, 0)
      assert.equal(session.coachAnalysis, undefined)
      ids.add(session.current!.questionId)
      const project = stage === '项目深挖'
      await answer(project ? '我把耗时降低了30%。' : '我还需要想一下。')
      assert.equal(session.current?.followUp, 1)
      if (project) assert.match(session.current!.question, /30%/)
      await answer('我会做对照实验。')
    }
    assert.equal(ids.size, 5)
    assert.equal(session.dialogue?.phase, 'questions')
    assert.equal(session.dialogue?.scoredTurns, 10)
    assert.deepEqual((await call(path)).current,session.current)
    await answer('团队怎么带教新人？')
    session = await call(path)
    assert.equal(session.dialogue?.phase, 'closing')
    assert.match(session.current!.question,/导师/)
    assert.equal(session.history.length,12)
    await call(path+'/answer',{version:session.version,answer:'再问一次'},400)
    const done = await call(path+'/finish',{version:session.version})
    assert.equal(done.status,'completed')
    assert.equal(done.reportId,session.id)
    assert.equal((await call(path+'/finish',{version:session.version})).reportId,session.id)
  }
})

test('full simulation: model receives introduction, report excludes both unscored exchanges', async t => {
  const intro = '我做了一个电商订单服务'
  const counter = '团队技术要求是什么？'
  const requests: string[] = []
  const app = await buildApp(env(),async (_system,prompt) => {
    const input = JSON.parse(prompt)
    if (input.turns) return {highlights:['表达清楚'],improvements:['给出数据'],recommendation:'复盘项目'}
    if (input.question === counter) return {reply:'建议熟悉事务和索引。'}
    requests.push(input.introduction)
    return {dimensions:{correctness:80,depth:80,logic:80,communication:80,fit:80},rubricHits:[],
      hasMisconception:false,feedback:'清楚',decision:'next_topic',decisionReason:'继续',dynamicFollowUpQuestion:''}
  })
  t.after(() => app.close())
  const call = browser(app)
  let s = await call('',config)
  const path = '/' + s.id
  for (const answer of [intro,'基础','原理','项目','场景','协作',counter]) {
    s = await call(path+'/answer',{version:s.version,answer})
  }
  assert.deepEqual(requests,Array(5).fill(intro))
  assert.match(s.current!.question,/事务和索引/)
  const done = await call(path+'/finish',{version:s.version})
  assert.equal(done.reportId,s.id)
  const report = await call<ReportDto>('/reports/'+s.id)
  assert.equal(report.overallScore,80)
  assert.deepEqual(report.turns.map(turn=>turn.answer),['基础','原理','项目','场景','协作'])
})

test('AI flow passes all five stage names, falls back on a failed reply and supports skipping Q&A', async t => {
  const generated: string[] = []
  const app = await buildApp(env(), async (_system,prompt) => {
    const input = JSON.parse(prompt)
    if (input.turns || input.question === '新人怎么带教？') throw new Error('offline')
    const makeQuestion = (stage: string) => {
      generated.push(stage)
      return { title:stage, question:stage+'如何举例？', rubric:[1,2,3,4].map(i=>({label:'依据'+i,keywords:['依据']})), sampleAnswer:'给出证据' }
    }
    if (!input.question) return makeQuestion(input.stage)
    return {
      dimensions:{correctness:90,depth:90,logic:90,communication:90,fit:90},rubricHits:[],
      hasMisconception:false,feedback:'符合要求',decision:'next_topic',decisionReason:'继续',dynamicFollowUpQuestion:'',
      nextQuestion:input.nextStage ? makeQuestion(input.nextStage) : undefined,
    }
  })
  t.after(()=>app.close())
  const call=browser(app)
  for(const counter of ['新人怎么带教？','暂时没有问题']){
    generated.length=0
    let session=await call('',{...config,questionMode:'ai'})
    const path='/'+session.id
    for(const answer of ['我的自我介绍','第一','第二','第三','第四','第五',counter]){
      session=await call(path+'/answer',{version:session.version,answer})
    }
    assert.deepEqual(generated,['基础知识','技术原理','项目深挖','业务场景','团队协作'])
    assert.equal(session.dialogue?.phase,'closing')
    assert.match(session.current!.question,counter.startsWith('新人')?/导师/:/^感谢/)
    assert.equal((await call(path+'/finish',{version:session.version})).reportId,session.id)
  }
})

test('topic practice stays isolated; early finish still works', async t => {
  const app = await buildApp(env())
  t.after(()=>app.close())
  const call = browser(app)
  for (const opts of [{practice:'topic',questionId:'q-java-list-01'}]) {
    const short = await call('',{...config,...opts})
    assert.equal(short.dialogue,undefined)
    assert.equal(short.current?.index,1)
  }
  const s = await call('',config)
  const path = '/' + s.id
  await call(path+'/answer',{version:0,answer:'我负责 Java 后端。'})
  await call(path+'/answer',{version:1,answer:'暂时不会。'})
  const done = await call(path+'/finish',{version:2})
  assert.equal(done.status,'completed')
})

const assessment = {
  dimensions: { correctness: 80, depth: 80, logic: 80, communication: 80, fit: 80 },
  rubricHits: [], hasMisconception: false, feedback: '思路清楚', decision: 'next_topic',
  decisionReason: '继续', dynamicFollowUpQuestion: '',
}

test('full coaching confirms five graded stages and excludes introduction and Q&A', async t => {
  const app = await buildApp(env(), async () => assessment)
  t.after(() => app.close())
  const call = browser(app)
  let s = await call('', { ...config, mode: 'coaching' })
  const path = '/' + s.id
  assert.equal(s.dialogue?.phase, 'intro')
  s = await call(path + '/answer', { version: 0, answer: '我是后端开发' })
  await call(path + '/next-random', { version: s.version }, 400)
  for (const stage of ['基础知识', '技术原理', '项目深挖', '业务场景', '团队协作']) {
    assert.equal(s.current?.stage, stage)
    s = await call(path + '/answer', { version: s.version, answer: stage })
    assert.equal(s.pendingAnswer, stage)
    s = await call(path + '/confirm-round', { version: s.version })
  }
  assert.equal(s.dialogue?.phase, 'questions')
  s = await call(path + '/answer', { version: s.version, answer: '暂时没有问题' })
  assert.equal(s.dialogue?.phase, 'closing')
  await call(path + '/finish', { version: s.version })
  assert.equal((await call<ReportDto>('/reports/' + s.id)).turnCount, 5)
})

test('random practice skips, accepts scored answers and avoids repeats', async t => {
  const app = await buildApp(env())
  t.after(() => app.close())
  const call = browser(app)
  let s = await call('', { ...config, mode: 'coaching', practice: 'random' })
  const path = '/' + s.id
  const ids = new Set([s.current?.questionId])
  for (const answer of ['', '一次作答', '再次作答']) {
    if (answer) s = await call(path + '/answer', { answer, version: s.version })
    s = await call(path + '/next-random', { version: s.version })
    assert.equal(s.current?.openEnded, true)
    assert.equal(s.pendingAnswer, undefined)
    ids.add(s.current?.questionId)
  }
  assert.equal(ids.size, 4)
  await call(path + '/next-random', { version: 0 }, 409)
  await call(path + '/finish', { version: s.version })
  assert.equal((await call<ReportDto>('/reports/' + s.id)).turnCount, 2)
})

test('project generation uses previous answers and stops in the background', async t => {
  const app = await buildApp(env(), async (_, prompt) => {
    const input = JSON.parse(prompt)
    if (!input.projectDeepDive) return assessment
    if (input.turnsCount === 2) return { stop: true }
    return { title: '缓存项目', question: input.turnsCount ? '命中率如何测量？' : '为何引入缓存？',
      rubric: [1,2,3,4].map(i => ({ label: '依据' + i, keywords: ['依据'] })), sampleAnswer: '给出数据' }
  })
  t.after(() => app.close())
  const call = browser(app)
  let s = await call('', { ...config, mode: 'coaching', practice: 'project', questionMode: 'ai' })
  const path = '/' + s.id
  for (const question of ['为何引入缓存？', '命中率如何测量？']) {
    assert.equal(s.current?.openEnded, true)
    assert.equal(s.current?.question, question)
    s = await call(path + '/answer', { version: s.version, answer: '为了提高命中率' })
    await new Promise(resolve => setImmediate(resolve))
    s = await call(path)
    if (s.version === 3) assert.equal(s.coachAnalysis?.decision, 'finish')
    s = await call(path + '/confirm-round', { version: s.version })
  }
  assert.equal(s.status, 'completed')
  assert.equal((await call<ReportDto>('/reports/' + s.id)).turnCount, 2)
})
