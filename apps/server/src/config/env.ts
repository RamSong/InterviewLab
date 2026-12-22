import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import { RuntimeSettingsSchema, type SpeechProvider } from '@interviewlab/shared'

// Both pnpm start and the standalone runtime start in their own project root.
export function loadEnv(root = process.cwd(), vars?: NodeJS.ProcessEnv) {
  const path = resolve(root, '.env')
  const e = vars ?? { ...(existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {}), ...process.env }
  const data = resolve(root, e.DATA_DIR || 'data')
  const db =
    e.DATABASE_PATH === ':memory:'
      ? ':memory:'
      : resolve(root, e.DATABASE_PATH || resolve(data, 'interviewlab.db'))
  const port = Number(e.PORT || 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效')
  const host = e.DECISION_APIHOST || e.DECISON_APIHOST
  const secretId = e.TENCENT_SECRET_ID || e.TENCENTCLOUD_SECRET_ID || ''
  const secretKey = e.TENCENT_SECRET_KEY || e.TENCENTCLOUD_SECRET_KEY || ''
  const hasTencent = Boolean(secretId.trim() && secretKey.trim())
  const decisionUrl =
    e.DECISION_BASE_URL || e.DECISION_OPENAIURL || (host ? `https://${host}/compatible-mode/v1` : '')
  const aliyunHost = URL.canParse(decisionUrl) && /(^|\.)aliyuncs\.com$/i.test(new URL(decisionUrl).hostname)
  const legacyAliyun = !e.DECISION_BASE_URL && Boolean(e.DECISION_OPENAIURL || host)
  const provider = e.DECISION_PROVIDER || (aliyunHost || legacyAliyun ? 'aliyun' : 'ant')
  const aliyun = {
    workspaceId: e.ALIYUN_WORKSPACE_ID || '',
    apiKey: e.ALIYUN_API_KEY || '',
    asrModel: e.ALIYUN_ASR_MODEL || 'paraformer-realtime-v2',
    ttsModel: e.ALIYUN_TTS_MODEL || 'cosyvoice-v3-flash',
    ttsVoice: e.ALIYUN_TTS_VOICE || 'longxiaochun_v2',
  }
  const localAudio = {
    asrWsUrl: e.LOCAL_ASR_WS_URL || '',
    baseUrl: e.LOCAL_AUDIO_BASE_URL || '',
    asrModel: e.LOCAL_ASR_MODEL || '',
    ttsModel: e.LOCAL_TTS_MODEL || '',
    ttsVoice: e.LOCAL_TTS_VOICE || '',
  }
  function choose(value: string | undefined, local: boolean): SpeechProvider {
    if (value === 'tencent' || value === 'aliyun' || value === 'local' || value === 'browser') return value
    return hasTencent ? 'tencent' : aliyun.apiKey ? 'aliyun' : local ? 'local' : 'browser'
  }
  const asrProvider = choose(
    e.ASR_PROVIDER || (e.ASR_MODE === 'browser' ? 'browser' : undefined),
    !!(localAudio.asrWsUrl || localAudio.baseUrl),
  )
  const ttsProvider = choose(e.TTS_PROVIDER || e.TTS_MODE, !!localAudio.baseUrl)
  const asrTransport: 'sentence' | 'realtime' =
    asrProvider !== 'aliyun' &&
    (e.ASR_MODE === 'sentence' || (asrProvider === 'local' && !localAudio.asrWsUrl))
      ? 'sentence'
      : 'realtime'
  const asrMode =
    asrProvider === 'browser' ? 'browser' : asrTransport === 'sentence' ? 'sentence' : 'realtime_ws'
  const ttsMode = ttsProvider === 'browser' ? 'browser' : 'tencent'
  const defaults = RuntimeSettingsSchema.parse({
    decision: {
      provider,
      baseUrl:
        decisionUrl || (provider === 'ant' && e.DECISION_API_KEY ? 'https://maas-api.antdigital.com/v1' : ''),
      apiKey: e.DECISION_API_KEY || (provider === 'aliyun' ? e.DECISION_KEY || e.DASHSCOPE_API_KEY : ''),
      model: e.DECISION_MODEL || (provider === 'ant' ? 'lingdt-decision-fast-1.0' : 'decision-model'),
      auth: e.DECISION_AUTH || (provider === 'ant' ? 'bearer' : 'raw'),
    },
    llm: {
      baseUrl: e.LLM_BASE_URL || e.INTERVIEWLAB_LLM_BASE_URL,
      model: e.LLM_MODEL || e.INTERVIEWLAB_LLM_MODEL,
      apiKey: e.LLM_API_KEY || e.INTERVIEWLAB_LLM_API_KEY,
      api: (e.LLM_API || e.INTERVIEWLAB_LLM_API) === 'responses' ? 'responses' : 'chat',
    },
    tencent: {
      appId: e.TENCENT_APP_ID || e.TENCENTCLOUD_APP_ID,
      region: e.TENCENT_REGION || 'ap-beijing',
      secretId,
      secretKey,
    },
    asr: { mode: asrMode, enabled: e.ASR_ENABLED !== 'false' },
    tts: { mode: ttsMode, enabled: e.TTS_ENABLED !== 'false', voiceType: Number(e.TTS_VOICE_TYPE || 501004) },
  })
  let secret = e.SESSION_SECRET
  if (!secret) {
    if (db === ':memory:') secret = randomBytes(32).toString('hex')
    else {
      mkdirSync(data, { recursive: true, mode: 0o700 })
      const file = resolve(data, '.settings.key')
      if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
      secret = readFileSync(file, 'utf8').trim()
    }
  }
  if (secret.length < 32) throw new Error('请使用至少 32 位 SESSION_SECRET，或留空自动生成')
  return {
    defaults,
    aliyun,
    localAudio,
    speechDefaults: { asrProvider, asrTransport, ttsProvider },
    trustedBases: [
      defaults.llm.baseUrl,
      defaults.decision.baseUrl,
      localAudio.baseUrl,
      localAudio.asrWsUrl,
    ].filter(Boolean),
    db,
    port,
    host: e.HOST || '127.0.0.1',
    key: createHash('sha256').update(secret).digest(),
    knowledge: resolve(root, e.KNOWLEDGE_DIR || 'knowledge'),
    web: resolve(root, existsSync(resolve(root, 'public/index.html')) ? 'public' : 'apps/web/dist'),
    secure: e.COOKIE_SECURE === 'true',
  }
}
export type Env = ReturnType<typeof loadEnv>
