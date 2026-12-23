import {debugging, metric} from './debug'
import type { PublicSettingsView } from '@interviewlab/shared'
import { api } from './api'
import workletUrl from './pcm-worklet.js?url&no-inline'

type Device = 'audioinput' | 'audiooutput'
type Recorder = { stop: () => void; cancel: () => void }
type TextHandler = (text: string) => void
const deviceIds: Partial<Record<Device, string>> = {}

export function audioDevice(kind: Device, id?: string): string {
  const key = `interviewlab.${kind}`
  try {
    if (id === undefined) return localStorage.getItem(key) ?? ''
    deviceIds[kind] = id
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
  } catch {
    // Keep selections usable for this session when browser storage is unavailable.
  }
  return deviceIds[kind] ?? ''
}

export function hasTencentSpeechCreds(s: PublicSettingsView, target: 'asr' | 'tts') {
  return Boolean(s.hasEnvTencent || s.tencent.useCustom || s[target].useIndependentCreds)
}

export function effectiveAsrMode(s: PublicSettingsView) {
  if(s.activeAsrProvider)return s.activeAsrProvider==='browser'?'browser':s.activeAsrTransport==='sentence'?'sentence':'realtime_ws'
  return s.asr.mode === 'browser' || !hasTencentSpeechCreds(s, 'asr') ? 'browser' : s.asr.mode
}

export function effectiveTtsMode(s: PublicSettingsView) {
  if(s.activeTtsProvider)return s.activeTtsProvider==='browser'?'browser':'tencent'
  return s.tts.mode === 'browser' || !hasTencentSpeechCreds(s, 'tts') ? 'browser' : 'tencent'
}

let playback: AbortController | undefined

export function stopSpeech(): void {
  playback?.abort()
  playback = undefined
  if (typeof window !== 'undefined' && window.speechSynthesis &&
      (window.speechSynthesis.speaking || window.speechSynthesis.pending)) window.speechSynthesis.cancel()
}

// Only send per-call preferences. Profile IDs and credentials are resolved on the server.
function speechPrefs({asr,tts}:PublicSettingsView){return {asr,tts}}

async function playSegments(text:string,settings:PublicSettingsView,signal:AbortSignal){
  const end=text.length>45?text.search(/[。！？!?]/u):-1
  const parts=end>=0&&text.slice(end+1).trim()?[text.slice(0,end+1),text.slice(end+1)]:[text]
  const start=debugging()?performance.now():0
  const requests=parts.map((part,i)=>api<{segments:string[];mimeType:string;voiceType:number;sampleRate:number;elapsedMs:number}>('/speech/tts',{text:part,settings:speechPrefs(settings)},'POST',signal).then(data=>{
    if(i===0&&start&&!signal.aborted)metric('TTS 首包',Math.round(performance.now()-start)+' ms · 合成 '+data.elapsedMs+' ms · '+data.voiceType+' / '+data.sampleRate+' Hz · '+Math.floor(data.segments.reduce((n,s)=>n+s.length,0)*.75)+' B')
    return {data}
  },(error:unknown)=>({error})))
  const audio = new Audio()
  const output = audioDevice('audiooutput')
  if (output && audio.setSinkId) {
    try {
      await audio.setSinkId(output)
    } catch {
      throw new Error('无法使用所选扬声器，请在设置中重新选择输出设备。')
    }
  }
  for(const request of requests){
    const result=await request
    if(signal.aborted)return
    if('error' in result)throw result.error
    const {segments,mimeType}=result.data
    if(!segments.length)throw new Error('语音服务未返回音频')
    for (const segment of segments) {
    if (signal.aborted) return
    const bytes = Uint8Array.from(atob(segment), (char) => char.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
    try {
      await new Promise<void>((resolve, reject) => {
        signal.onabort = () => {
          audio.pause()
          resolve()
        }
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error('音频解码失败，请更换合成格式。'))
        audio.src = url
        void audio.play().catch(() => reject(new Error('播放失败，请允许此网站播放声音后重试。')))
      })
    } finally {
      signal.onabort = null
      audio.onended = audio.onerror = null
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }
}

}

export async function playSpeech(text: string, settings: PublicSettingsView): Promise<void> {
  stopSpeech()
  if (!text.trim()) throw new Error('请输入要朗读的文字。')
  const controller = new AbortController()
  playback = controller
  const { signal } = controller
  try {
    if (effectiveTtsMode(settings) === 'browser') {
      const { browserSpeak } = await import('./browser-speech')
      await browserSpeak(text, settings, signal)
      return
    }
    await Promise.race([
      playSegments(text, settings, signal),
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })),
    ])
  } finally {
    controller.abort()
    if (playback === controller) playback = undefined
  }
}

