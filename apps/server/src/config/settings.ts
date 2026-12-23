import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import {
  MASK,
  RuntimeSettingsSchema,
  ProviderProfileInputSchema,
  ActivateProviderSchema,
  type ProviderKind,
  type ProviderProfileInput,
  type ProviderProfileView,
  type RuntimeSettings,
  type PublicSettingsView,
  type SpeechProvider,
} from '@interviewlab/shared'
import type { Store } from '../database/db'
import { ensure } from '../errors'
import { checkBase, checkWsUrl } from '../providers/llm'

const groups = ['tencent', 'asr', 'tts'] as const
const cache = new WeakMap<
  Store,
  Map<string, { prefs: RuntimeSettings; profiles: Map<string, ProviderProfileView> }>
>()
const secretFields = ['apiKey', 'secretId', 'secretKey'] as const
function mask<T extends { apiKey?: string; secretId?: string; secretKey?: string }>(value: T): T {
  const copy = { ...value }
  for (const k of secretFields) if (copy[k]) copy[k] = MASK
  return copy
}
function endpoint(p: ProviderProfileInput) {
  return JSON.stringify([
    p.kind,
    p.kind === 'llm' ? p.vendor : p.provider,
    p.baseUrl,
    'wsUrl' in p ? p.wsUrl : '',
    'workspaceId' in p ? p.workspaceId : '',
  ])
}
export class Settings {
  constructor(
    private store: Store,
    private owner: string,
  ) {}
  private get env() {
    return this.store.env.defaults
  }
  private encrypt(value: unknown, aad = this.owner) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', this.store.env.key, iv)
    cipher.setAAD(Buffer.from(aad))
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }
  private decrypt(cipher: unknown, aad = this.owner): unknown {
    const data = Buffer.from(String(cipher), 'base64')
    const dec = createDecipheriv('aes-256-gcm', this.store.env.key, data.subarray(0, 12))
    dec.setAAD(Buffer.from(aad))
    dec.setAuthTag(data.subarray(12, 28))
    return JSON.parse(Buffer.concat([dec.update(data.subarray(28)), dec.final()]).toString())
  }
  private write(prefs: RuntimeSettings) {
    this.store.db
      .prepare('INSERT OR REPLACE INTO user_settings VALUES(?,?)')
      .run(this.owner, this.encrypt({ ...prefs, _v: 3 }))
  }
  private put(p: ProviderProfileInput, id: string) {
    this.store.db
      .prepare('INSERT OR REPLACE INTO provider_profiles VALUES(?,?,?,?,?)')
      .run(this.owner, id, p.kind, new Date().toISOString(), this.encrypt(p, `${this.owner}:${p.kind}:${id}`))
  }
  private state() {
    let owners = cache.get(this.store)
    if (!owners) {
      owners = new Map()
      cache.set(this.store, owners)
    }
    const hit = owners.get(this.owner)
    if (hit) return hit
    const row = this.store.db.prepare('SELECT cipher FROM user_settings WHERE owner=?').get(this.owner)
    const raw = row ? this.decrypt(row.cipher) : undefined
    const prefs = RuntimeSettingsSchema.parse(
      raw ?? { asr: this.env.asr, tts: this.env.tts, tencent: { region: this.env.tencent.region } },
    )
    const version = raw && typeof raw === 'object' && '_v' in raw && typeof raw._v === 'number' ? raw._v : 0
    if (raw && typeof raw === 'object' && version < 3) {
      if (version < 2) prefs.tts.autoPlay = true
      if (prefs.tts.voiceType === 501004) prefs.tts.voiceType = this.env.tts.voiceType
      if ('activeProviders' in raw) this.write(prefs)
    }
    // Upgrade pre-profile rows once, preserving personal credentials separately from the defaults.
    if (raw && typeof raw === 'object' && !('activeProviders' in raw))
      this.store.transaction(() => {
        const add = (kind: ProviderKind, fields: object) => {
          const id = randomUUID()
          this.put(ProviderProfileInputSchema.parse({ ...fields, kind, name: '原个人配置' }), id)
          prefs.activeProviders[kind] = id
        }
        if (prefs.llm.useCustom) {
          add('llm', { ...prefs.llm, vendor: 'custom' })
          prefs.llm.apiKey = prefs.llm.baseUrl = prefs.llm.model = ''
        }
        if (prefs.decision.useCustom) {
          add('decision', prefs.decision)
          prefs.decision = RuntimeSettingsSchema.parse({}).decision
        }
        for (const kind of ['asr', 'tts'] as const) {
          const v = prefs[kind]
          if (v.useIndependentCreds || prefs.tencent.useCustom)
            add(kind, {
              ...v,
              ...(v.useIndependentCreds ? {} : prefs.tencent),
              provider: 'tencent',
              transport: v.mode === 'sentence' ? 'sentence' : 'realtime',
            })
          if (v.mode === 'browser') prefs.activeProviders[kind] = 'browser'
          if (v.useIndependentCreds) v.secretId = v.secretKey = v.appId = ''
          v.useIndependentCreds = false
        }
        if (prefs.tencent.useCustom) prefs.tencent.secretId = prefs.tencent.secretKey = prefs.tencent.appId = ''
        prefs.llm.useCustom = prefs.decision.useCustom = prefs.tencent.useCustom = false
        this.write(prefs)
      })
    const profiles = new Map<string, ProviderProfileView>()
    for (const r of this.store.db
      .prepare('SELECT * FROM provider_profiles WHERE owner=? ORDER BY rowid')
      .all(this.owner)) {
      const id = String(r.id)
      const p = ProviderProfileInputSchema.parse(this.decrypt(r.cipher, `${this.owner}:${r.kind}:${id}`))
      profiles.set(id, { ...p, id, updatedAt: String(r.updated_at) })
    }
    const state = { prefs, profiles }
    if (owners.size >= 256) owners.delete(owners.keys().next().value!)
    owners.set(this.owner, state)
    return state
  }
  private refresh() {
    cache.get(this.store)?.delete(this.owner)
    return this.public()
  }
  private merge(input?: unknown) {
    const previous = this.state().prefs
    if (input === undefined) return previous
    const draft = RuntimeSettingsSchema.parse(input)
    draft.activeProviders = { ...previous.activeProviders }
    for (const k of ['llm', 'decision'] as const)
      if (draft[k].apiKey === MASK) {
        ensure(previous[k].baseUrl === draft[k].baseUrl, '更改服务地址后请重新填写密钥')
        draft[k].apiKey = previous[k].apiKey
      }
    for (const k of groups)
      for (const key of ['secretId', 'secretKey'] as const)
        if (draft[k][key] === MASK) draft[k][key] = previous[k][key]
    return draft
  }
  save(input: unknown) {
    const s = this.merge(input)
    if (s.decision.useCustom) {
      ensure(s.decision.apiKey && s.decision.model, '请填写决策模型和个人密钥')
      checkBase(s.decision.baseUrl, this.env.decision.baseUrl)
    }
    if (s.llm.useCustom) {
      ensure(s.llm.model, '请填写模型名称')
      checkBase(s.llm.baseUrl, this.env.llm.baseUrl)
    }
    for (const k of groups)
      if (k === 'tencent' ? s.tencent.useCustom : s[k].useIndependentCreds)
        ensure(s[k].secretId && s[k].secretKey, '请填写完整的腾讯云 SecretId 和 SecretKey')
    this.write(s)
    return this.refresh()
  }
  reset() {
    this.store.db.prepare('DELETE FROM user_settings WHERE owner=?').run(this.owner)
    return this.refresh()
  }
  listProfiles() {
    return Array.from(this.state().profiles.values(), (p) => mask(p))
  }
  saveProfile(input: unknown, existingId?: string, activate = false) {
    const p = ProviderProfileInputSchema.parse(input)
    const previous = existingId ? this.state().profiles.get(existingId) : undefined
    if (existingId) ensure(previous && previous.kind === p.kind, '找不到该类型的个人渠道', 404)
    ensure(!p.id || p.id === existingId, '不能指定或更改渠道 ID')
    const unchanged = previous && endpoint(previous) === endpoint(p)
    if (p.apiKey === MASK) {
      ensure(previous && unchanged, '更改地址或供应商后请重新填写密钥')
      p.apiKey = previous.apiKey
    }
    if (previous?.apiKey && !unchanged) ensure(p.apiKey, '更改地址后请重新填写密钥')
    const trusted = this.store.env.trustedBases
    if (p.baseUrl) checkBase(p.baseUrl, trusted)
    if (p.kind === 'decision') ensure(p.apiKey, '请填写决策密钥')
    if (p.kind === 'asr' || p.kind === 'tts') {
      if (p.kind === 'asr' && p.wsUrl) checkWsUrl(p.wsUrl, trusted)
      for (const key of ['secretId', 'secretKey'] as const)
        if (p[key] === MASK) {
          ensure(previous && unchanged && key in previous && 'secretId' in previous, '请重新填写腾讯云凭据')
          p[key] = previous[key]
        }
      if (p.provider === 'tencent') {
        ensure(p.secretId && p.secretKey, '请填写腾讯云 SecretId 和 SecretKey')
        if (p.kind === 'tts') ensure(p.sampleRate !== 22050, '腾讯云不支持该采样率')
        else ensure(p.transport === 'realtime' || p.engineType !== '16k_zh_large', '一句话识别不支持该引擎')
      } else {
        ensure(p.model, '请填写语音模型')
        if (p.provider === 'aliyun') {
          ensure(p.apiKey, '请填写百炼密钥')
          if (p.kind === 'asr') ensure(p.transport === 'realtime', '百炼仅支持实时识别')
        } else
          ensure(p.kind === 'asr' && p.transport === 'realtime' ? p.wsUrl : p.baseUrl, '请填写本地服务地址')
        if (p.kind === 'tts') ensure(p.voice, '请填写音色')
      }
    }
    const id = existingId ?? randomUUID()
    const prefs = this.state().prefs
    this.store.transaction(() => {
      this.put(p, id)
      if (activate) this.write({ ...prefs, activeProviders: { ...prefs.activeProviders, [p.kind]: id } })
    })
    return this.refresh()
  }
  deleteProfile(id: string) {
    const { profiles, prefs } = this.state(),
      p = profiles.get(id)
    ensure(p, '个人渠道不存在', 404)
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM provider_profiles WHERE owner=? AND id=?').run(this.owner, id)
      if (prefs.activeProviders[p.kind] === id)
        this.write({ ...prefs, activeProviders: { ...prefs.activeProviders, [p.kind]: 'default' } })
    })
    return this.refresh()
  }
  activateProfile(kind: ProviderKind, id: string) {
    ActivateProviderSchema.parse({ kind, id })
    const { profiles, prefs } = this.state()
    ensure(
      id === 'default' ||
        (id === 'browser' && (kind === 'asr' || kind === 'tts')) ||
        profiles.get(id)?.kind === kind,
      '渠道不存在或类型不匹配',
    )
    this.write({ ...prefs, activeProviders: { ...prefs.activeProviders, [kind]: id } })
    return this.refresh()
  }
  public(): PublicSettingsView {
    const s = structuredClone(this.state().prefs),
      e = this.env
    const { aliyun, localAudio, speechDefaults: d } = this.store.env
    const active = this.effective()
    const hasEnvLlm = !!(e.llm.baseUrl && e.llm.model),
      hasEnvDecision = !!(e.decision.apiKey && e.decision.baseUrl),
      hasEnvTencent = !!(e.tencent.secretId && e.tencent.secretKey)
    const hasEnvAliyunSpeech = !!aliyun.apiKey,
      hasEnvLocalAsr = !!(localAudio.asrWsUrl || localAudio.baseUrl),
      hasEnvLocalTts = !!localAudio.baseUrl
    const summary = (kind: 'asr' | 'tts', provider: SpeechProvider) => ({
      provider,
      model:
        provider === 'aliyun'
          ? kind === 'asr'
            ? aliyun.asrModel
            : aliyun.ttsModel
          : provider === 'local'
            ? kind === 'asr'
              ? localAudio.asrModel
              : localAudio.ttsModel
            : provider === 'tencent'
              ? kind === 'asr'
                ? e.asr.engineType
                : String(e.tts.voiceType)
              : '',
      configured:
        provider === 'browser' ||
        (provider === 'tencent'
          ? hasEnvTencent
          : provider === 'aliyun'
            ? hasEnvAliyunSpeech
            : kind === 'asr'
              ? hasEnvLocalAsr
              : hasEnvLocalTts),
    })
    return {
      ...s,
      llm: mask(s.llm),
      decision: mask(s.decision),
      asr: mask(s.asr),
      tts: mask(s.tts),
      tencent: mask(s.tencent),
      profiles: this.listProfiles(),
      hasEnvLlm,
      hasEnvDecision,
      hasEnvTencent,
      hasEnvAliyunSpeech,
      hasEnvLocalAsr,
      hasEnvLocalTts,
      envDefaults: {
        llm: { provider: e.llm.baseUrl.startsWith('https://api.modelarts-maas.com/') ? 'huawei' : 'openai', model: e.llm.model, configured: hasEnvLlm },
        decision: { provider: e.decision.provider, model: e.decision.model, configured: hasEnvDecision },
        asr: { ...summary('asr', d.asrProvider), transport: d.asrTransport },
        tts: summary('tts', d.ttsProvider),
      },
      activeAsrProvider: active.asr.provider,
      activeAsrTransport: active.asr.transport,
      activeTtsProvider: active.tts.provider,
      usingCustomLlm: s.llm.useCustom || s.activeProviders.llm !== 'default',
      usingCustomTencent: s.tencent.useCustom,
      envModel: e.llm.model,
    }
  }
  effective(input?: unknown, override?: { kind: ProviderKind; id: string }) {
    const s = this.merge(input),
      e = this.env,
      { aliyun, localAudio, speechDefaults: d, trustedBases } = this.store.env
    const ids = { ...s.activeProviders, ...(override ? { [override.kind]: override.id } : {}) }
    const profiles = this.state().profiles
    if (override && override.id !== 'default')
      ensure(profiles.get(override.id)?.kind === override.kind, '渠道不存在', 404)
    const l = profiles.get(ids.llm),
      dec = profiles.get(ids.decision),
      a = profiles.get(ids.asr),
      t = profiles.get(ids.tts)
    const llm =
      l?.kind === 'llm'
        ? { ...s.llm, ...l }
        : s.llm.useCustom
          ? s.llm
          : { ...s.llm, baseUrl: e.llm.baseUrl, model: e.llm.model, apiKey: e.llm.apiKey, api: e.llm.api }
    const decision =
      dec?.kind === 'decision' ? { ...s.decision, ...dec } : s.decision.useCustom ? s.decision : e.decision
    const tencent = s.tencent.useCustom ? s.tencent : e.tencent
    function speech<T extends RuntimeSettings['asr'] | RuntimeSettings['tts']>(value: T) {
      const { appId, secretId, secretKey } = value.useIndependentCreds ? value : tencent
      return { ...value, region: tencent.region, appId, secretId, secretKey }
    }
    const asr = a?.kind === 'asr' ? a : undefined,
      tts = t?.kind === 'tts' ? t : undefined
    const ap: SpeechProvider =
      ids.asr === 'browser'
        ? 'browser'
        : (asr?.provider ?? (s.asr.useIndependentCreds || s.tencent.useCustom ? 'tencent' : d.asrProvider))
    const tp: SpeechProvider =
      ids.tts === 'browser'
        ? 'browser'
        : (tts?.provider ?? (s.tts.useIndependentCreds || s.tencent.useCustom ? 'tencent' : d.ttsProvider))
    const transport = asr?.transport ?? d.asrTransport
    return {
      debug: { ...s.debug },
      llm: { ...llm, trustedBase: l ? trustedBases : e.llm.baseUrl },
      decision: { ...decision, trustedBase: dec ? trustedBases : e.decision.baseUrl },
      tencent: { ...tencent },
      asr: {
        ...speech(s.asr),
        apiKey: ap === 'aliyun' ? aliyun.apiKey : '',
        workspaceId: aliyun.workspaceId,
        model: ap === 'aliyun' ? aliyun.asrModel : localAudio.asrModel,
        baseUrl: localAudio.baseUrl,
        wsUrl: localAudio.asrWsUrl,
        ...asr,
        provider: ap,
        transport,
        trustedBase: trustedBases,
      },
      tts: {
        ...speech(s.tts),
        apiKey: tp === 'aliyun' ? aliyun.apiKey : '',
        workspaceId: aliyun.workspaceId,
        model: tp === 'aliyun' ? aliyun.ttsModel : localAudio.ttsModel,
        voice: tp === 'aliyun' ? aliyun.ttsVoice : localAudio.ttsVoice,
        baseUrl: localAudio.baseUrl,
        ...tts,
        provider: tp,
        trustedBase: trustedBases,
      },
    }
  }
}
