import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Dropdown, type DropdownOption } from '../components/Dropdown'
import {
  AudioLines,
  Bot,
  Check,
  CircleAlert,
  KeyRound,
  Mic,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Square,
  Volume2,
  X,
} from 'lucide-react'
import { MASK, RuntimeSettingsSchema, type PublicSettingsView } from '@interviewlab/shared'
import { api } from '../lib/api'
import { audioDevice, effectiveAsrMode, effectiveTtsMode, hasTencentSpeechCreds, playSpeech, record, stopSpeech } from '../lib/audio'
import type { BrowserVoiceOption } from '../lib/browser-speech'
import './settings.css'

type Props = { settings: PublicSettingsView; onChange: (settings: PublicSettingsView) => void }
type Tab = 'llm' | 'asr' | 'tts'
type Target = 'tencent' | 'asr' | 'tts'
type Notice = { text: string; error?: boolean }
const tabs = [
  ['llm', '大语言模型', Bot],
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

function PreferenceDropdown({ label, ...props }: {
  label: string
  value: string
  options: DropdownOption[]
  placeholder?: string
  onChange: (value: string) => void
}) {
  const id = useId()
  return <div className="pref-field">
    <span id={id}>{label}</span>
    <Dropdown ariaLabelledBy={id} {...props} />
  </div>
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
    <PreferenceDropdown label={label} value={String(value)}
      options={options.map(([id, name]) => ({ id: String(id), name }))}
      onChange={id => {
        const match = options.find(([key]) => String(key) === id)
        if (match) change(match[0])
      }} />
  )
}

