import { randomUUID } from 'node:crypto'
import { fetch, FormData } from 'undici'
import WebSocket, { type RawData } from 'ws'
import type { Settings } from '../config/settings'
import { checkBase, checkWsUrl, dispatcher, publicLookup, trustedUrl } from './llm'
import { ensure } from '../errors'

type Effective = ReturnType<Settings['effective']>
type Asr = Effective['asr']
type Tts = Effective['tts']
type Connect = (url: string, options: WebSocket.ClientOptions & { lookup?: typeof publicLookup }) => WebSocket
const open: Connect = (url, options) => new WebSocket(url, options)
const limits = {
  handshakeTimeout: 8000,
  maxPayload: 1024 * 1024,
  perMessageDeflate: false,
  followRedirects: false,
}
const bytes = (data: RawData) =>
  Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
const headers = (key: string): Record<string, string> =>
  key ? { Authorization: `Bearer ${key.replace(/^Bearer\s+/i, '')}` } : {}
function dash(c: Asr | Tts, connect: Connect) {
  ensure(c.apiKey && /^[a-z0-9-]{0,63}$/i.test(c.workspaceId), '请检查百炼密钥及业务空间')
  const host = c.workspaceId ? `${c.workspaceId}.cn-beijing.maas.aliyuncs.com` : 'dashscope.aliyuncs.com'
  return connect(`wss://${host}/api-ws/v1/inference`, {
    ...limits,
    headers: { ...headers(c.apiKey), ...(c.workspaceId ? { 'X-DashScope-WorkSpace': c.workspaceId } : {}) },
  })
}
function command(task_id: string, action: string, payload: object = { input: {} }) {
  return JSON.stringify({ header: { action, task_id, streaming: 'duplex' }, payload })
}

