import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { RuntimeSettingsSchema } from '@interviewlab/shared'
import WebSocket from 'ws'
import { resolveAppId } from '../src/providers/tc3'
import { attachRealtimeAsrWebSocket, recognizeSentence } from '../src/providers/asr'
import { synthesizeSpeech } from '../src/providers/tts'

const defaults = RuntimeSettingsSchema.parse({})
const credentials = { secretId: 'test-id', secretKey: 'test-secret', region: 'ap-beijing', appId: '123456' }
const asr = { ...defaults.asr, ...credentials }
const tts = { ...defaults.tts, ...credentials }
const response = (value: unknown) => Response.json({ Response: value })

test('explicit AppID skips CAM; missing AppID uses a known TC3 signature and ignores account data', async (t) => {
  t.mock.method(Date, 'now', () => 1704067200000)
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    response({ Uin: 'private', AppId: 456789 }),
  )
  assert.equal(await resolveAppId(credentials), '123456')
  await assert.rejects(resolveAppId({ ...credentials, appId: '1/../bad' }), /AppID/)
  assert.equal(fetchMock.mock.callCount(), 0)
  assert.equal(await resolveAppId({ ...credentials, appId: '' }), '456789')
  const [url, init] = fetchMock.mock.calls[0].arguments
  const headers = new Headers(init?.headers)
  assert.equal(url, 'https://cam.tencentcloudapi.com/')
  assert.equal(init?.body, '{}')
  assert.equal(init?.redirect, 'error')
  assert.equal(headers.get('X-TC-Action'), 'GetUserAppId')
  assert.equal(headers.get('X-TC-Timestamp'), '1704067200')
  assert.equal(
    headers.get('Authorization'),
    'TC3-HMAC-SHA256 Credential=test-id/2024-01-01/cam/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=0ea780234b01b6908c85edc24fef7c6dddce38e9ff69432339744223dea74cca',
  )
})

test('CAM cache isolates credential pairs, shares pending calls, expires and retries failures', async (t) => {
  let now = 1704067200000
  t.mock.method(Date, 'now', () => now)
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => response({ AppId: ++count === 1 ? 'invalid' : count }))
  const account = { ...credentials, appId: '', secretId: 'cache-id', secretKey: 'cache-key' }
  await assert.rejects(resolveAppId(account), /AppID/)
  assert.deepEqual(await Promise.all([resolveAppId(account), resolveAppId(account)]), ['2', '2'])
  assert.equal(await resolveAppId({ ...account, secretKey: 'rotated' }), '3')
  assert.equal(await resolveAppId({ ...account, secretId: 'other' }), '4')
  assert.equal(await resolveAppId(account), '2')
  now += 10 * 60_000
  assert.equal(await resolveAppId(account), '5')
  for (let i = 0; i < 128; i++) await resolveAppId({ ...account, secretId: `overflow-${i}` })
  assert.equal(await resolveAppId(account), '134')
})

