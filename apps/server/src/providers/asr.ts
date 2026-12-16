import { createHmac, randomInt, randomUUID } from 'node:crypto'
import type { RuntimeSettings } from '@interviewlab/shared'
import WebSocket, { type RawData } from 'ws'
import { requireCredentials, resolveAppId, tencentRequest } from './tc3'

type AsrConfig = RuntimeSettings['asr'] & { region: string }
const PCM_BYTES_PER_SECOND = 16000 * 2

export async function recognizeSentence(
  audioBase64: string,
  format: 'wav' | 'pcm',
  config: AsrConfig,
): Promise<string> {
  if (!config.enabled) throw new Error('语音识别未启用。')
  if (config.engineType === '16k_zh_large') throw new Error('一句话识别请使用 16k_zh 或 16k_en 引擎。')
  if (!audioBase64 || audioBase64.length > 3 * 1024 * 1024) throw new Error('音频为空或超过大小限制。')
  const audio = Buffer.from(audioBase64, 'base64')
  if (audio.toString('base64') !== audioBase64) throw new Error('音频编码无效。')
  if (format === 'pcm' && (audio.length % 2 || audio.length > 60 * PCM_BYTES_PER_SECOND)) {
    throw new Error('请提供不超过 60 秒的 16 kHz 单声道 16 位 PCM 音频。')
  }
  if (
    format === 'wav' &&
    (audio.length < 44 ||
      audio.toString('ascii', 0, 4) !== 'RIFF' ||
      audio.toString('ascii', 8, 12) !== 'WAVE')
  ) {
    throw new Error('WAV 音频格式无效。')
  }
  const { Result } = await tencentRequest(
    'SentenceRecognition',
    {
      EngSerViceType: config.engineType,
      SourceType: 1,
      VoiceFormat: format,
      Data: audioBase64,
      DataLen: audio.length,
      HotwordId: config.hotwordId || undefined,
      HotwordList: config.hotwordList || undefined,
      CustomizationId: config.customizationId || undefined,
      ReplaceTextId: config.replaceTextId || undefined,
    },
    config,
  )
  if (typeof Result !== 'string' || !Result.trim()) throw new Error('未识别到语音，请重新录制。')
  return Result.trim()
}

async function realtimeUrl(config: AsrConfig): Promise<string> {
  requireCredentials(config)
  const appId = await resolveAppId(config)
  const timestamp = Math.floor(Date.now() / 1000)
  const params = new URLSearchParams({
    secretid: config.secretId,
    engine_model_type: config.engineType,
    timestamp: String(timestamp),
    expired: String(timestamp + 600),
    nonce: String(randomInt(1, 2 ** 31)),
    voice_id: randomUUID(),
    voice_format: '1',
    needvad: '1',
    vad_silence_time: String(config.vadSilenceMs),
  })
  if (config.hotwordId) params.set('hotword_id', config.hotwordId)
  if (config.hotwordList) params.set('hotword_list', config.hotwordList)
  if (config.customizationId) params.set('customization_id', config.customizationId)
  if (config.replaceTextId) params.set('replace_text_id', config.replaceTextId)
  params.sort()
  // Sign sorted, unescaped values per Tencent ASR v2. Escape each field on the wire.
  const path = `asr.cloud.tencent.com/asr/v2/${appId}`
  const query = Array.from(params, ([key, value]) => `${key}=${value}`).join('&')
  const signature = createHmac('sha1', config.secretKey).update(`${path}?${query}`).digest('base64')
  params.set('signature', signature)
  return `wss://${path}?${params}`
}

function connectTencent(url: string) {
  return new WebSocket(url, { handshakeTimeout: 8000, maxPayload: 256 * 1024, perMessageDeflate: false })
}

function bytes(data: RawData) {
  if (Buffer.isBuffer(data)) return data
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
}