// Local WS uses a start frame, 16 kHz mono PCM, then end. Results are cumulative snapshots.
function bridge(client: WebSocket, upstream: WebSocket, c: Asr, aliyun: boolean) {
  const id = randomUUID()
  let ready = false,
    ending = false,
    closed = false,
    received = 0,
    committed = '',
    text = ''
  const idle = setTimeout(fail, 15000).unref(),
    deadline = setTimeout(fail, 315000).unref()
  function close() {
    if (closed) return
    closed = true
    clearTimeout(idle)
    clearTimeout(deadline)
    client.off('message', sendAudio)
    upstream.off('message', receive)
    upstream.close()
    client.close()
  }
  function send(value: object) {
    if (client.readyState !== WebSocket.OPEN || client.bufferedAmount > 262144) return close()
    client.send(JSON.stringify(value))
  }
  function fail() {
    if (!closed) send({ type: 'error', message: '实时识别失败，请检查语音渠道或网络。' })
    close()
  }
  function start() {
    if (!ready) {
      ready = true
      idle.refresh()
      send({ type: 'ready' })
    }
  }
  function sendAudio(raw: RawData, binary: boolean) {
    if (closed || ending) return
    if (!ready || upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > 262144) return fail()
    const data = bytes(raw)
    idle.refresh()
    if (binary) {
      received += data.length
      if (!data.length || data.length % 2 || data.length > 65536 || received > 9600000) return fail()
      upstream.send(data, { binary: true })
      return
    }
    try {
      if (data.length > 128 || JSON.parse(data.toString()).type !== 'end') return fail()
    } catch {
      return fail()
    }
    ending = true
    upstream.send(aliyun ? command(id, 'finish-task') : JSON.stringify({ type: 'end' }))
  }
  function receive(raw: RawData) {
    try {
      const event = JSON.parse(bytes(raw).toString())
      const type = aliyun ? event.header.event : event.type
      if (aliyun && event.header.task_id !== id) return fail()
      if (type === 'error' || type === 'task-failed') return fail()
      if (type === 'task-started' || type === 'ready') return start()
      if (!ready) return fail()
      const final = aliyun ? type === 'task-finished' : type === 'final'
      if (aliyun && !final) {
        if (type !== 'result-generated') return
        const sentence = event.payload?.output?.sentence
        if (!sentence || sentence.heartbeat) return
        if (typeof sentence.text !== 'string') return fail()
        text = committed + sentence.text
        if (sentence.sentence_end) committed = text
      } else if (!aliyun) {
        if (!final && type !== 'partial') return
        if (typeof event.text !== 'string') return fail()
        text = event.text
      }
      if (text.length > 6000) return fail()
      send({ type: final ? 'final' : 'partial', text })
      if (final) close()
    } catch {
      fail()
    }
  }
  client.on('message', sendAudio).on('close', close).on('error', close)
  upstream
    .on('error', fail)
    .on('close', fail)
    .on('message', receive)
    .on('open', () => {
      if (closed) return
      if (aliyun)
        upstream.send(
          command(id, 'run-task', {
            task_group: 'audio',
            task: 'asr',
            function: 'recognition',
            model: c.model,
            parameters: { format: 'pcm', sample_rate: 16000, max_sentence_silence: c.vadSilenceMs },
            input: {},
          }),
        )
      else {
        upstream.send(JSON.stringify({ type: 'start', model: c.model, format: 'pcm', sample_rate: 16000 }))
        start()
      }
    })
}
export function attachAliyunAsrWebSocket(client: WebSocket, c: Asr, connect = open) {
  bridge(client, dash(c, connect), c, true)
}
export function attachLocalAsrWebSocket(client: WebSocket, c: Asr, connect = open) {
  const url = checkWsUrl(c.wsUrl, c.trustedBase)
  bridge(
    client,
    connect(url, {
      ...limits,
      headers: headers(c.apiKey),
      lookup: trustedUrl(c.wsUrl, c.trustedBase) ? undefined : publicLookup,
    }),
    c,
    false,
  )
}
function audio(data: Buffer, c: Tts, start: number) {
  ensure(data.length, '未收到音频')
  const audioBase64 = data.toString('base64')
  return {
    audioBase64,
    segments: [audioBase64],
    mimeType: c.codec === 'mp3' ? 'audio/mpeg' : 'audio/wav',
    voiceType: 0,
    sampleRate: c.sampleRate,
    elapsedMs: Math.round(performance.now() - start),
  }
}
export async function synthesizeAliyunTts(text: string, c: Tts, connect = open) {
  const start = performance.now(),
    id = randomUUID(),
    socket = dash(c, connect)
  return new Promise<ReturnType<typeof audio>>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0,
      done = false,
      started = false
    const timer = setTimeout(() => finish(false), 30000).unref()
    function finish(ok: boolean) {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.close()
      if (ok && size) resolve(audio(Buffer.concat(chunks), c, start))
      else reject(new Error('百炼语音合成失败'))
    }
    socket.on('error', () => finish(false)).on('close', () => finish(false))
    socket.on('open', () =>
      socket.send(
        command(id, 'run-task', {
          task_group: 'audio',
          task: 'tts',
          function: 'SpeechSynthesizer',
          model: c.model || 'cosyvoice-v3-flash',
          input: {},
          parameters: {
            text_type: 'PlainText',
            voice: c.voice || 'longxiaochun_v2',
            format: c.codec,
            sample_rate: c.sampleRate,
            rate: Math.min(2, 1 + c.speed * 0.15),
            volume: Math.round(50 + c.volume * 5),
          },
        }),
      ),
    )
    socket.on('message', (raw, binary) => {
      if (done) return
      try {
        const data = bytes(raw)
        if (binary) {
          size += data.length
          if (!started || size > 16777216) return finish(false)
          chunks.push(data)
          return
        }
        const { header } = JSON.parse(data.toString())
        if (header.task_id !== id || header.event === 'task-failed') return finish(false)
        if (header.event === 'task-started' && !started) {
          started = true
          socket.send(command(id, 'continue-task', { input: { text } }))
          socket.send(command(id, 'finish-task'))
        } else if (header.event === 'task-finished') finish(true)
      } catch {
        finish(false)
      }
    })
  })
}
async function local(c: Asr | Tts, path: string, body: FormData | string, max: number) {
  const base = checkBase(c.baseUrl, c.trustedBase)
  const res = await fetch(`${base}/audio/${path}`, {
    method: 'POST',
    redirect: 'error',
    dispatcher: dispatcher(c),
    signal: AbortSignal.timeout(30000),
    headers: {
      ...headers(c.apiKey),
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
    },
    body,
  })
  if (!res.ok || !res.body || (res.headers.get('content-type')?.includes('json') && path === 'speech')) {
    await res.body?.cancel()
    throw new Error('本地语音服务响应异常')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    ensure(size <= max, '语音响应过大')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
export async function recognizeLocalSentence(base64: string, format: 'wav' | 'pcm', c: Asr) {
  const body = new FormData(),
    data = Buffer.from(base64, 'base64')
  ensure(data.length > 0 && data.toString('base64') === base64, '音频格式无效')
  body.append(
    'file',
    new Blob([new Uint8Array(data)], { type: format === 'wav' ? 'audio/wav' : 'audio/pcm' }),
    `input.${format}`,
  )
  body.append('model', c.model)
  const { text } = JSON.parse((await local(c, 'transcriptions', body, 65536)).toString())
  ensure(typeof text === 'string' && text.trim() && text.length <= 6000, '未识别到语音')
  return text.trim()
}
export async function synthesizeLocalTts(text: string, c: Tts) {
  const start = performance.now()
  const body = JSON.stringify({
    input: text,
    model: c.model,
    voice: c.voice,
    response_format: c.codec,
    speed: 1 + c.speed * 0.15,
  })
  return audio(await local(c, 'speech', body, 16777216), c, start)
}