test('sentence recognition sends decoded byte length and vocabulary settings', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => response({ Result: ' 你好 ' }))
  const data = Buffer.alloc(3200).toString('base64')
  const result = await recognizeSentence(data, 'pcm', {
    ...asr,
    hotwordList: '面试|8',
    hotwordId: 'a',
    replaceTextId: 'b',
    customizationId: 'c',
  })
  assert.equal(result, '你好')
  const [url, init] = fetchMock.mock.calls[0].arguments
  assert.equal(url, 'https://asr.tencentcloudapi.com/')
  assert.equal(new Headers(init?.headers).get('X-TC-Region'), 'ap-beijing')
  assert.deepEqual(JSON.parse(String(init?.body)), {
    EngSerViceType: '16k_zh',
    SourceType: 1,
    VoiceFormat: 'pcm',
    Data: data,
    DataLen: 3200,
    HotwordId: 'a',
    HotwordList: '面试|8',
    ReplaceTextId: 'b',
    CustomizationId: 'c',
  })
  await assert.rejects(recognizeSentence('!!!!', 'pcm', asr), /编码/)
  await assert.rejects(recognizeSentence(data, 'wav', asr), /WAV/)
  await assert.rejects(recognizeSentence(data, 'pcm', { ...asr, enabled: false }), /未启用/)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('synthesis preserves long multilingual input and returns all ordered segments', async (t) => {
  const text = '问'.repeat(100) + '。' + '答'.repeat(50) + '😀Java '.repeat(90)
  const chunks: { Text: string; SessionId: string; Codec: string; VoiceType: number; SampleRate: number }[] =
    []
  const audio: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    chunks.push(JSON.parse(String(init.body)))
    const segment = Buffer.from(String(chunks.length)).toString('base64')
    audio.push(segment)
    return response({ Audio: segment })
  })
  const speech = await synthesizeSpeech(text, { ...tts, voiceType: 101001, codec: 'mp3', sampleRate: 24000 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks[0].Text.endsWith('。'))
  assert.equal(chunks.map((c) => c.Text).join(''), text)
  assert.ok(
    chunks.every(
      (c) =>
        c.Codec === 'mp3' &&
        c.VoiceType === 101001 &&
        Buffer.byteLength(c.Text) <= 450 &&
        Buffer.from(c.Text).toString() === c.Text,
    ),
  )
  assert.equal(new Set(chunks.map((c) => c.SessionId)).size, chunks.length)
  assert.ok(chunks.every((c) => c.SampleRate === 16000 && [...c.Text].length <= 140))
  assert.equal(speech.sampleRate, 16000)
  assert.equal(speech.mimeType, 'audio/mpeg')
  assert.deepEqual(speech.segments, audio)
  assert.equal(speech.audioBase64, audio[0])
})

test('synthesis keeps 24 kHz for newer voices', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => response({ Audio: 'YQ==' }))
  const speech = await synthesizeSpeech('你好', { ...tts, voiceType: 501004, sampleRate: 24000 })
  assert.equal(speech.sampleRate, 24000)
  assert.equal(JSON.parse(String(fetchMock.mock.calls[0].arguments[1]?.body)).SampleRate, 24000)
})

test('provider and transport errors never expose upstream messages or return partial synthesis', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    response({ Error: { Code: 'AuthFailure.SignatureFailure', Message: credentials.secretKey } }),
  )
  fetchMock.mock.mockImplementationOnce(async () => response({ Audio: 'YQ==' }))
  await assert.rejects(synthesizeSpeech('问'.repeat(152), tts), {
    message: '腾讯云鉴权失败，请检查密钥和服务权限。',
  })
  fetchMock.mock.mockImplementationOnce(async () => {
    throw new Error(credentials.secretKey)
  })
  await assert.rejects(resolveAppId({ ...credentials, appId: '' }), {
    message: '腾讯云服务连接失败，请检查网络后重试。',
  })
})

class OfflineSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  bufferedAmount = 0
  sent: (string | Buffer)[] = []
  send(value: string | Buffer) {
    this.sent.push(value)
  }
  close() {
    this.readyState = WebSocket.CLOSED
  }
  receive(value: unknown) {
    this.emit(
      'message',
      Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)),
      Buffer.isBuffer(value),
    )
  }
  socket() {
    return this as unknown as WebSocket
  }
  messages() {
    return this.sent.map((value) => JSON.parse(String(value)))
  }
}

