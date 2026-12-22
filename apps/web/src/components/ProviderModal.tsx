import { useEffect, useRef, useState } from 'react'
import {
  MASK,
  ProviderProfileInputSchema,
  type ProviderKind,
  type ProviderProfileView,
  type PublicSettingsView,
} from '@interviewlab/shared'
import { api } from '../lib/api'
import { Dropdown } from './Dropdown'

type Fields = Record<string, string>
const ant = (model: string) => ({
  name: `蚂蚁 ${model}`,
  provider: 'ant',
  model: model.toLowerCase(),
  baseUrl: 'https://maas-api.antdigital.com/v1',
  auth: 'bearer',
})
const dash = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
const presets: Record<ProviderKind, Fields[]> = {
  llm: [
    {
      name: '华为 ModelArts',
      vendor: 'huawei',
      baseUrl: 'https://api.modelarts-maas.com/openai/v1',
      model: 'DeepSeek-V4.1-Flash-1214',
    },
    { name: '阿里云百炼', vendor: 'aliyun', baseUrl: dash },
    { name: 'OpenAI 兼容', vendor: 'openai', baseUrl: 'https://api.openai.com/v1' },
    { name: '本地部署', vendor: 'local' },
    { name: '自定义', vendor: 'custom' },
  ],
  decision: [
    ant('LingDT-Decision-1.0'),
    ant('LingDT-Decision-1.1-27B'),
    ant('LingDT-Decision-1.1-4B'),
    ant('LingDT-Decision-Fast-1.0'),
    {
      name: '阿里云 decision-model',
      provider: 'aliyun',
      baseUrl: dash,
      model: 'decision-model',
      auth: 'raw',
    },
    { name: '自定义', provider: 'custom', auth: 'bearer' },
  ],
  asr: [
    { name: '腾讯云语音识别', provider: 'tencent' },
    { name: '阿里云百炼 Paraformer', provider: 'aliyun', model: 'paraformer-realtime-v2' },
    { name: '本地部署语音识别', provider: 'local' },
  ],
  tts: [
    { name: '腾讯云自然语音', provider: 'tencent' },
    {
      name: '阿里云百炼 CosyVoice',
      provider: 'aliyun',
      model: 'cosyvoice-v3-flash',
      voice: 'longxiaochun_v2',
    },
    { name: '本地部署语音合成', provider: 'local' },
  ],
}
const defaults = {
  api: 'chat',
  transport: 'realtime',
  engineType: '16k_zh',
  region: 'ap-beijing',
  timeoutMs: '4000',
  voiceType: '501004',
  sampleRate: '24000',
  codec: 'mp3',
}
export function ProviderModal({
  kind,
  profile,
  close,
  saved,
}: {
  kind: ProviderKind
  profile?: ProviderProfileView
  close: () => void
  saved: (s: PublicSettingsView) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [fields, setFields] = useState<Fields>(() => ({
    ...defaults,
    ...(profile
      ? Object.fromEntries(Object.entries(profile).map(([k, v]) => [k, String(v)]))
      : presets[kind][0]),
  }))
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [models, setModels] = useState<string[]>([])
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const speech = kind === 'asr' || kind === 'tts',
    tencent = fields.provider === 'tencent',
    local = fields.provider === 'local',
    ws = kind === 'asr' && fields.transport === 'realtime'
  function update(key: string, value: string) {
    setError('')
    setModels([])
    const next = { ...fields, [key]: value }
    if (['baseUrl', 'workspaceId', 'wsUrl', 'transport'].includes(key)) next.apiKey = ''
    if (key === 'transport') {
      next.wsUrl = ''
      next.baseUrl = ''
      if (value === 'sentence') next.engineType = '16k_zh'
    }
    setFields(next)
  }
  function input(key: string, label: string, secret = false, placeholder = '') {
    const masked = secret && fields[key] === MASK
    return (
      <label className="pref-field">
        <span>{label}</span>
        <input
          type={secret ? 'password' : 'text'}
          autoComplete={secret ? 'new-password' : 'off'}
          value={masked ? '' : (fields[key] ?? '')}
          placeholder={masked ? `${MASK} 已保存，留空保留` : placeholder}
          maxLength={secret ? 2048 : 1024}
          onChange={(e) => update(key, e.target.value)}
        />
      </label>
    )
  }
  function select(key: string, label: string, values: string[][]) {
    return (
      <div className="pref-field">
        <span>{label}</span>
        <Dropdown
          ariaLabel={label}
          value={fields[key]}
          onChange={(v) => update(key, v)}
          options={values.map(([id, name]) => ({ id, name }))}
        />
      </div>
    )
  }
  async function submit() {
    setBusy(true)
    setError('')
    try {
      const parsed = ProviderProfileInputSchema.safeParse({
        ...fields,
        kind,
        timeoutMs: Number(fields.timeoutMs),
        voiceType: Number(fields.voiceType),
        sampleRate: Number(fields.sampleRate),
      })
      if (!parsed.success) throw new Error('请检查备注名、服务地址、模型名称及参数格式。')
      const path = '/settings/providers' + (profile ? `/${profile.id}` : '')
      saved(
        await api<PublicSettingsView>(path, { ...parsed.data, activate: !profile }, profile ? 'PUT' : 'POST'),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }
  async function fetchModels() {
    setBusy(true)
    setError('')
    try {
      const { models } = await api<{ models: string[] }>(
        '/settings/llm-models',
        fields.apiKey === MASK
          ? { profileId: profile?.id }
          : { settings: { llm: { ...fields, useCustom: true } } },
      )
      setModels(models)
      if (!models.length) setError('服务未返回模型列表。')
    } catch (e) {
      setError(e instanceof Error ? e.message : '获取失败')
    } finally {
      setBusy(false)
    }
  }
  const title = profile ? '编辑供应商' : '新增供应商'
  return (
    <dialog
      className="position-modal provider-modal"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" type="button" disabled={busy} aria-label="关闭" onClick={close}>
            ×
          </button>
        </header>
        <fieldset className="pref-form" disabled={busy}>
          <div className="provider-presets">
            {presets[kind].map((p) => (
              <button
                key={p.name}
                type="button"
                className="btn btn-sm"
                aria-pressed={
                  (fields.vendor || fields.provider) === (p.vendor || p.provider) &&
                  (p.provider !== 'ant' || fields.model === p.model)
                }
                onClick={() => {
                  setFields({ ...defaults, ...p })
                  setError('')
                  setModels([])
                }}
              >
                {p.name}
              </button>
            ))}
          </div>
          {input('name', '备注名')}
          {kind === 'asr' &&
            fields.provider !== 'aliyun' &&
            select('transport', '识别方式', [
              ['realtime', '实时识别'],
              ['sentence', '一句话识别'],
            ])}
          {(!speech || local) &&
            input(
              ws ? 'wsUrl' : 'baseUrl',
              ws ? 'WebSocket 地址' : '服务地址（Base URL）',
              false,
              ws ? 'wss://…' : 'https://…/v1',
            )}
          {(!speech || local) && <small>更改地址后需重新填写密钥。内网地址须与管理员配置完全一致。</small>}
          {speech && fields.provider === 'aliyun' && input('workspaceId', '业务空间 ID（可选）')}
          {tencent ? (
            <>
              <div className="pref-grid">
                {input('secretId', 'SecretId', true)}
                {input('secretKey', 'SecretKey', true)}
                {input('appId', 'AppID（可自动查询）')}
                {input('region', '地域')}
              </div>
              {kind === 'asr'
                ? select('engineType', '识别引擎', [
                    ['16k_zh', '中文'],
                    ['16k_en', '英语'],
                    ...(ws ? [['16k_zh_large', '中文大模型']] : []),
                  ])
                : input('voiceType', '音色 ID')}
            </>
          ) : (
            <>
              {input('apiKey', 'API Key', true)}
              {input('model', '模型名称')}
              {kind === 'llm' && (
                <>
                  <button className="btn" type="button" onClick={fetchModels}>
                    获取模型
                  </button>
                  {models.length > 0 &&
                    select(
                      'model',
                      '可用模型',
                      models.map((m) => [m, m]),
                    )}
                  {select('api', '接口类型', [
                    ['chat', 'Chat Completions'],
                    ['responses', 'Responses'],
                  ])}
                </>
              )}
              {kind === 'decision' && (
                <div className="pref-grid">
                  {select('auth', '鉴权方式', [
                    ['bearer', 'Bearer'],
                    ['raw', '原始密钥'],
                  ])}
                  {input('timeoutMs', '超时（毫秒）')}
                </div>
              )}
              {kind === 'tts' && input('voice', '发音人 ID')}
            </>
          )}
          {kind === 'tts' && (
            <div className="pref-grid">
              {select('codec', '音频格式', [
                ['mp3', 'MP3'],
                ['wav', 'WAV'],
              ])}
              {select(
                'sampleRate',
                '采样率',
                (tencent ? [8000, 16000, 24000] : [8000, 16000, 22050, 24000]).map((n) => [
                  String(n),
                  `${n} Hz`,
                ]),
              )}
            </div>
          )}
        </fieldset>
        {error && (
          <div role="alert" className="form-error">
            {error}
          </div>
        )}
        <footer>
          <button className="btn" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? '处理中…' : profile ? '保存修改' : '保存并启用'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
