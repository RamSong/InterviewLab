import { AsrSchema, TtsSchema, RuntimeSettingsSchema } from '@interviewlab/shared'
import type { FastifyInstance } from 'fastify'
import { Settings } from '../config/settings'
import type { Store } from '../database/db'
import { attachRealtimeAsrWebSocket, recognizeSentence } from '../providers/asr'
import {
  attachAliyunAsrWebSocket,
  attachLocalAsrWebSocket,
  recognizeLocalSentence,
  synthesizeAliyunTts,
  synthesizeLocalTts,
} from '../providers/speech-providers'
import { synthesizeSpeech } from '../providers/tts'
import { ensure, AppError } from '../errors'
const preview = { settings: RuntimeSettingsSchema.optional() }
export function speechRoutes(app: FastifyInstance, store: Store) {
  app.post('/api/v1/speech/asr', { bodyLimit: 3400000 }, async (r) => {
    const { audioBase64, format, settings } = AsrSchema.extend(preview).parse(r.body)
    const config = new Settings(store, r.owner).effective(settings).asr
    ensure(config.enabled, '请启用语音识别')
    if (config.provider === 'local') {
      try {
        return { text: await recognizeLocalSentence(audioBase64, format, config) }
      } catch {
        throw new AppError('本地识别失败，请检查地址、模型及音频格式', 502, 'ASR_FAILED')
      }
    }
    ensure(config.provider === 'tencent' && config.secretId && config.secretKey, '请启用并配置语音识别')
    ensure(config.engineType !== '16k_zh_large', '一句话识别请选择通用中文或英语引擎')
    try {
      return { text: await recognizeSentence(audioBase64, format, config) }
    } catch {
      throw new AppError('识别失败，请检查语音长度、格式和腾讯云权限', 502, 'ASR_FAILED')
    }
  })
  app.post('/api/v1/speech/tts', async (r) => {
    const { text, settings } = TtsSchema.extend(preview).parse(r.body)
    const config = new Settings(store, r.owner).effective(settings).tts
    ensure(config.enabled, '请启用语音合成')
    if (config.provider === 'aliyun' || config.provider === 'local') {
      try {
        return await (config.provider === 'aliyun' ? synthesizeAliyunTts : synthesizeLocalTts)(text, config)
      } catch {
        throw new AppError('合成失败，请检查渠道配置、模型和音色', 502, 'TTS_FAILED')
      }
    }
    ensure(config.provider === 'tencent' && config.secretId && config.secretKey, '请启用并配置语音合成')
    try {
      return await synthesizeSpeech(text, {
        ...config,
        sampleRate: config.sampleRate === 22050 ? 24000 : config.sampleRate,
      })
    } catch {
      throw new AppError('合成失败，请检查音色、采样率和腾讯云权限', 502, 'TTS_FAILED')
    }
  })
  app.get('/ws/v1/asr', { websocket: true }, (client, r) => {
    const config = new Settings(store, r.owner).effective().asr
    if (
      config.enabled &&
      config.transport === 'realtime' &&
      (config.provider === 'aliyun' || config.provider === 'local')
    ) {
      try {
        ;(config.provider === 'aliyun' ? attachAliyunAsrWebSocket : attachLocalAsrWebSocket)(client, config)
      } catch {
        client.send(JSON.stringify({ type: 'error', message: '实时识别配置无效' }))
        client.close()
      }
      return
    }
    if (!config.enabled || config.provider !== 'tencent' || !config.secretId || !config.secretKey) {
      client.send(JSON.stringify({ type: 'error', message: '请启用并配置语音识别' }))
      client.close()
      return
    }
    attachRealtimeAsrWebSocket(client, config)
  })
}
