import { createHash, createHmac } from 'node:crypto'

export interface TencentCredentials {
  secretId: string
  secretKey: string
  appId: string
  region: string
}

const actions = {
  GetUserAppId: ['cam', '2019-01-16'],
  SentenceRecognition: ['asr', '2019-06-14'],
  TextToVoice: ['tts', '2019-08-23'],
} as const

const hash = (input: string) => createHash('sha256').update(input).digest('hex')
const hmac = (key: string | Buffer, input: string) => createHmac('sha256', key).update(input).digest()

export function requireCredentials({ secretId, secretKey }: TencentCredentials) {
  if (!secretId.trim() || !secretKey.trim()) throw new Error('请先配置腾讯云 SecretId 和 SecretKey。')
}

export async function tencentRequest(
  action: keyof typeof actions,
  payload: Record<string, unknown>,
  config: TencentCredentials,
): Promise<Record<string, unknown>> {
  requireCredentials(config)
  const [service, version] = actions[action]
  const host = `${service}.tencentcloudapi.com`
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const body = JSON.stringify(payload)
  const contentType = 'application/json; charset=utf-8'
  const scope = `${date}/${service}/tc3_request`
  const signedHeaders = 'content-type;host;x-tc-action'
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`
  const canonical = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${hash(body)}`
  const toSign = `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${hash(canonical)}`
  const dateKey = hmac(`TC3${config.secretKey}`, date)
  const signingKey = hmac(hmac(dateKey, service), 'tc3_request')
  const signature = hmac(signingKey, toSign).toString('hex')
  const authorization = `TC3-HMAC-SHA256 Credential=${config.secretId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const signal = AbortSignal.timeout(service === 'cam' ? 8000 : 30000)
  let result: Record<string, unknown> | undefined
  try {
    const response = await fetch(`https://${host}/`, {
      method: 'POST',
      redirect: 'error',
      signal,
      body,
      headers: {
        'Content-Type': contentType,
        Authorization: authorization,
        'X-TC-Action': action,
        'X-TC-Version': version,
        'X-TC-Timestamp': String(timestamp),
        ...(service !== 'cam' && config.region ? { 'X-TC-Region': config.region } : {}),
      },
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error()
    }
    const envelope = (await response.json()) as { Response?: Record<string, unknown> }
    result = envelope?.Response
  } catch {
    throw new Error(
      signal.aborted ? '腾讯云请求超时，请稍后重试。' : '腾讯云服务连接失败，请检查网络后重试。',
    )
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('腾讯云响应格式异常。')
  if (result.Error) {
    // Provider messages can contain credentials or request data. Return only local guidance.
    const code = String((result.Error as { Code?: string }).Code)
    if (/^(AuthFailure|UnauthorizedOperation)/.test(code))
      throw new Error('腾讯云鉴权失败，请检查密钥和服务权限。')
    if (/^(RequestLimitExceeded|LimitExceeded)/.test(code))
      throw new Error('腾讯云服务请求已达上限，请稍后重试。')
    if (/^(InvalidParameter|UnsupportedOperation)/.test(code))
      throw new Error('腾讯云请求参数不受支持，请检查语音配置。')
    throw new Error('腾讯云调用失败，请检查服务开通状态和账户额度。')
  }
  return result
}

const appIds = new Map<string, { value: Promise<string>; expiresAt: number }>()
const APP_ID_CACHE_LIMIT = 128
const APP_ID_TTL_MS = 10 * 60_000

export async function resolveAppId(config: TencentCredentials): Promise<string> {
  if (config.appId) return validateAppId(config.appId)
  requireCredentials(config)
  const key = hash(JSON.stringify([config.secretId, config.secretKey]))
  const cached = appIds.get(key)
  const now = Date.now()
  if (cached && cached.expiresAt > now) return cached.value
  appIds.delete(key)
  if (appIds.size >= APP_ID_CACHE_LIMIT) {
    const oldest = appIds.keys().next().value
    if (oldest !== undefined) appIds.delete(oldest)
  }
  // Share concurrent lookups, but let the next request retry any failed lookup.
  const value = tencentRequest('GetUserAppId', {}, config).then((result) => validateAppId(result.AppId))
  appIds.set(key, { value, expiresAt: now + APP_ID_TTL_MS })
  try {
    return await value
  } catch (error) {
    if (appIds.get(key)?.value === value) appIds.delete(key)
    throw error
  }
}

function validateAppId(appId: unknown): string {
  if ((typeof appId !== 'number' && typeof appId !== 'string') || !/^[1-9]\d{0,19}$/.test(String(appId))) {
    throw new Error('无法获取有效的腾讯云 AppID，请在设置中填写。')
  }
  return String(appId)
}
