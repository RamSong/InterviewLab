import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Dropdown, type DropdownOption } from '../components/Dropdown'
import {
  AudioLines,
  Bot,
  Check,
  CircleAlert,
  Workflow,
  Mic,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Square,
  Volume2,
} from 'lucide-react'
import { ProviderModal } from '../components/ProviderModal'
import {
  type ProviderKind,
  type ProviderProfileView,
  MASK,
  RuntimeSettingsSchema,
  type PublicSettingsView,
} from '@interviewlab/shared'
import { api } from '../lib/api'
import { audioDevice, effectiveAsrMode, effectiveTtsMode, playSpeech, record, stopSpeech } from '../lib/audio'
import type { BrowserVoiceOption } from '../lib/browser-speech'
import { AvatarVisual, SELF_AVATAR_PRESETS, INTERVIEWER_AVATAR_PRESETS } from '../components/Avatars'
import { compressAvatarImage, resetAvatar, setAvatar, setProMode, useAvatar, useProMode, type AvatarRole } from '../lib/preferences'
import './settings.css'

type Props = { settings: PublicSettingsView; onChange: (settings: PublicSettingsView) => void }
type Tab = ProviderKind
type Notice = { text: string; error?: boolean }
const tabs = [
  ['llm', '大语言模型', Bot],
  ['decision', '决策模型', Workflow],
  ['asr', '语音识别', Mic],
  ['tts', '语音合成', Volume2],
] as const
const voices = [
  [101001, '智瑜'],
  [101002, '智聆'],
  [101004, '智云'],
  [101016, '智甜'],
  [101027, '智言'],
  [501004, '月华'],
  [501006, '千嶂'],
  [502001, '智小柔'],
  [402000, '云晓芙'],
] as const

function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="pref-field">
      <span>{label}</span>
      {children}
    </label>
  )
}

function Switch({
  label,
  checked,
  change,
  hint,
}: {
  label: string
  checked: boolean
  change: (value: boolean) => void
  hint?: string
}) {
  return (
    <label className="pref-switch">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input role="switch" type="checkbox" checked={checked} onChange={(e) => change(e.target.checked)} />
    </label>
  )
}

function PreferenceDropdown({
  label,
  ...props
}: {
  label: string
  value: string
  options: DropdownOption[]
  placeholder?: string
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="pref-field">
      <span id={id}>{label}</span>
      <Dropdown ariaLabelledBy={id} {...props} />
    </div>
  )
}

function Choice<T extends string | number>({
  label,
  value,
  change,
  options,
}: {
  label: string
  value: T
  change: (value: T) => void
  options: readonly (readonly [T, string])[]
}) {
  return (
    <PreferenceDropdown
      label={label}
      value={String(value)}
      options={options.map(([id, name]) => ({ id: String(id), name }))}
      onChange={(id) => {
        const match = options.find(([key]) => String(key) === id)
        if (match) change(match[0])
      }}
    />
  )
}