// 16 kHz, mono, signed little-endian PCM. The worklet sends 60 ms packets.
const bytesPerSecond = 16000 * 2
function waveBase64(chunks: ArrayBuffer[], size: number): string {
  const wave = new Uint8Array(44 + size)
  const view = new DataView(wave.buffer)
  const encoder = new TextEncoder()
  wave.set(encoder.encode('RIFF'))
  view.setUint32(4, 36 + size, true)
  wave.set(encoder.encode('WAVEfmt '), 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, bytesPerSecond, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  wave.set(encoder.encode('data'), 36)
  view.setUint32(40, size, true)
  let offset = 44
  for (const chunk of chunks) {
    wave.set(new Uint8Array(chunk), offset)
    offset += chunk.byteLength
  }
  let binary = ''
  for (let i = 0; i < wave.length; i += 8192) binary += String.fromCharCode(...wave.subarray(i, i + 8192))
  return btoa(binary)
}

function openSocket(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => fail('实时识别连接超时。'), 15000)
    function fail(message: string) {
      clearTimeout(timer)
      reject(new Error(message))
    }
    socket.onclose = socket.onerror = () => fail('无法连接实时语音识别服务。')
    socket.onmessage = (event) => {
      try {
        const response = JSON.parse(event.data)
        if (response.type !== 'ready') return fail(response.message || '实时识别服务未就绪。')
        clearTimeout(timer)
        resolve()
      } catch {
        fail('实时识别响应格式错误。')
      }
    }
  })
}

export async function requestMicPermission(): Promise<{ granted: boolean; error?: string }> {
  if (!navigator.mediaDevices?.getUserMedia) return { granted: false, error: '当前浏览器无法访问麦克风，请使用 HTTPS 或本机地址。' }
  try {
    const deviceId = audioDevice('audioinput')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { ideal: deviceId } } : true })
    stream.getTracks().forEach(track => track.stop())
    return { granted: true }
  } catch (error) {
    const missing = error instanceof DOMException && error.name === 'NotFoundError'
    return { granted: false, error: missing ? '找不到麦克风，请检查输入设备。' : '无法开启麦克风，请检查浏览器权限后重试。' }
  }
}

