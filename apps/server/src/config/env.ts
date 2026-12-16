import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import { RuntimeSettingsSchema } from '@interviewlab/shared'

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
  const asrMode =
    e.ASR_MODE === 'realtime_ws' || e.ASR_MODE === 'sentence' || e.ASR_MODE === 'browser'
      ? e.ASR_MODE
      : hasTencent
        ? 'realtime_ws'
        : 'browser'
  const ttsMode =
    e.TTS_MODE === 'tencent' || e.TTS_MODE === 'browser' ? e.TTS_MODE : hasTencent ? 'tencent' : 'browser'
  const defaults = RuntimeSettingsSchema.parse({
    decision: {
      baseUrl: e.DECISION_OPENAIURL || (host ? 'https://' + host + '/compatible-mode/v1' : ''),
      apiKey: e.DECISION_KEY || e.DASHSCOPE_API_KEY,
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