function DevicePicker({ kind }: { kind: 'audioinput' | 'audiooutput' }) {
  const input = kind === 'audioinput'
  const name = input ? '麦克风' : '扬声器'
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [selected, setSelected] = useState(() => audioDevice(kind))
  const [error, setError] = useState('')
  const supported =
    !!navigator.mediaDevices?.enumerateDevices && (input || 'setSinkId' in HTMLMediaElement.prototype)
  async function refresh() {
    const list = await navigator.mediaDevices.enumerateDevices()
    setDevices(
      list.filter((device) => device.kind === kind && device.deviceId && device.deviceId !== 'default'),
    )
  }
  useEffect(() => {
    if (!supported) return
    function load() {
      void refresh().catch(() => setError('无法列出设备，请检查权限。'))
    }
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [kind, supported])
  async function authorize() {
    setError('')
    try {
      // Permission exposes device names. Do not capture audio while rendering settings.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      await refresh()
    } catch {
      setError('请允许麦克风访问，以读取音频设备列表。')
    }
  }
  if (!supported) return <p>当前浏览器使用系统默认{name}。</p>
  return (
    <>
      <div className="pref-line">
        <PreferenceDropdown
          label={name}
          value={selected}
          onChange={(id) => setSelected(audioDevice(kind, id))}
          options={[
            { id: '', name: '系统默认' },
            ...(selected && !devices.some((device) => device.deviceId === selected)
              ? [{ id: selected, name: '已选设备不可见' }]
              : []),
            ...devices.map((device, i) => ({
              id: device.deviceId,
              name: device.label || `${name} ${i + 1}`,
            })),
          ]}
        />
        <button className="btn" onClick={authorize} title="授权麦克风并刷新设备列表">
          <RefreshCw />
          检测设备
        </button>
      </div>
      <small className={error ? 'pref-error' : undefined}>
        {error || '设备选择仅保存在此浏览器中，立即生效。'}
      </small>
    </>
  )
}

const labels: Record<string, string> = {
  aliyun: '阿里云百炼',
  ant: '蚂蚁数科',
  huawei: '华为 ModelArts',
  tencent: '腾讯云',
  local: '本地部署',
  browser: '浏览器',
  openai: 'OpenAI 兼容',
  custom: '自定义',
}
function ModelFields({
  settings,
  update,
}: {
  settings: PublicSettingsView
  update: (values: Partial<PublicSettingsView['llm']>) => void
}) {
  const { llm } = settings
  return (
    <>
      <section className="card pref-group">
        <Field label="附加系统提示词">
          <textarea
            rows={3}
            maxLength={3000}
            placeholder="例如，追问时请优先考察项目中的技术取舍。"
            value={llm.systemPromptExtra}
            onChange={(e) => update({ systemPromptExtra: e.target.value })}
          />
        </Field>
      </section>
      <details className="card pref-details">
        <summary>高级参数</summary>
        <div className="pref-grid">
          <Field label="超时（秒）">
            <input
              type="number"
              min={1}
              max={600}
              value={llm.timeoutSec}
              onChange={(e) => update({ timeoutSec: +e.target.value })}
            />
          </Field>
          <Choice
            label="推理强度"
            value={llm.reasoningEffort}
            change={(reasoningEffort) => update({ reasoningEffort })}
            options={[
              ['', '模型默认'],
              ['none', '关闭'],
              ['low', '低'],
              ['medium', '中'],
              ['high', '高'],
            ]}
          />
          <Field label="输出 Token 上限（0 为默认）">
            <input
              type="number"
              min={0}
              max={131072}
              value={llm.maxOutputTokens}
              onChange={(e) => update({ maxOutputTokens: +e.target.value })}
            />
          </Field>
          {(!llm.useCustom || llm.api === 'chat') && (
            <Choice
              label="Chat 输出上限字段"
              value={llm.maxTokensField}
              change={(maxTokensField) => update({ maxTokensField })}
              options={[
                ['max_tokens', 'max_tokens'],
                ['max_completion_tokens', 'max_completion_tokens'],
              ]}
            />
          )}
        </div>
      </details>
    </>
  )
}

function AsrFields({
  settings,
  update,
}: {
  settings: PublicSettingsView
  update: (values: Partial<PublicSettingsView['asr']>) => void
}) {
  const { asr } = settings
  const realtime = effectiveAsrMode(settings) === 'realtime_ws'
  const browser = settings.activeAsrProvider === 'browser'
  return (
    <>
      <section className="card pref-group">
        <Switch label="启用语音识别" checked={asr.enabled} change={(enabled) => update({ enabled })} />
        {(browser ||
          (settings.activeAsrProvider === 'tencent' && settings.activeProviders.asr === 'default')) && (
          <div className="pref-grid">
            <Choice
              label={browser ? '语言' : '识别引擎'}
              value={asr.engineType}
              change={(engineType) => update({ engineType })}
              options={[
                ['16k_zh', browser ? '普通话' : '中文 · 16k_zh'],
                ['16k_en', browser ? '英语' : '英语 · 16k_en'],
                ...(realtime ? [['16k_zh_large', '中文大模型 · 16k_zh_large'] as const] : []),
              ]}
            />
          </div>
        )}
        {realtime && (
          <Field label={`静音断句时长 · ${asr.vadSilenceMs} 毫秒`}>
            <input
              type="range"
              min={250}
              max={2500}
              step={1}
              value={asr.vadSilenceMs}
              onChange={(e) => update({ vadSilenceMs: +e.target.value })}
            />
          </Field>
        )}
        {browser ? (
          <p>使用浏览器默认麦克风。音频可能由浏览器提供商在线处理。</p>
        ) : (
          <DevicePicker kind="audioinput" />
        )}
      </section>
      {settings.activeAsrProvider === 'tencent' && (
        <details className="card pref-details">
          <summary>热词与识别优化</summary>
          <div className="pref-grid">
            {(
              [
                ['hotwordId', '热词表 ID'],
                ['customizationId', '自学习模型 ID'],
                ['replaceTextId', '替换词表 ID'],
              ] as const
            ).map(([key, name]) => (
              <Field key={key} label={name}>
                <input maxLength={256} value={asr[key]} onChange={(e) => update({ [key]: e.target.value })} />
              </Field>
            ))}
          </div>
          <Field label="临时热词">
            <textarea
              rows={2}
              maxLength={2048}
              value={asr.hotwordList}
              placeholder="例如 Redis|10,MySQL|8"
              onChange={(e) => update({ hotwordList: e.target.value })}
            />
          </Field>
        </details>
      )}
    </>
  )
}

function TtsFields({
  settings,
  update,
}: {
  settings: PublicSettingsView
  update: (values: Partial<PublicSettingsView['tts']>) => void
}) {
  const { tts } = settings
  const [custom, setCustom] = useState(!voices.some(([id]) => id === tts.voiceType))
  const browser = settings.activeTtsProvider === 'browser'
  const [sysVoices, setSysVoices] = useState<BrowserVoiceOption[]>([])
  const [voiceError, setVoiceError] = useState('')
  useEffect(() => {
    if (!browser) return
    let active = true
    setVoiceError('')
    import('../lib/browser-speech')
      .then((m) => m.listBrowserVoices())
      .then((options) => {
        if (active) setSysVoices(options)
      })
      .catch(() => {
        if (active) setVoiceError('无法获取系统音色列表，试听时将尝试使用系统默认语音。')
      })
    return () => {
      active = false
    }
  }, [browser])
  return (
    <>
      <section className="card pref-group">
        <Switch label="启用语音合成" checked={tts.enabled} change={(enabled) => update({ enabled })} />
        <Switch label="自动朗读面试问题" checked={tts.autoPlay} change={(autoPlay) => update({ autoPlay })} />
        <Switch
          label="开始录音时打断朗读"
          checked={tts.autoInterrupt}
          change={(autoInterrupt) => update({ autoInterrupt })}
        />
        {browser ? (
          <small>使用系统默认扬声器。部分在线音色需要联网，音色列表随设备变化。</small>
        ) : (
          <>
            <DevicePicker kind="audiooutput" />
          </>
        )}
      </section>
      <section className="card pref-group">
        {browser ? (
          <>
            <h2>系统内置音色</h2>
            <PreferenceDropdown
              label="系统发音人"
              value={tts.browserVoice}
              onChange={(browserVoice) => update({ browserVoice })}
              options={[
                { id: '', name: '系统自动匹配中文语音' },
                ...(tts.browserVoice && !sysVoices.some((v) => v.id === tts.browserVoice)
                  ? [{ id: tts.browserVoice, name: '原音色不可用，将自动匹配' }]
                  : []),
                ...sysVoices.map((v) => ({ id: v.id, name: v.name, meta: v.local ? '本地' : '在线' })),
              ]}
            />
            {voiceError && <small className="pref-error">{voiceError}</small>}
          </>
        ) : settings.activeTtsProvider === 'tencent' && settings.activeProviders.tts === 'default' ? (
          <>
            <h2>腾讯云音色</h2>
            <PreferenceDropdown
              label="发音人"
              value={custom ? '' : String(tts.voiceType)}
              onChange={(id) => {
                setCustom(!id)
                if (id) update({ voiceType: Number(id) })
              }}
              options={[
                ...voices.map(([id, name]) => ({ id: String(id), name, meta: String(id) })),
                { id: '', name: '自定义音色 ID' },
              ]}
            />
            {custom && (
              <Field label="音色 ID">
                <input
                  type="number"
                  min={1}
                  max={2147483647}
                  step={1}
                  value={tts.voiceType}
                  onChange={(e) => update({ voiceType: +e.target.value })}
                />
              </Field>
            )}
          </>
        ) : (
          <h2>朗读参数</h2>
        )}
        <div className="pref-grid">
          <Field label={`语速 · ${tts.speed}`}>
            <input
              type="range"
              min={-2}
              max={6}
              step={0.1}
              value={tts.speed}
              onChange={(e) => update({ speed: +e.target.value })}
            />
          </Field>
          <Field label={`音量 · ${tts.volume}`}>
            <input
              type="range"
              min={-10}
              max={10}
              step={0.1}
              value={tts.volume}
              onChange={(e) => update({ volume: +e.target.value })}
            />
          </Field>
          {settings.activeTtsProvider === 'tencent' && settings.activeProviders.tts === 'default' && (
            <>
              <Choice
                label="采样率"
                value={tts.sampleRate}
                change={(sampleRate) => update({ sampleRate })}
                options={[
                  [8000, '8 kHz'],
                  [16000, '16 kHz'],
                  [24000, '24 kHz'],
                ]}
              />
              <Choice
                label="音频格式"
                value={tts.codec}
                change={(codec) => update({ codec })}
                options={[
                  ['wav', 'WAV'],
                  ['mp3', 'MP3'],
                ]}
              />
            </>
          )}
        </div>
        {settings.activeTtsProvider === 'tencent' && settings.activeProviders.tts === 'default' && (
          <small>
            {tts.voiceType < 200000 && tts.sampleRate === 24000
              ? '当前音色不支持 24 kHz，服务端将使用 16 kHz。'
              : '音色可用性和采样率取决于腾讯云账号已开通的服务。'}
          </small>
        )}
      </section>
    </>
  )
}

function AvatarPicker({ role }: { role: AvatarRole }) {
  const value = useAvatar(role)
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [processing, setProcessing] = useState(false)
  const self = role === 'self'
  const title = self ? '我的头像（候选人）' : '面试官头像（对面）'
  async function select(choice?: string | File) {
    setError('')
    setProcessing(true)
    try {
      if (!choice) resetAvatar(role)
      else setAvatar(role, typeof choice === 'string' ? choice : await compressAvatarImage(choice))
    } catch (err) { setError(errorText(err)) }
    finally { setProcessing(false) }
  }
  return <fieldset className="pref-form avatar-picker" disabled={processing} aria-label={title}>
    <strong>{title}</strong>
    <div className="avatar-options">
      <AvatarVisual className="avatar-preview" role={role} value={value} />
      <input hidden ref={input} type="file" accept="image/*" aria-label={title} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void select(file)
      }} />
      <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>{processing ? '处理中…' : '上传图片'}</button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void select()}>恢复默认</button>
    </div>
    <div className="avatar-options">
      {(self ? SELF_AVATAR_PRESETS : INTERVIEWER_AVATAR_PRESETS).map(({ id, label }) => (
        <button key={id} type="button" className="avatar-choice" aria-pressed={id === value} aria-label={label} title={label} onClick={() => void select(id)}>
          <AvatarVisual role={role} value={id} />
        </button>
      ))}
    </div>
    {error && <small className="pref-error" role="alert">{error}</small>}
  </fieldset>
}