test('signed ASR socket escapes user input, forwards PCM, replaces interim results, and drains once', async () => {
  const client = new OfflineSocket(),
    cloud = new OfflineSocket()
  let address = ''
  const config = {
    ...asr,
    secretId: 'test&voice_format=9',
    hotwordList: '腾讯|5&nonce=1',
    replaceTextId: 'test?#',
    customizationId: 'abc',
  }
  attachRealtimeAsrWebSocket(client.socket(), config, (url) => {
    address = url
    return cloud.socket()
  })
  await setImmediate()
  const { host, pathname, searchParams } = new URL(address)
  assert.equal(host + pathname, 'asr.cloud.tencent.com/asr/v2/123456')
  assert.deepEqual(searchParams.getAll('voice_format'), ['1'])
  assert.equal(searchParams.get('hotword_list'), config.hotwordList)
  assert.equal(searchParams.get('replace_text_id'), config.replaceTextId)
  const signature = searchParams.get('signature')
  searchParams.delete('signature')
  searchParams.sort()
  const query = Array.from(searchParams, (pair) => pair.join('=')).join('&')
  assert.equal(
    signature,
    createHmac('sha1', credentials.secretKey).update(`${host}${pathname}?${query}`).digest('base64'),
  )
  assert.deepEqual(client.sent, [])
  cloud.receive({ code: 0 })
  const frame = Buffer.alloc(1280)
  client.receive(frame)
  cloud.receive({ code: 0, result: { index: 0, slice_type: 1, voice_text_str: '我' } })
  cloud.receive({ code: 0, result: { index: 0, slice_type: 2, voice_text_str: '我是' } })
  client.receive({ type: 'end' })
  client.receive({ type: 'end' })
  cloud.receive({ code: 0, result: { index: 1, slice_type: 2, voice_text_str: '工程师。' } })
  cloud.receive({ code: 0, final: 1 })
  cloud.emit('close')
  assert.deepEqual(cloud.sent, [frame, '{"type":"end"}'])
  assert.deepEqual(client.messages(), [
    { type: 'ready' },
    { type: 'partial', text: '我' },
    { type: 'partial', text: '我是' },
    { type: 'partial', text: '我是工程师。' },
    { type: 'final', text: '我是工程师。' },
  ])
  assert.equal(cloud.readyState, WebSocket.CLOSED)
  assert.equal(client.readyState, WebSocket.CLOSED)
})

test('ASR rejects malformed PCM, sanitizes socket failures, and skips setup after disconnect', async () => {
  for (const event of ['odd', 'oversize', 'error', 'disconnect']) {
    const client = new OfflineSocket(),
      cloud = new OfflineSocket()
    let connected = false
    attachRealtimeAsrWebSocket(client.socket(), asr, () => {
      connected = true
      return cloud.socket()
    })
    if (event === 'disconnect') client.emit('close')
    await setImmediate()
    if (event === 'disconnect') {
      assert.equal(connected, false)
      continue
    }
    cloud.receive({ code: 0 })
    if (event === 'error') cloud.emit('error', new Error(credentials.secretKey))
    else client.receive(Buffer.alloc(event === 'odd' ? 3 : 65538))
    assert.equal(client.messages().at(-1).type, 'error')
    assert.ok(!JSON.stringify(client.sent).includes(credentials.secretKey))
    assert.equal(cloud.readyState, WebSocket.CLOSED)
    assert.equal(client.readyState, WebSocket.CLOSED)
  }
})

test('ASR times out if the upstream never confirms end of recording', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const client = new OfflineSocket(),
    cloud = new OfflineSocket()
  attachRealtimeAsrWebSocket(client.socket(), asr, () => cloud.socket())
  await setImmediate()
  cloud.receive({ code: 0 })
  client.receive({ type: 'end' })
  t.mock.timers.tick(15001)
  assert.match(client.messages().at(-1).message, /超时/)
  assert.equal(cloud.readyState, WebSocket.CLOSED)
  assert.equal(client.readyState, WebSocket.CLOSED)
})