function Secret({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <div className="pref-line">
      <Field label={label}>
        <input
          type="password"
          autoComplete="new-password"
          maxLength={2048}
          value={value === MASK ? '' : value}
          placeholder={value === MASK ? `${MASK}  已保存` : `输入 ${label}`}
          onChange={(e) => change(e.target.value)}
        />
      </Field>
      {value === MASK && (
        <button
          className="btn"
          aria-label={`清除已保存的 ${label}`}
          title="清除后保存生效"
          onClick={() => change('')}
        >
          <X />
        </button>
      )}
    </div>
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
    setDevices(list.filter((device) => device.kind === kind && device.deviceId && device.deviceId !== 'default'))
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
        <PreferenceDropdown label={name} value={selected} onChange={id => setSelected(audioDevice(kind, id))}
          options={[
            { id: '', name: '系统默认' },
            ...(selected && !devices.some(device => device.deviceId === selected)
              ? [{ id: selected, name: '已选设备不可见' }] : []),
            ...devices.map((device, i) => ({ id: device.deviceId, name: device.label || `${name} ${i + 1}` })),
          ]} />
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

function Credentials({
  target,
  settings,
  update,
  query,
}: {
  target: 'asr' | 'tts'
  settings: PublicSettingsView
  update: (
    group: Target,
    values: Partial<PublicSettingsView['tencent']> & { useIndependentCreds?: boolean },
  ) => void
  query: (group: Target) => void
}) {
  const { tencent } = settings
  const independent = settings[target].useIndependentCreds
  const group = independent ? target : 'tencent'
  const credentials = settings[group]
  return (
    <section className="card pref-group">
      <h2>
        <KeyRound />
        腾讯云凭据
      </h2>
      <Switch
        label={`为语音${target === 'asr' ? '识别' : '合成'}使用独立凭据`}
        checked={independent}
        change={(value) => update(target, { useIndependentCreds: value })}
      />
      {!independent && (
        <Switch
          label="自定义共享凭据"
          checked={tencent.useCustom}
          change={(value) => update('tencent', { useCustom: value })}
          hint={
            tencent.useCustom
              ? '识别与合成默认共用这组凭据。'
              : settings.hasEnvTencent
                ? '正在使用服务端默认凭据。'
                : '服务端未配置腾讯云凭据。'
          }
        />
      )}
      {!independent && !tencent.useCustom && settings.hasEnvTencent && (
        <button className="btn" onClick={() => query('tencent')}>查询默认凭据的 AppID</button>
      )}
      {(independent || tencent.useCustom) && (
        <>
          <div className="pref-grid">
            <Secret
              label="SecretId"
              value={credentials.secretId}
              change={(value) => update(group, { secretId: value })}
            />
            <Secret
              label="SecretKey"
              value={credentials.secretKey}
              change={(value) => update(group, { secretKey: value })}
            />
          </div>
          <div className="pref-line">
            <Field label="AppID">
              <input
                inputMode="numeric"
                maxLength={20}
                placeholder="可选，支持自动查询"
                value={credentials.appId}
                onChange={(e) => update(group, { appId: e.target.value.replace(/\D/g, '') })}
              />
            </Field>
            <button className="btn" onClick={() => query(group)}>
              查询 AppID
            </button>
          </div>
          {group === 'tencent' && (
            <Field label="地域">
              <input
                value={tencent.region}
                maxLength={40}
                placeholder="ap-beijing"
                onChange={(e) => update('tencent', { region: e.target.value })}
              />
            </Field>
          )}
          <small>密钥由服务端加密保存。切回默认凭据会保留已填写的内容，恢复默认可清除所有个人配置。</small>
        </>
      )}
    </section>
  )
}

function ModelFields({
  settings,
  update,
  models,
  fetchModels,
}: {
  settings: PublicSettingsView
  update: (values: Partial<PublicSettingsView['llm']>) => void
  models: string[]
  fetchModels: () => void
}) {
  const { llm } = settings
  return (
    <>
      <section className="card pref-group">
        <h2>模型连接</h2>
        <Switch
          label="使用自定义模型"
          checked={llm.useCustom}
          change={(useCustom) => update({ useCustom })}
          hint={
            llm.useCustom
              ? '支持兼容 OpenAI 的服务。'
              : settings.hasEnvLlm
                ? `服务端默认模型 · ${settings.envModel}`
                : '未配置服务端模型，使用岗位题库与本地 RAG 匹配估分。未配置决策模型时按阶段随机抽题。'
          }
        />
        {llm.useCustom && (
          <>
            <Field label="服务地址（Base URL）">
              <input
                type="url"
                maxLength={1024}
                placeholder="https://api.openai.com/v1"
                value={llm.baseUrl}
                onChange={(e) => update({ baseUrl: e.target.value })}
              />
            </Field>
            <small>
              使用公网 HTTPS 地址或与服务端默认地址完全一致的地址。更改已保存的地址后，请重新输入 API Key。
            </small>
            <Secret label="API Key" value={llm.apiKey} change={(apiKey) => update({ apiKey })} />
            <div className="pref-line">
              <Field label="模型名称">
                <input
                  value={llm.model}
                  placeholder="填写模型 ID"
                  maxLength={256}
                  onChange={(e) => update({ model: e.target.value })}
                />
              </Field>
              <button className="btn" onClick={fetchModels}>
                <RefreshCw />
                获取模型
              </button>
            </div>
            {!!models.length && (
              <PreferenceDropdown label="可用模型" placeholder="请选择模型" value={llm.model}
                onChange={model => update({ model })} options={models.map(model => ({ id: model, name: model }))} />
            )}
            <Choice
              label="接口类型"
              value={llm.api}
              change={(api) => update({ api })}
              options={[
                ['chat', 'Chat Completions'],
                ['responses', 'Responses'],
              ]}
            />
          </>
        )}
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
  const realtime = asr.mode === 'realtime_ws'
  const browser = asr.mode === 'browser'
  return (
    <>
      <section className="card pref-group">
        <Switch label="启用语音识别" checked={asr.enabled} change={(enabled) => update({ enabled })} />
        <div className="pref-grid">
          <Choice
            label="识别模式"
            value={asr.mode}
            options={[
              ['realtime_ws', '腾讯云 · 实时识别'],
              ['sentence', '腾讯云 · 一句话识别'],
              ['browser', '浏览器内置识别'],
            ]}
            change={(mode) =>
              update({
                mode,
                engineType:
                  mode !== 'realtime_ws' && asr.engineType === '16k_zh_large' ? '16k_zh' : asr.engineType,
              })
            }
          />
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
        {!browser && !hasTencentSpeechCreds(settings, 'asr') && (
          <small>未配置腾讯云凭据，自动使用浏览器内置识别。音频可能由浏览器提供商在线处理。</small>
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
      {!browser && (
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
  const browser = tts.mode === 'browser'
  const [sysVoices, setSysVoices] = useState<BrowserVoiceOption[]>([])
  const [voiceError, setVoiceError] = useState('')
  useEffect(() => {
    if (!browser) return
    let active = true
    setVoiceError('')
    import('../lib/browser-speech').then(m => m.listBrowserVoices()).then(options => {
      if (active) setSysVoices(options)
    }).catch(() => {
      if (active) setVoiceError('无法获取系统音色列表，试听时将尝试使用系统默认语音。')
    })
    return () => { active = false }
  }, [browser])
  return (
    <>
      <section className="card pref-group">
        <Switch label="启用语音合成" checked={tts.enabled} change={(enabled) => update({ enabled })} />
        <Choice
          label="合成方式"
          value={tts.mode}
          change={mode => update({ mode })}
          options={[
            ['tencent', '腾讯云 · 自然语音'],
            ['browser', '浏览器 / 系统内置语音'],
          ]}
        />
        <Switch label="自动朗读面试问题" checked={tts.autoPlay} change={(autoPlay) => update({ autoPlay })} />
        <Switch
          label="开始录音时打断朗读"
          checked={tts.autoInterrupt}
          change={(autoInterrupt) => update({ autoInterrupt })}
        />
        {browser ? <small>使用系统默认扬声器。部分在线音色需要联网，音色列表随设备变化。</small> : <>
          <DevicePicker kind="audiooutput" />
          {!hasTencentSpeechCreds(settings, 'tts') && <small>未配置腾讯云凭据，自动使用浏览器 / 系统内置语音。</small>}
        </>}
      </section>
      <section className="card pref-group">
        {browser ? <>
          <h2>系统内置音色</h2>
          <PreferenceDropdown label="系统发音人" value={tts.browserVoice}
            onChange={browserVoice => update({ browserVoice })}
            options={[
              { id: '', name: '系统自动匹配中文语音' },
              ...(tts.browserVoice && !sysVoices.some(v => v.id === tts.browserVoice)
                ? [{id: tts.browserVoice, name: '原音色不可用，将自动匹配'}] : []),
              ...sysVoices.map(v => ({ id: v.id, name: v.name, meta: v.local ? '本地' : '在线' })),
            ]} />
          {voiceError && <small className="pref-error">{voiceError}</small>}
        </> : <>
        <h2>腾讯云音色</h2>
        <PreferenceDropdown label="发音人" value={custom ? '' : String(tts.voiceType)}
          onChange={id => {
            setCustom(!id)
            if (id) update({ voiceType: Number(id) })
          }}
          options={[
            ...voices.map(([id, name]) => ({ id: String(id), name, meta: String(id) })),
            { id: '', name: '自定义音色 ID' },
          ]} />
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
        </>}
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
          {!browser && <>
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
          </>}
        </div>
        {!browser && <small>
          {tts.voiceType < 200000 && tts.sampleRate === 24000
            ? '当前音色不支持 24 kHz，服务端将使用 16 kHz。'
            : '音色可用性和采样率取决于腾讯云账号已开通的服务。'}
        </small>}
      </section>
    </>
  )
}

export function Settings({ settings, onChange }: Props) {
  const [tab, setTab] = useState<Tab>('llm')
  const [draft, setDraft] = useState(settings)
  const [models, setModels] = useState<string[]>([])
  const [message, setMessage] = useState('请用一句话介绍你自己。')
  const [sample, setSample] = useState('你好，欢迎参加今天的模拟面试。请先简单介绍一下自己。')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [result, setResult] = useState<Notice>()
  const [revision, setRevision] = useState(0)
  const recorder = useRef<Awaited<ReturnType<typeof record>> | null>(null)
  const run = useRef(0)
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)
  const localModel = !draft.llm.useCustom && !settings.hasEnvLlm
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
    if (group === 'llm' && ('baseUrl' in patch || 'apiKey' in patch || 'useCustom' in patch)) setModels([])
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
    if (reset && !window.confirm('将清除所有个人模型、语音设置和已保存的密钥，恢复服务端默认配置。确定继续吗？'))
      return
    void request(reset ? '恢复中' : '保存中', async () => {
      const value = reset
        ? await api<PublicSettingsView>('/settings/reset', {})
        : await api<PublicSettingsView>('/settings', draft, 'PUT')
      onChange(value)
      setDraft(value)
      setModels([])
      setRevision((r) => r + 1)
      return reset ? '已恢复默认设置' : '设置已保存'
    })
  }

  function query(target: Target) {
    void request('正在查询 AppID', async () => {
      const { appId } = await api<{ appId: string }>('/settings/query-appid', { settings: draft, target })
      if (target === 'tencent' && !draft.tencent.useCustom) return `默认凭据验证成功 · AppID ${appId}`
      update(target, { appId })
      return '已填入 AppID，请保存设置。'
    })
  }

  function fetchModels() {
    void request('正在获取模型', async () => {
      const response = await api<{ models: string[] }>('/settings/llm-models', { settings: draft })
      setModels(response.models)
      return response.models.length ? `已获取 ${response.models.length} 个模型` : '服务端没有返回可用模型。'
    })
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
        const response = await api<{ reply: string; elapsedMs: number; local?: boolean }>('/settings/test-llm', {
          settings: draft,
          message: localModel ? undefined : message,
        })
        if (response.local) return response.reply
        return `连接成功 · ${response.elapsedMs} ms\n${response.reply}`
      },
      true,
    )
  }

  return (
    <div className="page-container settings-page">
      <h1 className="page-h1">系统设置</h1>
      <p className="page-subtitle">配置面试模型、语音输入与面试官朗读。</p>
      <fieldset className="pref-form" disabled={!!busy} style={{marginBottom:18}}>
        <Switch label="调试模式" hint="立即保存开关，在各页面显示请求、模型与语音耗时。" checked={settings.debug.enabled} change={enabled=>{
          setBusy('保存中')
          api<PublicSettingsView>('/settings',{...settings,debug:{enabled}},'PUT').then(value=>{
            onChange(value);setDraft(prev=>({...prev,debug:value.debug}))
          }).catch(e=>setNotice({text:errorText(e),error:true})).finally(()=>setBusy(''))
        }}/>
      </fieldset>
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
      <div className="pref-layout">
        <fieldset disabled={!!busy} className="pref-form" key={revision}>
          {tab === 'llm' && (
            <ModelFields
              settings={draft}
              update={(value) => update('llm', value)}
              models={models}
              fetchModels={fetchModels}
            />
          )}
          {tab==='llm'&&<section className="card pref-group">
            <h2>题库决策模型</h2>
            <Switch label="使用个人决策模型" checked={draft.decision.useCustom} change={useCustom=>update('decision',{useCustom})} hint={settings.hasEnvDecision?'已配置服务器默认决策模型':'未配置默认决策模型，将按阶段随机选题'}/>
            {draft.decision.useCustom&&<>
              <Field label="服务地址（填到 /compatible-mode/v1）"><input value={draft.decision.baseUrl} onChange={e=>update('decision',{baseUrl:e.target.value})}/></Field>
              <Secret label="决策 API Key" value={draft.decision.apiKey} change={apiKey=>update('decision',{apiKey})}/>
              <Field label="模型名称"><input value={draft.decision.model} onChange={e=>update('decision',{model:e.target.value})}/></Field>
              <Field label="超时（毫秒）"><input type="number" min={500} max={15000} value={draft.decision.timeoutMs} onChange={e=>update('decision',{timeoutMs:Number(e.target.value)})}/></Field>
            </>}
          </section>}
          {tab === 'asr' && <AsrFields settings={draft} update={(value) => update('asr', value)} />}
          {tab === 'tts' && <TtsFields settings={draft} update={(value) => update('tts', value)} />}
          {((tab === 'tts' && draft.tts.mode !== 'browser') || (tab === 'asr' && draft.asr.mode !== 'browser')) && (
            <Credentials target={tab} settings={draft} update={update} query={query} />
          )}
        </fieldset>
        <section className="card pref-group pref-probe">
          <h2>
            <AudioLines />
            {tab === 'llm' ? (localModel ? '本地模式' : '连接测试') : tab === 'asr' ? '识别测试' : '音色试听'}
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
              : localAsr ? '使用浏览器默认麦克风，识别服务可能需要联网。'
              : localTts ? '使用浏览器和系统语音试听，不请求腾讯云。'
              : tab === 'llm' && localModel ? '未配置大语言模型。可使用岗位题库、本地知识检索与规则估分。'
              : needsSave
                ? '实时识别使用已保存的设置。请先保存当前更改。'
                : realtime
                  ? '开始录音后即可查看实时转写，单次最长 5 分钟。'
                  : tab === 'asr'
                    ? draft.asr.mode === 'sentence'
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
              {tab === 'llm' ? (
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
        <button className="btn btn-ghost" disabled={!!busy} onClick={() => save(true)}>
          <RotateCcw />
          恢复默认
        </button>
        <button className="btn btn-primary" disabled={!!busy || !dirty} onClick={() => save()}>
          <Save />
          保存设置
        </button>
      </div>
    </div>
  )
}
