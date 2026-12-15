import { randomUUID } from 'node:crypto'
import type { RuntimeSettings } from '@interviewlab/shared'
import { tencentRequest } from './tc3'

type TtsConfig = RuntimeSettings['tts'] & { region: string }

// Leave headroom below TextToVoice limits and prefer a natural pause.
function splitSpeech(text: string): string[] {
  const chars = Array.from(text)
  const chunks: string[] = []
  for (let start = 0; start < chars.length;) {
    let end = start
    let pause = start
    let bytes = 0
    while (end < chars.length && end - start < 140) {
      const char = chars[end]
      bytes += Buffer.byteLength(char)
      if (bytes > 450) break
      end++
      if (/[。！？；，、,.!?;\s]/u.test(char)) pause = end
    }
    if (end < chars.length && pause - start >= (end - start) / 2) end = pause
    const chunk = chars.slice(start, end).join('')
    if (chunk.trim()) chunks.push(chunk)
    start = end
  }
  return chunks
}

export async function synthesizeSpeech(text: string, config: TtsConfig) {
  if (!config.enabled) throw new Error('语音合成未启用。')
  if (!text.trim() || text.length > 1800) throw new Error('合成文本长度应为 1 到 1800 个字符。')
  const sampleRate = config.voiceType < 200000 && config.sampleRate === 24000 ? 16000 : config.sampleRate
  const start = performance.now()
  const segments: string[] = []
  for (const chunk of splitSpeech(text)) {
    const { Audio } = await tencentRequest(
      'TextToVoice',
      {
        Text: chunk,
        SessionId: randomUUID(),
        VoiceType: config.voiceType,
        Speed: config.speed,
        Volume: config.volume,
        SampleRate: sampleRate,
        Codec: config.codec,
      },
      config,
    )
    if (typeof Audio !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(Audio) || Audio.length % 4) {
      throw new Error('腾讯云未返回有效的合成音频。')
    }
    segments.push(Audio)
  }
  return {
    audioBase64: segments[0],
    segments,
    mimeType: config.codec === 'mp3' ? 'audio/mpeg' : 'audio/wav',
    voiceType: config.voiceType,
    sampleRate,
    elapsedMs: Math.round(performance.now() - start),
  }
}