export function attachRealtimeAsrWebSocket(
  client: WebSocket,
  config: AsrConfig,
  connect = connectTencent,
): void {
  function lowLatency(ws: WebSocket) {
    const socket = (ws as WebSocket & { _socket?: import('node:net').Socket })._socket
    socket?.setNoDelay?.(true)
  }
  lowLatency(client)
  let upstream: WebSocket | undefined
  let state: 'connecting' | 'ready' | 'ending' | 'closed' = 'connecting'
  let received = 0
  const sentences = new Map<number, string>()
  const idle = setTimeout(() => fail('语音识别等待超时，请重试。'), 15000).unref()
  const deadline = setTimeout(() => fail('实时识别已达 5 分钟上限。'), 5 * 60_000 + 15000).unref()

  function close() {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(idle)
    clearTimeout(deadline)
    client.off('message', fromClient)
    upstream?.off('message', fromTencent)
    upstream?.close()
    client.close()
  }

  function send(message: object) {
    if (state === 'closed') return
    if (client.readyState !== WebSocket.OPEN || client.bufferedAmount > 256 * 1024) return close()
    client.send(JSON.stringify(message))
  }

  function fail(message: string) {
    send({ type: 'error', message })
    close()
  }

  function fromClient(data: RawData, binary: boolean) {
    if (state === 'ending' || state === 'closed') return
    if (state !== 'ready' || upstream?.readyState !== WebSocket.OPEN) return fail('请等待语音服务就绪。')
    const frame = bytes(data)
    if (!binary) {
      try {
        if (frame.length > 128 || JSON.parse(frame.toString())?.type !== 'end')
          return fail('无效的录音指令。')
      } catch {
        return fail('无效的录音指令。')
      }
      state = 'ending'
      idle.refresh()
      upstream.send(JSON.stringify({ type: 'end' }))
      return
    }
    if (!frame.length || frame.length % 2 || frame.length > 64 * 1024) return fail('PCM 音频帧无效。')
    received += frame.length
    if (received > PCM_BYTES_PER_SECOND * 300) return fail('实时识别已达 5 分钟上限。')
    if (upstream.bufferedAmount > 256 * 1024) return fail('语音传输拥堵，请重试。')
    idle.refresh()
    upstream.send(frame, { binary: true })
  }

  function fromTencent(data: RawData) {
    try {
      const event = JSON.parse(bytes(data).toString())
      if (event?.code !== 0) return fail('腾讯云实时识别失败，请检查凭据、引擎和服务权限。')
      if (state === 'connecting') {
        state = 'ready'
        idle.refresh()
        send({ type: 'ready' })
      }
      const { result, final } = event
      if (result && typeof result.voice_text_str === 'string') {
        // Revisions of a sentence share its index. Only final=1 ends the whole recording.
        if (!Number.isSafeInteger(result.index) || result.index < 0) return fail('语音识别响应格式异常。')
        sentences.set(result.index, result.voice_text_str)
      }
      if (result || final === 1) {
        const text = [...sentences]
          .sort(([a], [b]) => a - b)
          .map(([, value]) => value)
          .join(config.engineType === '16k_en' ? ' ' : '')
          .trim()
        if (text.length > 6000 || sentences.size > 6000) return fail('识别内容过长，请分段录制。')
        send({ type: final === 1 ? 'final' : 'partial', text })
        if (final === 1) close()
      }
    } catch {
      fail('语音识别响应格式异常。')
    }
  }

  client.on('error', close)
  client.once('close', close)
  client.on('message', fromClient)
  if (!config.enabled) return fail('语音识别未启用。')
  if (client.readyState !== WebSocket.OPEN) return close()
  void realtimeUrl(config)
    .then((url) => {
      if (state === 'closed') return
      upstream = connect(url)
      upstream.once('open', () => { if (upstream) lowLatency(upstream) })
      upstream.on('error', () => fail('无法连接腾讯云实时识别服务。'))
      upstream.once('close', () => fail('实时识别连接已中断。'))
      upstream.on('message', fromTencent)
    })
    .catch(() => fail('无法启动实时识别，请检查腾讯云密钥、AppID 和网络。'))
}