export async function record(
  settings: PublicSettingsView,
  onText: TextHandler,
  onError: TextHandler,
  onEnd: () => void,
): Promise<Recorder> {
  const { asr } = settings
  if (!asr.enabled) throw new Error('请先在设置中开启语音识别。')
  if (settings.tts.autoInterrupt) stopSpeech()
  if (effectiveAsrMode(settings) === 'browser') {
    const { browserRecord } = await import('./browser-speech')
    return browserRecord(asr.engineType === '16k_en' ? 'en-US' : 'zh-CN', onText, onError, onEnd)
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
    throw new Error('无法录音，请在支持音频处理的浏览器中使用 HTTPS 或本机地址访问。')
  }
  const context = new AudioContext()
  let stream: MediaStream | undefined
  let socket: WebSocket | undefined
  let node: AudioWorkletNode | undefined
  let ended = false
  let stopping = false
  let frames=0,firstFrame=0,stopAt=0
  let timer: number | undefined
  const chunks: ArrayBuffer[] = []
  const maxSize = 60 * bytesPerSecond
  let size = 0

  let micReleased = false
  function releaseMic() {
    if (micReleased) return
    micReleased = true
    stream?.getTracks().forEach((track) => track.stop())
    node?.disconnect()
    if (node) node.port.close()
    if (context.state !== 'closed') void context.close()
  }
  function cancel() {
    if (ended) return
    ended = true
    clearTimeout(timer)
    releaseMic()
    socket?.close()
  }
  function finish(error?: string) {
    if (ended) return
    cancel()
    if (error) onError(error)
    onEnd()
  }
  function stop() {
    if (ended || stopping) return
    stopping = true
    if(debugging())stopAt=performance.now()
    node?.port.postMessage('flush')
    timer = window.setTimeout(() => finish('语音识别超时，请重试。'), 30000)
  }
  async function submit() {
    releaseMic()
    if (socket) {
      socket.send(JSON.stringify({ type: 'end' }))
      return
    }
    if (!size) return finish('未录到声音，请重试。')
    const { text } = await api<{ text: string }>('/speech/asr', {
      audioBase64: waveBase64(chunks, size),
      format: 'wav',
      settings:speechPrefs(settings),
    })
    if (ended) return
    if (text) onText(text)
    finish(text ? undefined : '没有识别到语音，请重试。')
  }

  try {
    const deviceId=audioDevice('audioinput')
    const trace=debugging()
    const start=trace?performance.now():0
    let previous=0
    const mic=navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,...(deviceId?{deviceId:{exact:deviceId}}:{})}}).then(media=>{
      if(ended)media.getTracks().forEach(track=>track.stop())
      else stream=media
    })
    async function connect(){
      if(effectiveAsrMode(settings)!=='realtime_ws')return
      const url=new URL('/ws/v1/asr',location.href)
      url.protocol=location.protocol==='https:'?'wss:':'ws:'
      socket=new WebSocket(url)
      await openSocket(socket)
      if(trace)metric('ASR 握手',Math.round(performance.now()-start)+' ms')
      socket.onclose=socket.onerror=()=>finish('实时识别连接已断开。')
      socket.onmessage = (event) => {
        if (ended) return
        try {
          const { type, text, message } = JSON.parse(event.data)
          if(trace&&text&&firstFrame){
            const now=performance.now()
            if(!previous)metric('ASR 首字',Math.round(now-firstFrame)+' ms')
            else metric('转写间隔',Math.round(now-previous)+' ms')
            previous=now
            if(type==='final')metric('ASR 完成',Math.round(now-(stopAt||firstFrame))+' ms · '+frames+' 帧')
          }
          if (type === 'error') return finish(message || '语音识别失败。')
          if ((type === 'partial' || type === 'final') && typeof text === 'string') onText(text)
          if (type === 'final') finish(text ? undefined : '没有识别到语音，请重试。')
        } catch {
          finish('实时识别响应格式错误。')
        }
      }
    }
    await Promise.all([mic,context.resume().then(()=>context.audioWorklet.addModule(workletUrl)),connect()])
    if(!stream||ended)throw new Error('录音已中止')
    const source = context.createMediaStreamSource(stream)
    node = new AudioWorkletNode(context, 'interview-pcm', { channelCount: 1, channelCountMode: 'explicit' })
    node.onprocessorerror = () => finish('音频处理失败，请重新录音。')
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
      if (ended) return
      if (data === null) {
        void submit().catch((error) => finish(error instanceof Error ? error.message : '语音识别失败。'))
      } else if (socket) {
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > bytesPerSecond * 5)
          return finish('网络连接不稳定，请重试。')
        if (size < 300 * bytesPerSecond) {
          socket.send(data)
          if(trace){if(!frames)firstFrame=performance.now();if(++frames%5===1)metric('PCM 推流',frames+' 帧 · 60 ms/帧')}
          size += data.byteLength
          if (size >= 300 * bytesPerSecond) stop()
        }
      } else if (size < maxSize) {
        chunks.push(data)
        size += data.byteLength
        if (size >= maxSize) stop()
      }
    }
    stream.getAudioTracks()[0].onended = () => finish('麦克风已断开。')
    source.connect(node).connect(context.destination)
    return { stop, cancel }
  } catch (error) {
    cancel()
    if (error instanceof DOMException) {
      if (error.name === 'NotAllowedError') throw new Error('请允许浏览器访问麦克风。')
      if (['NotFoundError', 'OverconstrainedError'].includes(error.name))
        throw new Error('找不到麦克风，请检查输入设备。')
    }
    throw error
  }
}
