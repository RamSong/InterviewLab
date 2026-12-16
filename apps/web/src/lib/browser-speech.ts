import type { PublicSettingsView } from '@interviewlab/shared'
import { debugging, metric } from './debug'

export type BrowserVoiceOption = { id: string; name: string; lang: string; local: boolean }

function voicePriority(voice: SpeechSynthesisVoice) {
  const lang = voice.lang.toLowerCase().replace('_', '-')
  const group = lang === 'zh-cn' ? 0 : lang.startsWith('zh') ? 1 : 2
  return group * 4 + (voice.localService ? 0 : 2) + (/natural|自然/i.test(voice.name) ? 0 : 1)
}

async function availableVoices() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return []
  const synth = window.speechSynthesis
  let voices = synth.getVoices()
  if (!voices.length) {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(done, 300)
      function done() {
        window.clearTimeout(timer)
        synth.removeEventListener('voiceschanged', done)
        resolve()
      }
      synth.addEventListener('voiceschanged', done, { once: true })
    })
    voices = synth.getVoices()
  }
  return voices.slice().sort((a, b) => voicePriority(a) - voicePriority(b))
}

export async function listBrowserVoices(): Promise<BrowserVoiceOption[]> {
  const options = new Map<string, BrowserVoiceOption>()
  for (const voice of await availableVoices()) {
    const id = voice.voiceURI || voice.name
    if (id && id.length <= 256 && !options.has(id)) {
      options.set(id, {
        id,
        name: `${voice.name} (${voice.lang})`,
        lang: voice.lang,
        local: voice.localService,
      })
    }
  }
  return [...options.values()]
}

export async function browserSpeak(text: string, settings: PublicSettingsView, signal: AbortSignal) {
  if (signal.aborted) return
  if (
    typeof window === 'undefined' ||
    !window.speechSynthesis ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    throw new Error('当前浏览器不支持系统内置语音合成。')
  }
  const synth = window.speechSynthesis
  const { browserVoice, speed, volume } = settings.tts
  const voices = await availableVoices()
  if (signal.aborted) return
  const selected =
    (browserVoice && voices.find((v) => v.voiceURI === browserVoice || v.name === browserVoice)) ||
    voices.find((v) => /^zh/i.test(v.lang))
  const utterance = new SpeechSynthesisUtterance(text)
  if (selected) utterance.voice = selected
  utterance.lang = selected?.lang || 'zh-CN'
  utterance.rate = Math.min(2, Math.max(0.5, Number((1 + speed * 0.15).toFixed(2))))
  utterance.volume = Math.min(1, Math.max(0.1, Number((1 + volume * 0.08).toFixed(2))))
  synth.cancel()
  await new Promise<void>((resolve, reject) => {
    function finish(error?: Error) {
      signal.removeEventListener('abort', abort)
      utterance.onstart = utterance.onend = utterance.onerror = null
      if (error) reject(error)
      else resolve()
    }
    function abort() {
      finish()
      synth.cancel()
    }
    if (debugging()) {
      const start = performance.now()
      utterance.onstart = () =>
        metric('本地 TTS', `${Math.round(performance.now() - start)} ms · ${selected?.name ?? '系统默认'}`)
    }
    utterance.onend = () => finish()
    utterance.onerror = ({ error }) => {
      if (signal.aborted || error === 'canceled' || error === 'interrupted') finish()
      else finish(new Error(`系统朗读失败（${error}），请检查语音包或更换发音人。`))
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      synth.speak(utterance)
    } catch {
      finish(new Error('无法启动系统朗读，请检查浏览器语音权限。'))
    }
  })
}

interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: (event: { results: SpeechRecognitionResultList }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
  start(): void
  stop(): void
  abort(): void
}
type RecognitionConstructor = new () => Recognition
type TextHandler = (text: string) => void

export function browserRecord(lang: string, onText: TextHandler, onError: TextHandler, onEnd: () => void) {
  const browser = window as Window & {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  const NativeRecognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  if (!NativeRecognition)
    throw new Error(
      '当前浏览器不支持内置语音识别（建议使用 Edge 或 Chrome），可改用文字输入或配置腾讯云识别。',
    )
  const recognition = new NativeRecognition()
  let ended = false
  let start = debugging() ? performance.now() : 0
  recognition.lang = lang
  recognition.continuous = true
  recognition.interimResults = true
  recognition.onresult = ({ results }) => {
    if (ended) return
    const text = Array.from(results, (item) => item[0].transcript).join('')
    if (text && start) {
      metric('浏览器 ASR', `首字 ${Math.round(performance.now() - start)} ms`)
      start = 0
    }
    onText(text)
  }
  recognition.onerror = ({ error }) => {
    if (ended) return
    ended = true
    const messages: Record<string, string> = {
      'not-allowed': '未获得麦克风权限。',
      'no-speech': '未检测到说话声音，请重试。',
      'audio-capture': '无法使用麦克风，请检查系统默认输入设备。',
      network: '浏览器语音识别服务无法连接，请检查网络或改用文字输入。',
    }
    onError(messages[error] ?? `浏览器语音识别失败（${error}）`)
    onEnd()
  }
  recognition.onend = () => {
    if (ended) return
    ended = true
    onEnd()
  }
  recognition.start()
  return {
    stop() {
      if (!ended) recognition.stop()
    },
    cancel() {
      if (ended) return
      ended = true
      recognition.abort()
    },
  }
}