test('Paraformer, local WS and CosyVoice exchange task frames and drain binary audio',async t=>{
 const {Settings}=await import('../src/config/settings')
 const {Store}=await import('../src/database/db')
 const {loadEnv}=await import('../src/config/env')
 const {attachAliyunAsrWebSocket,attachLocalAsrWebSocket,synthesizeAliyunTts}=await import('../src/providers/speech-providers')
 const store=new Store(loadEnv(process.cwd(),{DATABASE_PATH:':memory:',ALIYUN_API_KEY:'test',ALIYUN_WORKSPACE_ID:'ws-example',LOCAL_ASR_WS_URL:'ws://127.0.0.1:9999/asr'}))
 t.after(()=>store.db.close());const c=new Settings(store,'a').effective()
 const client=new OfflineSocket(),cloud=new OfflineSocket()
 attachAliyunAsrWebSocket(client.socket(),c.asr,(url,options)=>{
  assert.equal(url,'wss://ws-example.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');assert.equal(options.headers?.Authorization,'Bearer test');return cloud.socket()
 })
 cloud.emit('open');const run=cloud.messages()[0];assert.equal(run.payload.task,'asr');assert.equal(run.payload.parameters.sample_rate,16000)
 const event=(event:string,text='',sentence_end=false)=>cloud.receive({header:{task_id:run.header.task_id,event},payload:{output:{sentence:{text,sentence_end}}}})
 event('task-started');client.receive(Buffer.alloc(1920));assert.equal((cloud.sent[1] as Buffer).length,1920)
 event('result-generated','你');event('result-generated','你好',true);event('result-generated','世界',true)
 client.receive({type:'end'});assert.equal(JSON.parse(String(cloud.sent[2])).header.action,'finish-task');event('task-finished')
 assert.deepEqual(client.messages().at(-1),{type:'final',text:'你好世界'})
 const local=new OfflineSocket(),front=new OfflineSocket()
 attachLocalAsrWebSocket(front.socket(),{...c.asr,provider:'local',apiKey:''},()=>local.socket());local.emit('open')
 assert.equal(local.messages()[0].type,'start');front.receive({type:'end'});local.receive({type:'final',text:'本地'})
 assert.equal(front.messages().at(-1).text,'本地')
 const ttsSocket=new OfflineSocket();const pending=synthesizeAliyunTts('你好',c.tts,()=>ttsSocket.socket());ttsSocket.emit('open')
 const task_id=ttsSocket.messages()[0].header.task_id
 ttsSocket.receive({header:{task_id,event:'task-started'}})
 assert.deepEqual(ttsSocket.messages().map(m=>m.header.action),['run-task','continue-task','finish-task'])
 ttsSocket.receive(Buffer.from('a'));ttsSocket.receive(Buffer.from('b'));ttsSocket.receive({header:{task_id,event:'task-finished'}})
 assert.equal((await pending).audioBase64,Buffer.from('ab').toString('base64'))
})

test('local OpenAI compatible speech endpoints receive multipart audio and JSON synthesis',async t=>{
 const {createServer}=await import('node:http')
 const {Settings}=await import('../src/config/settings');const {Store}=await import('../src/database/db');const {loadEnv}=await import('../src/config/env')
 const {recognizeLocalSentence,synthesizeLocalTts}=await import('../src/providers/speech-providers')
 const requests:{path:string;body:string}[]=[]
 const server=createServer(async(req,res)=>{
  let body='';for await(const part of req)body+=part
  requests.push({path:req.url!,body});if(req.url?.endsWith('speech')){res.setHeader('content-type','audio/mpeg');res.end('voice')}else res.end(JSON.stringify({text:'你好'}))
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close()})
 const addr=server.address();assert.ok(addr&&typeof addr==='object')
 const store=new Store(loadEnv(process.cwd(),{DATABASE_PATH:':memory:',LOCAL_AUDIO_BASE_URL:`http://127.0.0.1:${addr.port}/v1`,LOCAL_ASR_MODEL:'asr',LOCAL_TTS_MODEL:'tts',LOCAL_TTS_VOICE:'test'}));t.after(()=>store.db.close())
 const c=new Settings(store,'a').effective();assert.equal(c.asr.transport,'sentence')
 assert.equal(await recognizeLocalSentence('YWI=','pcm',c.asr),'你好');assert.equal((await synthesizeLocalTts('hello',c.tts)).audioBase64,Buffer.from('voice').toString('base64'))
 assert.equal(requests[0].path,'/v1/audio/transcriptions');assert.match(requests[0].body,/name="file"/);assert.equal(requests[1].path,'/v1/audio/speech');assert.equal(JSON.parse(requests[1].body).input,'hello')
})