export function Settings({ settings, onChange }: Props) {
  const proMode = useProMode()
  const [tab, setTab] = useState<Tab>('llm')
  const [draft, setDraft] = useState(settings)
  const [editing, setEditing] = useState<ProviderProfileView | 'new' | null>(null)
  const [message, setMessage] = useState('请用一句话介绍你自己。')
  const [sample, setSample] = useState('你好，欢迎参加今天的模拟面试。请先简单介绍一下自己。')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [result, setResult] = useState<Notice>()
  const [revision, setRevision] = useState(0)
  const recorder = useRef<Awaited<ReturnType<typeof record>> | null>(null)
  const run = useRef(0)
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)
  const localModel = draft.activeProviders.llm === 'default' && !draft.llm.useCustom && !settings.hasEnvLlm
  const localAsr = tab === 'asr' && effectiveAsrMode(draft) === 'browser'
  const localTts = tab === 'tts' && effectiveTtsMode(draft) === 'browser'
  const realtime = tab === 'asr' && effectiveAsrMode(draft) === 'realtime_ws'
  const needsSave = realtime && dirty
  const isAudio = ['正在连接麦克风', '录音中', '识别中', '正在朗读'].includes(busy)
  const disabled = (tab === 'asr' && !draft.asr.enabled) || (tab === 'tts' && !draft.tts.enabled)
  useEffect(
    () => () => {
      run.current++
      recorder.current?.cancel()
      stopSpeech()
    },
    [],
  )

  function update<K extends Tab | 'tencent' | 'decision'>(group: K, patch: Partial<PublicSettingsView[K]>) {
    setDraft((previous) => ({ ...previous, [group]: { ...previous[group], ...patch } }))
    setResult(undefined)
    setNotice(undefined)
  }

  function validate() {
    if (draft.llm.apiKey === MASK && draft.llm.baseUrl.trim() !== settings.llm.baseUrl) {
      throw new Error('已更改模型地址，请在大语言模型页重新填写 API Key。')
    }
    const parsed = RuntimeSettingsSchema.safeParse(draft)
    if (!parsed.success) {
      const [group, key] = parsed.error.issues[0].path
      const fields: Record<string, string> = {
        voiceType: '音色 ID 需为 1 到 2147483647 的整数。',
        timeoutSec: '超时需为 1 到 600 秒的整数。',
        maxOutputTokens: '输出 Token 上限需为 0 到 131072 的整数。',
        region: '请填写腾讯云地域，例如 ap-beijing。',
      }
      throw new Error(fields[String(key)] || `请检查 ${String(group)} 中的 ${String(key)}。`)
    }
  }

  async function request(action: string, perform: () => Promise<string>, test = false) {
    setBusy(action)
    setNotice(undefined)
    setResult(undefined)
    const show = test ? setResult : setNotice
    const id = ++run.current
    try {
      if (action !== '恢复中') validate()
      const text = await perform()
      if (run.current === id) show({ text })
    } catch (error) {
      if (run.current === id) show({ text: errorText(error), error: true })
    } finally {
      if (run.current === id) setBusy('')
    }
  }

  function save(reset = false) {
    if (reset && !window.confirm('将恢复默认渠道和偏好，保留已添加的供应商。确定继续吗？')) return
    void request(reset ? '恢复中' : '保存中', async () => {
      const value = reset
        ? await api<PublicSettingsView>('/settings/reset', {})
        : await api<PublicSettingsView>('/settings', RuntimeSettingsSchema.parse(draft), 'PUT')
      onChange(value)
      setDraft(value)
      setRevision((r) => r + 1)
      return reset ? '已恢复默认设置' : '设置已保存'
    })
  }

  function applied(value: PublicSettingsView) {
    onChange(value)
    setDraft((prev) => ({ ...value, llm: prev.llm, asr: prev.asr, tts: prev.tts }))
    setEditing(null)
    setResult(undefined)
    setNotice(undefined)
  }
  const active = settings.activeProviders[tab]
  const summary = settings.envDefaults[tab]
  const profiles = settings.profiles.filter((p) => p.kind === tab)
  function channel(id: string, name: string, detail: string, profile?: ProviderProfileView) {
    return (
      <div key={id} className="provider-row" data-active={active === id}>
        <div>
          <strong>{name}</strong>
          <small>{detail}</small>
        </div>
        <div className="provider-actions">
          {active === id ? (
            <span>
              <Check />
              当前已启用
            </span>
          ) : (
            <button
              className="btn btn-sm"
              onClick={() =>
                request('切换中', async () => {
                  applied(await api<PublicSettingsView>('/settings/providers/activate', { kind: tab, id }))
                  return '渠道已切换'
                })
              }
            >
              启用
            </button>
          )}
          {profile && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(profile)}>
                编辑
              </button>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  if (!window.confirm(`删除「${name}」？${active === id ? '将切回系统默认。' : ''}`)) return
                  void request('删除中', async () => {
                    applied(await api<PublicSettingsView>('/settings/providers/' + id, undefined, 'DELETE'))
                    return '渠道已删除'
                  })
                }}
              >
                删除
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  async function testMic() {
    const id = ++run.current
    setNotice(undefined)
    setResult(undefined)
    setBusy('正在连接麦克风')
    try {
      validate()
      const handle = await record(
        draft,
        (text) => {
          if (run.current === id) setResult({ text })
        },
        (text) => {
          if (run.current === id) setResult({ text, error: true })
        },
        () => {
          if (run.current !== id) return
          run.current++
          recorder.current = null
          setBusy('')
          setResult((value) => (value?.text ? value : { text: '未识别到语音，请重新录音。', error: true }))
        },
      )
      if (run.current !== id) return handle.cancel()
      recorder.current = handle
      setBusy('录音中')
    } catch (error) {
      if (run.current !== id) return
      setBusy('')
      setResult({ text: errorText(error), error: true })
    }
  }

  function stopTest() {
    if (busy === '录音中') {
      setBusy('识别中')
      recorder.current?.stop()
      return
    }
    run.current++
    recorder.current?.cancel()
    recorder.current = null
    stopSpeech()
    setBusy('')
    setResult(undefined)
  }

  function test() {
    if (tab === 'decision')
      return void request(
        '正在探测',
        async () => {
          const data = await api<{ ok: boolean; message: string; latencyMs: number }>(
            '/settings/test-decision',
            {},
          )
          if (!data.ok) throw new Error(data.message)
          return `${data.message} · ${data.latencyMs} ms`
        },
        true,
      )
    if (tab === 'asr') return void testMic()
    if (tab === 'tts')
      return void request(
        '正在朗读',
        async () => {
          await playSpeech(sample, draft)
          return '播放完成'
        },
        true,
      )
    void request(
      localModel ? '正在检查配置' : '正在等待模型回复',
      async () => {
        const response = await api<{ reply: string; elapsedMs: number; local?: boolean }>(
          '/settings/test-llm',
          {
            settings: RuntimeSettingsSchema.parse(draft),
            message: localModel ? undefined : message,
          },
        )
        if (response.local) return response.reply
        return `连接成功 · ${response.elapsedMs} ms\n${response.reply}`
      },
      true,
    )
  }

  return (
    <div className="page-container settings-page">
      <h1 className="page-h1">系统设置</h1>
      <p className="page-subtitle">选择练习模式、头像和语音偏好。</p>
      <fieldset className="pref-form" disabled={!!busy} style={{ marginBottom: 18 }}>
        <section className="card pref-group">
          <Switch label="专业模式" checked={proMode} change={setProMode}
            hint="开启后可配置模型、语音渠道和追问策略。关闭后，回到首页即可选择预设开始练习。" />
        {proMode && <Switch
          label="调试模式"
          hint="立即保存开关，在各页面显示请求、模型与语音耗时。"
          checked={settings.debug.enabled}
          change={(enabled) => {
            setBusy('保存中')
            api<PublicSettingsView>(
              '/settings',
              { ...RuntimeSettingsSchema.parse(settings), debug: { enabled } },
              'PUT',
            )
              .then((value) => {
                onChange(value)
                setDraft((prev) => ({ ...prev, debug: value.debug }))
              })
              .catch((e) => setNotice({ text: errorText(e), error: true }))
              .finally(() => setBusy(''))
          }}
        />}
        </section>
        <section className="card pref-group">
          <h2>头像设置</h2>
          <div className="pref-grid"><AvatarPicker role="self" /><AvatarPicker role="interviewer" /></div>
          <small>专业模式和头像仅保存在此浏览器，修改后立即生效。图片不超过 10 MB，会自动居中裁剪。</small>
        </section>
      </fieldset>
      {proMode ? <>
      <div className="pref-tabs" role="group" aria-label="设置类别">
        {tabs.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-pressed={tab === key}
            disabled={!!busy}
            onClick={() => {
              setTab(key)
              setNotice(undefined)
              setResult(undefined)
            }}
          >
            <Icon />
            <span>{label}</span>
            <small>{key.toUpperCase()}</small>
          </button>
        ))}
      </div>
      {editing && (
        <ProviderModal
          kind={tab}
          profile={editing === 'new' ? undefined : editing}
          saved={applied}
          close={() => setEditing(null)}
        />
      )}
      <div className="pref-layout">
        <fieldset disabled={!!busy} className="pref-form" key={revision}>
          <section className="card pref-group provider-list">
            <header>
              <h2>服务渠道</h2>
              <button className="btn btn-sm" onClick={() => setEditing('new')}>
                + 新增供应商
              </button>
            </header>
            {channel(
              'default',
              '系统默认（来自 .env）',
              [
                labels[summary.provider],
                summary.model,
                summary.transport && (summary.transport === 'sentence' ? '一句话识别' : '实时识别'),
                summary.configured
                  ? '已配置'
                  : tab === 'decision'
                    ? '未配置，按阶段随机抽题'
                    : tab === 'llm'
                      ? '未配置，本地估分'
                      : '未配置',
              ]
                .filter(Boolean)
                .join(' · '),
            )}
            {(tab === 'asr' || tab === 'tts') &&
              channel(
                'browser',
                '浏览器 / 系统内置',
                tab === 'asr' ? '使用浏览器默认麦克风' : '使用系统发音人',
              )}
            {profiles.map((p) =>
              channel(
                p.id,
                p.name,
                [
                  labels[p.kind === 'llm' ? p.vendor : p.provider],
                  p.model || (p.kind === 'asr' ? p.engineType : p.kind === 'tts' ? p.voiceType : ''),
                  p.kind === 'asr' ? (p.transport === 'realtime' ? '实时识别' : '一句话识别') : '',
                  p.baseUrl || ('wsUrl' in p ? p.wsUrl : ''),
                ]
                  .filter(Boolean)
                  .join(' · '),
                p,
              ),
            )}
          </section>
          {tab === 'llm' && <ModelFields settings={draft} update={(value) => update('llm', value)} />}
          {tab === 'asr' && <AsrFields settings={draft} update={(value) => update('asr', value)} />}
          {tab === 'tts' && <TtsFields settings={draft} update={(value) => update('tts', value)} />}
        </fieldset>
        <section className="card pref-group pref-probe">
          <h2>
            <AudioLines />
            {tab === 'decision'
              ? '决策模型探测'
              : tab === 'llm'
                ? localModel
                  ? '本地模式'
                  : '连接测试'
                : tab === 'asr'
                  ? '识别测试'
                  : '音色试听'}
          </h2>
          {tab === 'llm' && !localModel && (
            <Field label="测试消息">
              <textarea
                rows={4}
                maxLength={500}
                value={message}
                disabled={!!busy}
                onChange={(e) => {
                  setMessage(e.target.value)
                  setResult(undefined)
                }}
              />
            </Field>
          )}
          {tab === 'tts' && (
            <Field label="试听文本">
              <textarea
                rows={4}
                maxLength={1800}
                value={sample}
                disabled={!!busy}
                onChange={(e) => {
                  setSample(e.target.value)
                  setResult(undefined)
                }}
              />
            </Field>
          )}
          <p>
            {disabled
              ? `请先启用语音${tab === 'asr' ? '识别' : '合成'}。`
              : localAsr
                ? '使用浏览器默认麦克风，识别服务可能需要联网。'
                : localTts
                  ? '使用浏览器和系统语音试听，不请求腾讯云。'
                  : tab === 'llm' && localModel
                    ? '未配置大语言模型。可使用岗位题库、本地知识检索与规则估分。'
                    : needsSave
                      ? '实时识别使用已保存的设置。请先保存当前更改。'
                      : realtime
                        ? '开始录音后即可查看实时转写，单次最长 5 分钟。'
                        : tab === 'asr'
                          ? effectiveAsrMode(draft) === 'sentence'
                            ? '停止录音后上传识别，单次最长 60 秒。'
                            : '请允许浏览器使用麦克风。'
                          : '使用当前填写的参数发起真实请求，可能产生服务费用。'}
          </p>
          {isAudio ? (
            <button className="btn btn-danger-outline" onClick={stopTest}>
              <Square />
              {busy === '录音中' ? '停止并识别' : busy === '正在朗读' ? '停止播放' : '取消'}
            </button>
          ) : (
            <button
              className="btn"
              onClick={test}
              disabled={
                !!busy ||
                needsSave ||
                disabled ||
                (tab === 'llm' && !localModel && !message.trim()) ||
                (tab === 'tts' && !sample.trim())
              }
            >
              {tab === 'decision' ? (
                '测试决策模型'
              ) : tab === 'llm' ? (
                <>
                  <Send />
                  {localModel ? '查看本地模式' : '测试连接'}
                </>
              ) : tab === 'asr' ? (
                <>
                  <Mic />
                  开始录音
                </>
              ) : (
                <>
                  <Play />
                  开始试听
                </>
              )}
            </button>
          )}
          {result && (
            <div role="status" className={`pref-result ${result.error ? 'pref-error' : ''}`}>
              {result.text}
            </div>
          )}
        </section>
      </div>
      </> : <section className="card pref-group">
        <h2>基础语音偏好</h2>
        <fieldset className="pref-form" disabled={!!busy}>
          <Switch label="启用语音输入" checked={draft.asr.enabled} change={enabled => update('asr', { enabled })} />
          <Switch label="启用语音播报" checked={draft.tts.enabled} change={enabled => update('tts', { enabled })} />
          <Switch label="自动朗读面试问题" checked={draft.tts.autoPlay} change={autoPlay => update('tts', { autoPlay })} />
        </fieldset>
        <small>保存后生效。关闭语音输入也可以打字回答。</small>
      </section>}
      <div className="pref-actions">
        <div aria-live="polite" className={notice?.error ? 'pref-error' : undefined}>
          {busy ||
            (notice ? (
              <>
                {notice.error ? <CircleAlert /> : <Check />}
                {notice.text}
              </>
            ) : dirty ? (
              '尚未保存'
            ) : (
              ''
            ))}
        </div>
        {proMode && <button className="btn btn-ghost" disabled={!!busy} onClick={() => save(true)}>
          <RotateCcw />
          恢复默认
        </button>}
        <button className="btn btn-primary" disabled={!!busy || !dirty} onClick={() => save()}>
          <Save />
          保存设置
        </button>
      </div>
    </div>
  )
}
