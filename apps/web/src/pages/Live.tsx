import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUp, AudioLines, BookOpen, Check, Clock3, Code2,
  Keyboard, MessageSquare, Mic, Pencil, Sparkles, Shuffle, Square, Volume2, X,
} from 'lucide-react'
import { dimensionNames, type Analysis, type Dimensions, type InterviewSessionDto, type PublicSettingsView } from '@interviewlab/shared'
import { api } from '../lib/api'
import { getThemeId } from '../themes/registry'
import { playSpeech, record, requestMicPermission, stopSpeech } from '../lib/audio'
import type { ThemeLiveProps } from '../themes/types'
import './live.css'

export type LiveProps = ThemeLiveProps
type Action = 'answer' | 'confirm-round' | 'next-random' | 'finish'
type MicState = 'idle' | 'starting' | 'listening' | 'processing'

export function Timer({ startedAt, className = 'pill pill-outline tabular live-time' }: { startedAt: string; className?: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000))
  const pad = (value: number) => String(value).padStart(2, '0')
  return <span role="timer" aria-label="面试用时" className={className}>
    <Clock3 />{pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}
  </span>
}

function message(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

function useAudio(settings: PublicSettingsView, prompt: string, autoSpeak: boolean, setError: (text: string) => void, roleVoice?:number, generating=false, version=0) {
  const [speaking, setSpeaking] = useState(false)
  const [speechSettled, setSpeechSettled] = useState<number | null>(null)
  const [mic, setMic] = useState<MicState>('idle')
  const recorder = useRef<Awaited<ReturnType<typeof record>> | null>(null)
  // Permission prompts, network results and playback may settle after the user leaves a turn.
  const recordingId = useRef(0)
  const playbackId = useRef(0)

  const bridge = useRef<{version:number; playback:Promise<void>} | null>(null)
  const mutedVersion = useRef<number | null>(null)
  const silence = useCallback(() => {
    if(bridge.current) mutedVersion.current=bridge.current.version
    bridge.current=null
    playbackId.current++
    stopSpeech()
    setSpeaking(false)
    setSpeechSettled(version)
  }, [version])

  const speak = useCallback(async () => {
    if (!prompt || !settings.tts.enabled) return
    const id = ++playbackId.current
    setSpeaking(true)
    setError('')
    try {
      await playSpeech(prompt, roleVoice && settings.tts.voiceType === 501004 && !settings.tts.useIndependentCreds && !settings.tencent.useCustom ? {...settings,tts:{...settings.tts,voiceType:roleVoice}} : settings)
    } catch (error) {
      if (id === playbackId.current) setError(message(error))
    } finally {
      if (id === playbackId.current) {
        setSpeaking(false)
        if (!generating) setSpeechSettled(version)
      }
    }
  }, [prompt, settings, setError, roleVoice, generating, version])

  useEffect(() => {
    if (!autoSpeak || !settings.tts.enabled || !prompt) { silence(); return }
    if (mutedVersion.current === version) return
    if (generating) {
      if (bridge.current?.version !== version) bridge.current = {version, playback:speak()}
      return
    }
    const previous=bridge.current
    if(previous?.version===version){
      let cancelled=false
      void previous.playback.then(()=>{
        if(!cancelled && bridge.current===previous){bridge.current=null; void speak()}
      })
      return ()=>{cancelled=true}
    }
    bridge.current=null
    void speak()
  }, [autoSpeak, settings.tts.enabled, prompt, speak, generating, version, silence])

  useEffect(() => () => {
    bridge.current=null
    playbackId.current++
    stopSpeech()
    recordingId.current++
    recorder.current?.cancel()
  }, [])

  function cancel() {
    recordingId.current++
    recorder.current?.cancel()
    recorder.current = null
    setMic('idle')
  }

  async function toggleMic(onText: (text: string) => void, onComplete?: (text: string) => void) {
    if (mic === 'starting' || mic === 'processing') return cancel()
    if (mic === 'listening') {
      setMic('processing')
      try {
        recorder.current?.stop()
      } catch (error) {
        cancel()
        setError(message(error))
      }
      return
    }
    if (settings.tts.autoInterrupt) silence()
    setError('')
    setMic('starting')
    const id = ++recordingId.current
    let latest = ''
    const done = (error?: string) => {
      if (id !== recordingId.current) return
      recordingId.current++
      recorder.current = null
      setMic('idle')
      if (error) setError(error)
      else onComplete?.(latest.trim())
    }
    try {
      const handle = await record(settings, text => {
        if (id !== recordingId.current) return
        latest = text
        onText(text)
      }, done, () => done())
      if (id !== recordingId.current) return handle.cancel()
      recorder.current = handle
      setMic('listening')
    } catch (error) {
      done(message(error))
    }
  }

  return { speaking, speechSettled, speak, silence, mic, toggleMic, cancel }
}

export function Turn({ label, text, user }: { label: string; text: string; user?: boolean }) {
  return <div className={user ? 'turn-block user' : 'turn-block'}>
    <div className="turn-speaker">{!user && <MessageSquare />}{label}</div>
    <div className="turn-text">{text}</div>
  </div>
}

export function PhaseGuide({ phase }: { phase: 'intro' | 'questions' | 'closing' }) {
  const [title, hint] = {
    intro: ['自我介绍 · 不计分', '用一分钟介绍自己，重点说说你在项目中解决了什么问题。'],
    questions: ['候选人反问 · 不计分', '可以问一个关于岗位或团队的问题，也可以直接结束。'],
    closing: ['面试已收尾', '查看报告，回顾各阶段的表现和改进建议。'],
  }[phase]
  return <div className="card"><strong>{title}</strong><p className="row-detail">{hint}</p></div>
}

export function ExpressionCheck({ answer, current }: { answer: string; current: NonNullable<InterviewSessionDto['current']> }) {
  const checks = [
    { title: '展开回答', matched: answer.length >= 45, hint: `当前 ${answer.length} 字，建议先用 45 字左右展开思路。`, found: `当前 ${answer.length} 字` },
    { title: '交代逻辑', matched: /因为|所以|因此|首先|其次|第一|第二|最后|同时|此外|导致/.test(answer), hint: '试着说明原因，或按步骤组织回答。', found: '已检测到因果或顺序词。' },
    { title: '举例说明', matched: /例如|比如|场景|对比|权衡|方案|如果|瓶颈|开销|指标|原理|机制/.test(answer), hint: '补充一个具体场景、技术原理或方案取舍。', found: '已检测到举例或技术分析相关词。' },
  ]
  return <section className="coach-live-monitor">
    <div className="live-score-caption">{current.stage} · {current.followUp ? `第 ${current.followUp} 次追问` : '主问题'}</div>
    <h2>实时表达自检</h2>
    <ul>
      {checks.map(({ title, matched, hint, found }) => <li key={title} className={matched ? 'matched' : undefined}>
        <span aria-hidden="true">{matched && <Check />}</span>
        <div><strong>{title}</strong><small>{matched ? found : hint}</small></div>
      </li>)}
    </ul>
    <small>本地自检只看字数和关键词。提交后再查看正式评分与知识点反馈。</small>
  </section>
}

export function CoachFeedback({ analysis }: { analysis: Analysis }) {
  const change = analysis.prevScore === undefined ? null : analysis.totalScore - analysis.prevScore
  return <>
    <div className="live-score-caption">本轮回答分析 · {analysis.source === 'decision' ? '智能决策评估' : analysis.source === 'llm' ? 'AI 评估' : '评分规则评估'}
      {analysis.quickScore !== undefined && ` · 快评 ${analysis.quickScore}/3`}</div>
    <div className="coach-status-tags">{analysis.statusTags?.map(tag => <span key={tag} className="pill" data-tone={/误区|堆砌/.test(tag) ? 'risk' : /清晰|覆盖核心/.test(tag) ? 'good' : 'notice'}>{tag}</span>)}</div>
    <div className="coach-score-big">{analysis.totalScore} <span>/ 100</span>
      {change !== null && <span className="pill tabular">较上版 {change >= 0 ? '+' : ''}{change}</span>}
    </div>
    <div className="coach-dim-grid">
      {(Object.entries(dimensionNames) as [keyof Dimensions, string][]).map(([key, name]) => (
        <div key={key}>
          <span>{name}</span>
          <div className="meter-track"><div className="meter-fill" style={{ width: `${analysis.dimensions[key]}%` }} /></div>
          <strong className="tabular">{analysis.dimensions[key]}</strong>
        </div>
      ))}
    </div>
    <dl>
      <dt className="live-hit">已正确回答</dt>
      <dd>{analysis.hitLabels.join('、') || '暂无完整命中项'}</dd>
      <dt className="live-miss">尚未覆盖</dt>
      <dd>{analysis.missedLabels.join('、') || '核心得分点已全部覆盖'}</dd>
      <dt>表达建议</dt>
      <dd className={analysis.commentaryStatus === 'ready' ? 'coach-commentary-ready' : undefined} aria-live="polite">{analysis.feedback}
        {analysis.commentaryStatus === 'pending' && <div className="coach-commentary-skeleton" role="status">正在生成详细点评与改进建议…</div>}
        {analysis.commentaryStatus === 'failed' && <small> 详细点评暂不可用，已保留本轮评分依据。</small>}
      </dd>
      {analysis.hasMisconception && analysis.misconceptions.length > 0 && <>
        <dt className="live-miss">易错点提醒</dt>
        <dd>{analysis.misconceptions.join('；')}</dd>
      </>}
    </dl>
    {analysis.ragHits.length > 0 && <details>
      <summary><BookOpen />关联知识（{analysis.ragHits.length} 条）</summary>
      {analysis.ragHits.map(item => <article key={item.id}>
        <strong>{item.title}</strong>
        <div>{item.summary}</div>
        <small>{item.source} · {item.version}</small>
      </article>)}
    </details>}
    {analysis.sampleAnswer && <details>
      <summary>参考回答</summary>
      <article>{analysis.sampleAnswer}</article>
    </details>}
  </>
}

function effectiveConfirmLabel(phase?: string, decision?: string) {
  if (decision !== 'finish') return '确认本轮，进入下一轮'
  return phase ? '确认本轮，进入反问环节' : '确认本轮，生成报告'
}

export function useLiveController({ session, meta, settings, candidateName, onChange, onExit, onForceEnd }: ThemeLiveProps) {
  const { config, current, history } = session
  const coach = config.mode === 'coaching'
  const pending = coach ? session.pendingAnswer : undefined
  const analysis = pending ? session.coachAnalysis : undefined
  const [expiredVersion, setExpiredVersion] = useState<number>()
  const sending = useRef(false)
  useEffect(() => {
    if (!coach || analysis?.commentaryStatus !== 'pending') return
    const controller = new AbortController()
    let fetching = false
    const interval = window.setInterval(async () => {
      if (fetching || sending.current) return
      fetching = true
      try {
        const latest = await api<InterviewSessionDto>(`/interviews/${session.id}`, undefined, 'GET', controller.signal)
        if (!controller.signal.aborted && !sending.current && latest.version === session.version && latest.coachAnalysis && latest.coachAnalysis.commentaryStatus !== 'pending') onChange(latest)
      } catch { /* Keep baseline feedback if the network is unavailable. */ }
      finally { fetching = false }
    }, 800)
    const stop = () => { window.clearInterval(interval); controller.abort() }
    const deadline = window.setTimeout(() => { stop(); setExpiredVersion(session.version) }, 20000)
    return () => { stop(); window.clearTimeout(deadline) }
  }, [coach, analysis?.commentaryStatus, session.id, session.version, onChange])
  const [pane, setPane] = useState<'chat' | 'coach'>(coach ? 'coach' : 'chat')
  const immersive = config.interaction === 'immersive'
  const [retaking, setRetaking] = useState(false)
  const micButton = useRef<HTMLButtonElement>(null)
  const [inputMode, setInputMode] = useState<'text' | 'voice'>(config.interaction === 'voice' ? 'voice' : 'text')
  const [editingVoice, setEditingVoice] = useState(false)
  const [draft, setDraft] = useState('')
  const [codeOpen, setCodeOpen] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<Action | null>(null)
  const [error, setError] = useState('')
  const generating = current?.questionStatus === 'generating'
  const prompt = current?.bridgePrompt ?? current?.question ?? ''
  const autoSpeak = !pending && (immersive || settings.tts.autoPlay) && settings.tts.enabled && Boolean(prompt)
  const audio = useAudio(settings, prompt, autoSpeak, setError, meta.interviewers[config.interviewerId]?.voiceType, generating, session.version)
  const awaitingSpeech = audio.speaking || (autoSpeak && audio.speechSettled !== session.version)
  const recording = audio.mic !== 'idle'
  const input = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const question = useRef<HTMLDivElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const captions = useRef<HTMLDivElement>(null)
  const active = useRef(false)
  const answer = [draft.trim(), code.trim()].filter(Boolean).join('\n\n')
  const oversized = answer.length > 6000
  const locked = Boolean(busy) || recording
  const dirty = Boolean(answer && answer !== pending)
  const [retry, setRetry] = useState(0)
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    if (!generating) return
    const controller = new AbortController()
    let fetching = false
    const interval = window.setInterval(async () => {
      if (fetching || sending.current) return
      fetching = true
      try {
        const latest = await api<InterviewSessionDto>(`/interviews/${session.id}`, undefined, 'GET', controller.signal)
        if (!controller.signal.aborted && !sending.current && (latest.status === 'completed' || (latest.version === session.version && latest.current?.questionStatus === 'ready'))) onChange(latest)
      } catch { /* Retry a transient network failure until the deadline. */ }
      finally { fetching = false }
    }, 500)
    const stop = () => { window.clearInterval(interval); controller.abort() }
    const timeout = window.setTimeout(() => { stop(); setTimedOut(true) }, 30000)
    return () => { stop(); window.clearTimeout(timeout) }
  }, [generating, session.id, session.version, onChange, retry])
  const phase = session.dialogue?.phase
  const closing = phase === 'closing'
  const asking = phase === 'questions'
  const canFinish = Boolean((session.dialogue?.scoredTurns ?? history.length) || pending)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => {
    const log = transcript.current
    const turn = question.current
    if (!log || !turn) return
    log.scrollTop = log.scrollHeight
    if (!pending && turn.offsetHeight > log.clientHeight) {
      log.scrollTop += turn.getBoundingClientRect().top - log.getBoundingClientRect().top
    }
  }, [session.version, pane, pending])

  useEffect(() => {
    if (feedback.current) feedback.current.scrollTop = 0
  }, [session.version])

  useEffect(() => {
    const panel = captions.current
    if (panel) panel.scrollTop = recording && draft ? panel.scrollHeight : 0
  }, [draft, recording, session.version, pane])

  const prevSpeaking = useRef(false)
  useEffect(() => {
    if (coach && audio.speaking && !prevSpeaking.current && !recording && !dirty) setPane('coach')
    prevSpeaking.current = audio.speaking
  }, [coach, audio.speaking, recording, dirty])

  async function submit(action: Action, spoken?: string, confirmed = false) {
    if (sending.current || busy || (action !== 'finish' && recording && spoken === undefined)) return
    const response = spoken ?? answer
    if (action === 'answer' && (generating || !response || response.length > 6000 || (!immersive && !dirty && spoken === undefined))) return
    if (action === 'next-random' && dirty && !window.confirm('换题会丢弃未提交的内容，确定继续吗？')) return
    if (action === 'finish' && !confirmed && dirty && !window.confirm('结束后仅评估已提交的回答，未发送的内容将丢失。确定结束吗？')) return
    if (action === 'finish' && recording) audio.cancel()
    sending.current = true
    audio.silence()
    setBusy(action)
    setError('')
    try {
      const result = await api<InterviewSessionDto>(`/interviews/${session.id}/${action}`, {
        version: session.version,
        ...(action === 'answer' && { answer: response, isRevision: Boolean(pending) }),
      })
      if (!active.current) return
      setEditingVoice(false)
      setDraft('')
      setCode('')
      setCodeOpen(false)
      setRetaking(false)
      setPane(coach ? 'coach' : 'chat')
      onChange(result)
    } catch (cause) {
      if (active.current) setError(message(cause))
    } finally {
      sending.current = false
      if (active.current) setBusy(null)
    }
  }

  function forceEnd() {
    if (busy || sending.current) return false
    const notice = canFinish
      ? '强制结束会议将丢弃未提交的内容，并根据已提交的回答生成评估报告。确定结束吗？'
      : '尚未完成计分回答，强制结束后无法继续本场会议，也不会生成报告。确定结束吗？'
    if (!window.confirm(notice)) return false
    if (canFinish) void submit('finish', undefined, true)
    else {
      audio.cancel()
      audio.silence()
      ;(onForceEnd ?? onExit)()
    }
    return true
  }

  function leave() {
    if ((recording || dirty) && !window.confirm('面试进度会保留，可从首页继续。未提交的内容会丢失，确定离开吗？')) return
    audio.cancel()
    audio.silence()
    onExit()
  }

  function revise() {
    setPane('chat')
    if (immersive) {
      setRetaking(true)
      window.requestAnimationFrame(() => micButton.current?.focus())
      return
    }
    if (!answer) setDraft(pending ?? '')
    window.requestAnimationFrame(() => {
      const el = input.current
      el?.focus()
      if (el) el.setSelectionRange(el.value.length, el.value.length)
    })
  }

  const [micPermission, setMicPermission] = useState<'pending' | 'granted' | 'denied'>('pending')
  const manualCoachMic = coach && getThemeId() === 'cloud-meeting'
  const [micAutoEnabled, setMicAutoEnabled] = useState(true)
  const micTurn = useRef<number | null>(null)
  const micRequestedRef = useRef(false)
  const [micTipVisible, setMicTipVisible] = useState(() => settings.asr.enabled && !closing && !pending)
  const dismissMicTip = useCallback(() => setMicTipVisible(false), [])
  useEffect(() => {
    if (!micTipVisible) return
    const timer = window.setTimeout(dismissMicTip, 3200)
    return () => window.clearTimeout(timer)
  }, [micTipVisible, dismissMicTip])
  useEffect(() => {
    if (!settings.asr.enabled || session.status !== 'in_progress' || !current || micPermission !== 'pending' ||
        micRequestedRef.current || awaitingSpeech || pending || closing || generating || busy || recording) return
    micRequestedRef.current = true
    void requestMicPermission().then(result => {
      if (!active.current) return
      setMicPermission(result.granted ? 'granted' : 'denied')
      if (!result.granted) {
        setMicAutoEnabled(false)
        setError(result.error ?? '请允许访问麦克风。')
      }
    })
  }, [settings.asr.enabled, session.status, current, micPermission, awaitingSpeech, pending, closing, generating, busy, recording])

  const submitOnStop = useRef(false)
  const stopWhenReady = useRef(false)
  const spaceDownAt = useRef<number | null>(null)
  function markMicTurn() {
    dismissMicTip()
    if (!recording) {
      if (coach) setPane('chat')
      micRequestedRef.current = true
    }
    micTurn.current = session.version
    setMicAutoEnabled(!recording)
  }
  useEffect(() => {
    if (audio.mic === 'listening') setMicPermission('granted')
  }, [audio.mic])

  function startVoice(autoSubmit: boolean) {
    markMicTurn()
    if (recording) {
      void audio.toggleMic(() => {})
      return
    }
    submitOnStop.current = autoSubmit
    stopWhenReady.current = false
    const base = immersive ? '' : draft
    if (immersive) setDraft('')
    const combine = (text: string) => [base.trimEnd(), text].filter(Boolean).join(' ')
    void audio.toggleMic(text => setDraft(combine(text)), text => {
      if (!submitOnStop.current) return
      if (!text) return setError('未识别到有效语音，请靠近麦克风重新作答。')
      const response = [combine(text).trim(), code.trim()].filter(Boolean).join('\n\n')
      if (response.length > 6000) return setError('回答超过 6000 字，请精简后重新录音。')
      void submit('answer', response)
    })
  }
  function dictate() { startVoice(false) }
  function captureAnswer() { startVoice(true) }

  // One automatic attempt per turn. A silent timeout or failed connection must not restart recording.
  const startListening = useEffectEvent(() => {
    if (micTurn.current === session.version || sending.current || draft || code) return
    if (immersive) captureAnswer()
    else dictate()
  })
  useEffect(() => {
    if (manualCoachMic || !settings.asr.enabled || micPermission !== 'granted' || recording || awaitingSpeech ||
        generating || busy || pending || closing || !current || draft || code) return
    if (micTurn.current === session.version && !micAutoEnabled) return
    const timer = window.setTimeout(startListening, 250)
    return () => window.clearTimeout(timer)
  }, [manualCoachMic, settings.asr.enabled, micPermission, micAutoEnabled, recording, awaitingSpeech, generating, busy,
      pending, closing, current, session.version, draft, code])

  function discardRevision() {
    setDraft('')
    setCode('')
    setCodeOpen(false)
  }

  const micLabel = {
    idle: immersive ? '开始语音回答' : '语音输入', starting: '取消连接',
    listening: '停止录音', processing: '取消识别',
  }[audio.mic]
  const micStatus = {
    idle: '点击麦克风开始语音回答', starting: '正在连接麦克风…',
    listening: '正在聆听语音…', processing: '正在识别…',
  }[audio.mic]
  const isRandom = config.practice === 'random'
  const isOpenProject = config.practice === 'project' && Boolean(current?.openEnded)
  const confirmLabel = effectiveConfirmLabel(phase, analysis?.decision)
  const progress = !current ? ''
    : isOpenProject ? current.followUp ? '项目深挖 · 追问' : '项目深挖'
    : isRandom ? '随机刷题 · 第 ' + current.index + ' 题'
    : !phase ? `第 ${current.index} / ${current.total} 题`
    : phase === 'interview' ? `${current.stage} · ${current.index}/${current.total}`
    : closing ? '面试收尾' : current.stage + ' · 不计分'
  const reading = audio.speaking ? '停止朗读' : '朗读问题'
  const status = generating && !busy ? '面试官正在结合你的回答组织问题…' : busy === 'finish' ? '正在生成报告…' : busy === 'answer' && coach ? 'AI 教练正在分析你的回答…'
    : busy ? '面试官正在思考…' : audio.speaking ? '正在播报…' : closing ? '面试已结束' : recording ? micStatus : asking ? '等待你的提问' : '正在等待你的回答'
  const coachStatus = busy === 'answer' ? '正在实时诊断…'
    : busy === 'finish' ? '正在生成报告…' : busy ? '正在确认本轮…'
    : recording ? micStatus : pending && dirty ? `重答编辑中 · ${answer.length} 字`
    : retaking ? '等待重新作答' : analysis ? '当轮已诊断'
    : answer ? `实时输入 · ${answer.length} 字` : '等待作答'
  const coachDot = busy ? 'amber' : recording || dirty || analysis ? '' : 'muted'
  const micDisabled = generating || Boolean(busy) || (audio.speaking && !settings.tts.autoInterrupt)
  const reviewing = Boolean(pending && !retaking)
  const stopSpaceVoice = useEffectEvent(() => {
    submitOnStop.current = true
    if (audio.mic === 'starting') stopWhenReady.current = true
    if (audio.mic === 'listening') {
      stopWhenReady.current = false
      void audio.toggleMic(() => {})
    }
  })
  useEffect(() => {
    if (audio.mic === 'listening' && stopWhenReady.current) stopSpaceVoice()
    if (audio.mic === 'idle') spaceDownAt.current = null
  }, [audio.mic])
  const spaceVoice = useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== 'Space' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],dialog,[role="dialog"],[role="listbox"],[role="textbox"]')) return
    if (document.querySelector('dialog[open],[role="dialog"],[role="listbox"]') || !current || closing ||
        !settings.asr.enabled || generating || busy || (reviewing && immersive) || (!recording && micDisabled)) return
    event.preventDefault()
    if (event.repeat || audio.mic === 'processing') return
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
    dismissMicTip()
    if (recording) {
      spaceDownAt.current = null
      stopSpaceVoice()
    } else {
      spaceDownAt.current = performance.now()
      startVoice(true)
    }
  })
  useEffect(() => {
    function release(event: KeyboardEvent) {
      if (event.code !== 'Space' || spaceDownAt.current === null) return
      event.preventDefault()
      const duration = performance.now() - spaceDownAt.current
      spaceDownAt.current = null
      if (duration >= 380) stopSpaceVoice()
    }
    function blur() { spaceDownAt.current = null }
    window.addEventListener('keydown', spaceVoice)
    window.addEventListener('keyup', release)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', spaceVoice)
      window.removeEventListener('keyup', release)
      window.removeEventListener('blur', blur)
    }
  }, [])
  const narration = closing ? status : audio.speaking ? '面试官正在语音提问…'
    : busy || recording || generating ? status
    : reviewing ? '本轮已评估，可以确认或重新语音作答。'
    : retaking ? '请重新语音作答，提交后会重新评估本轮。'
    : '点击麦克风开始回答，说完后点击提交。'
  const liveCaption = reviewing ? pending : draft
  const effectiveAnalysis = analysis && expiredVersion === session.version && analysis.commentaryStatus === 'pending'
    ? { ...analysis, commentaryStatus: 'failed' as const }
    : analysis
  const interviewer = meta.interviewers[config.interviewerId]
  const interviewerName = interviewer?.name ?? 'AI 面试官'
  const position = meta.positions[config.positionId]
  const positionName = position?.shortName ?? position?.name ?? config.positionId

  return {
    session, meta, settings, config, current, history, coach, pending, analysis, effectiveAnalysis,
    pane, setPane, immersive, retaking, setRetaking, micButton,
    inputMode, setInputMode, editingVoice, setEditingVoice, draft, setDraft, codeOpen, setCodeOpen, code, setCode,
    busy, error, setError, generating, timedOut, setTimedOut, retry, setRetry,
    audio, recording, input, transcript, question, feedback, captions,
    answer, oversized, locked, dirty, phase, closing, asking, canFinish, isRandom, isOpenProject, confirmLabel,
    submit, leave, forceEnd, revise, dictate, captureAnswer, discardRevision,
    micTipVisible, dismissMicTip, micLabel, micStatus, progress, reading, status, coachStatus, coachDot, micDisabled, reviewing, narration, liveCaption,
    interviewer, interviewerName, position, positionName, candidateName: candidateName?.trim() || '候选人',
  }
}

export type LiveController = ReturnType<typeof useLiveController>

export function MicShortcutTip({ dismiss }: { dismiss: () => void }) {
  return <span className="mic-shortcut-tip" role="status" onClick={dismiss}>空格开始，再按提交 · 长按松手提交</span>
}

export function Live(props: ThemeLiveProps) {
  return <Studio key={props.session.id} {...props} />
}

function Studio(props: ThemeLiveProps) {
  const c = useLiveController(props)
  const {
    session, meta, settings, config, current, history, coach, pending, effectiveAnalysis,
    pane, setPane, immersive, retaking, setRetaking, micButton,
    inputMode, setInputMode, editingVoice, setEditingVoice, draft, setDraft, codeOpen, setCodeOpen, code, setCode,
    busy, error, setError, generating, timedOut, setTimedOut, setRetry,
    audio, recording, input, transcript, question, feedback, captions,
    answer, oversized, locked, dirty, phase, closing, asking, canFinish, isRandom, isOpenProject, confirmLabel,
    submit, leave, revise, dictate, captureAnswer, discardRevision,
    micTipVisible, dismissMicTip, micLabel, micStatus, progress, reading, status, coachStatus, coachDot, micDisabled, reviewing, narration, liveCaption,
    interviewerName,
  } = c

  if (!current || session.status !== 'in_progress') return null

  const micTip = micTipVisible && settings.asr.enabled && !closing && <MicShortcutTip dismiss={dismissMicTip} />
  const closingActions = <div className="dialogue-actions">
    {asking && <button type="button" className="btn btn-sm btn-ghost" disabled={locked || dirty}
      onClick={() => void submit('answer', '暂时没有问题')}>暂时没有问题</button>}
    {closing && <button type="button" className="btn btn-primary" disabled={locked} onClick={() => void submit('finish')}>
      {busy ? '正在生成报告…' : '查看面试报告'}<ArrowRight />
    </button>}
  </div>
  const waveform = <div className={`voice-visualizer ${audio.mic === 'listening' ? 'listening' : ''}`} aria-hidden="true">
    {Array.from({ length: 24 }, (_, i) => <i key={i} style={{ height: 6 + i * 7 % 20, animationDelay: `${i % 7 * 0.11}s` }} />)}
  </div>
  const voice = inputMode === 'voice'
  const draftField = <textarea className={voice ? 'composer-textarea voice-dock-editor' : 'composer-textarea'}
      onFocus={() => setEditingVoice(voice)} onBlur={() => setEditingVoice(false)}
      ref={input} value={draft} aria-label={voice ? '语音转写内容（可修改）' : '我的回答'} readOnly={locked || generating}
      placeholder={voice ? '可直接修改转写内容…' : pending ? '修改并重新提交本轮回答…' : asking ? '想了解岗位职责、技术要求或团队协作？' : phase === 'intro' ? '介绍一下你自己和你参与过的项目…' : '输入你的回答…'}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) void submit('answer')
      }}
      onChange={event => setDraft(event.target.value)} />
  const limit = answer.length > 5500 && <div className={oversized ? 'live-limit live-danger' : 'live-limit'} role="status">
    {answer.length} / 6000{oversized && '，请精简回答后再提交'}
  </div>
  const editor = <form className="composer-box" onSubmit={event => { event.preventDefault(); void submit('answer') }}>
    {draftField}
    {codeOpen && <textarea value={code} className="composer-code" aria-label="附带代码" readOnly={locked || generating}
      placeholder="补充伪代码或架构要点…" onChange={event => setCode(event.target.value)} />}
    {limit}
    <div className="composer-bar mic-tip-anchor">
      {micTip}
      <button type="button" className="btn btn-sm btn-ghost" disabled={locked} onClick={() => setInputMode('voice')}
        title="切换到语音面板" aria-label="语音面板"><AudioLines />语音面板</button>
      {settings.asr.enabled && <button type="button" disabled={micDisabled} aria-label={micLabel} title={micLabel}
        className={recording ? 'btn btn-sm btn-danger-outline' : 'btn btn-sm btn-ghost'}
        onClick={dictate}>
        {recording ? <Square /> : <Mic />}<span className="mic-label">{micLabel}</span>
      </button>}
      {coach && <button className="btn btn-sm" type="button" aria-expanded={codeOpen} disabled={locked}
        title={codeOpen ? '收起代码' : '附带代码'} aria-label={codeOpen ? '收起代码' : '附带代码'}
        onClick={() => setCodeOpen(!codeOpen)}><Code2 />{code && !codeOpen && '已附代码'}</button>}
      <div className="composer-send-group">
        <span className="composer-shortcut">Shift + Enter 换行</span>
        <button type="submit" className="btn btn-sm btn-primary live-send" disabled={generating || locked || !dirty || oversized}>
          <ArrowUp />{busy === 'answer' ? '提交中…' : pending ? '重新评估本轮' : asking ? '提问' : coach ? '发送回答' : '发送'}
        </button>
      </div>
    </div>
  </form>

  const voiceDock = <div className="voice-dock">
    <div className="voice-dock-top">
      <span className="voice-dock-status" role="status">
        <span className={`status-dot ${recording ? '' : 'muted'}`} />
        {busy ? status : recording ? micStatus : !settings.asr.enabled ? '语音识别已关闭，可切回文字模式。'
          : draft.trim() ? '可修改文字或继续语音补充，确认后提交' : '点击麦克风开始语音回答'}
      </span>
      <span className="tabular">{progress}</span>
    </div>
    {((!draft && !editingVoice) || recording) && waveform}
    {(draft || editingVoice) && draftField}
    {code && <div className="live-limit">已附代码，切回文字模式可修改</div>}
    {limit}
    <div className="voice-controls mic-tip-anchor">
      {micTip}
      <button type="button" className="btn btn-sm" disabled={locked} onClick={() => setInputMode('text')}>
        <Keyboard />文字模式
      </button>
      {settings.tts.enabled && !pending && <button type="button" className="btn btn-sm" disabled={locked}
        title={reading} aria-label={reading} onClick={audio.speaking ? audio.silence : audio.speak}>
        {audio.speaking ? <Square /> : <Volume2 />}
      </button>}
      <button type="button" className={`btn live-mic ${recording ? 'btn-danger-outline' : 'btn-primary'}`}
        disabled={micDisabled || !settings.asr.enabled} onClick={dictate}>
        {recording ? <Square /> : <Mic />}{recording ? micLabel : draft.trim() ? '继续语音补充' : '语音回答'}
      </button>
      {dirty && <div className="composer-send-group">
        <span className="composer-shortcut">Shift + Enter 换行</span>
        <button type="button" className="btn btn-primary btn-sm" disabled={locked || oversized} onClick={() => void submit('answer')}>
          <ArrowUp />{busy === 'answer' ? '提交中…' : pending ? '重新评估本轮' : '提交回答'}
        </button>
      </div>}
    </div>
  </div>

  const stage = immersive && <div className="immersive-stage">
    <div className="immersive-left">
    <div className={`sim-wave-emblem ${audio.speaking || busy ? 'active' : ''}`} aria-hidden="true">
      <span /><span /><span /><span /><span />
    </div>
    <strong>{interviewerName}</strong>
    <span className="pill">{progress} · 沉浸模式</span>
    <div role="status">{narration}</div>
    {waveform}
    {!closing && !settings.asr.enabled && <div role="alert">请返回系统设置，开启语音识别后再使用沉浸模式。</div>}
    {!settings.tts.enabled && <div role="alert">语音合成已关闭，可直接阅读字幕。</div>}
    {(asking || closing) && closingActions}
    {!closing && !reviewing && <div className="immersive-controls mic-tip-anchor">
      {micTip}
      {settings.asr.enabled && <button type="button" ref={micButton}
        className={`btn btn-lg live-mic ${recording ? 'btn-danger-outline' : 'btn-primary'}`}
        disabled={micDisabled || audio.mic === 'processing'} onClick={captureAnswer}>
        {recording ? <Square /> : <Mic />}
        {audio.mic === 'listening' ? '说完了，提交回答' : audio.mic === 'processing' ? '正在识别…' : micLabel}
      </button>}
      {settings.tts.enabled && <button type="button" className="btn" disabled={locked} onClick={audio.speaking ? audio.silence : audio.speak}>
        {audio.speaking ? <><Square />停止播报</> : <><Volume2 />重新播报题目</>}
      </button>}
      {retaking && <button className="btn btn-ghost" disabled={locked} onClick={() => {
        setDraft(''); setRetaking(false); setPane('coach'); audio.silence(); setError('')
      }}>保留上次回答</button>}
    </div>}
    {reviewing && effectiveAnalysis && <button className="mobile-coach-banner" onClick={() => setPane('coach')}>
      本轮评估 {effectiveAnalysis.totalScore} 分 · 查看诊断 <ArrowRight />
    </button>}
    </div>
    <div className="immersive-captions" ref={captions} tabIndex={0} role="region" aria-label="实时字幕">
      <div>
        <span>{current.followUp ? '面试官追问' : '面试官'}</span>
        <p className="immersive-question-text">{current.question}</p>
      </div>
      {!closing && <div>
        <span>{asking ? '我的提问' : '我的回答'}</span>
        <p className={`immersive-answer-text ${liveCaption ? '' : 'is-empty'}`}>
          {liveCaption || (recording ? '正在转写你的语音…' : '开始作答后，这里会显示语音转写。')}
        </p>
      </div>}
    </div>
  </div>

  return <section className="live" aria-label={coach ? '实时指导' : '完整模拟'}>
    <header className="topbar live-header">
      <button className="btn btn-sm btn-ghost" onClick={leave} disabled={Boolean(busy)} aria-label="返回工作台">
        <ArrowLeft /><span>返回工作台</span>
      </button>
      <h1>{meta.positions[config.positionId]?.shortName} · {coach ? '实时指导' : '完整模拟'}</h1>
      {config.questionMode==='ai' && config.focusTopic && <span className="pill live-focus-topic" title={config.focusTopic}>聚焦 · {config.focusTopic}</span>}
      <Timer startedAt={session.startedAt} />
      <button disabled={locked || !canFinish} className="btn btn-sm btn-danger-outline" onClick={() => void submit('finish')}
        title={canFinish ? '结束并生成评估报告' : '提交至少一轮回答后可生成报告'}>{closing ? '查看报告' : '结束'}</button>
    </header>
    {generating && timedOut && <div className="live-error" role="alert">暂时无法获取新问题。<button className="btn btn-sm" onClick={()=>{setTimedOut(false);setRetry(n=>n+1)}}>重试</button></div>}
    {error && <div className="live-error" role="alert">{error}
      <button className="btn btn-sm btn-ghost" aria-label="关闭提示" onClick={() => setError('')}><X /></button>
    </div>}
    <div className={`live-body ${coach ? 'live-split' : 'live-simulation'}${immersive ? ' is-immersive' : ''}`} data-pane={pane}>
      {coach && <div className="segmented live-tabs" role="group" aria-label="切换面板">
        <button className={pane === 'chat' ? 'seg-btn selected' : 'seg-btn'} aria-pressed={pane === 'chat'} onClick={() => setPane('chat')}>面试对话</button>
        <button className={pane === 'coach' ? 'seg-btn selected' : 'seg-btn'} aria-pressed={pane === 'coach'} disabled={recording} onClick={() => setPane('coach')}>
          AI 教练{busy ? ' · 处理中' : dirty ? ` · ${answer.length} 字` : effectiveAnalysis ? ` · ${effectiveAnalysis.totalScore} 分` : ''}
        </button>
      </div>}
      <section className={coach ? 'live-chat coach-left' : 'live-chat'} aria-label="面试对话">
        {immersive ? stage : <>
        {coach ? <div className="coach-left-head">
          <strong><AudioLines /> AI 面试官</strong>
          <span className="pill tabular">{isOpenProject || isRandom ? progress : '第 ' + (history.length + 1) + ' 轮 · ' + progress}</span>
        </div> : <div className="sim-hero">
          <div className={audio.speaking || busy ? 'sim-wave-emblem active' : 'sim-wave-emblem'} aria-hidden="true">
            <span /><span /><span /><span /><span />
          </div>
          <strong>{interviewerName}</strong>
          <div role="status">{status}</div>
        </div>}
        <div className={coach ? 'live-log coach-left-body' : 'live-log editorial-transcript'} ref={transcript} role="log" aria-label="问答记录" tabIndex={0}>
          {history.map((turn, i) => <Fragment key={i}>
            <Turn label="面试官" text={turn.question} />
            <Turn user label={closing && i === history.length - 1 ? '我的提问' : '我的回答'} text={turn.answer} />
          </Fragment>)}
          <div className="turn-block" key={history.length} ref={question}>
            <div className="turn-speaker"><MessageSquare />{current.followUp ? '面试官追问' : '面试官'}
              {!coach && <span>· {progress}</span>}
              {settings.tts.enabled && !pending && <button className="btn btn-sm btn-ghost" title={reading} aria-label={reading}
                disabled={locked} onClick={audio.speaking ? audio.silence : audio.speak}>
                {audio.speaking ? <Square /> : <Volume2 />}
              </button>}
            </div>
            <div className="turn-text">{current.question}</div>
          </div>
          {pending && <Turn user label="我的回答" text={pending} />}
          {effectiveAnalysis && <button className="mobile-coach-banner" disabled={recording} onClick={() => setPane('coach')}>
            本轮评估 {effectiveAnalysis.totalScore} 分 · 查看诊断 <ArrowRight />
          </button>}
        </div>
        <div className={coach ? 'coach-composer' : undefined}>
          {coach && !voice && (busy || recording || generating) && <div className="live-status" role="status">{status}</div>}
          {(closing || asking) && closingActions}
          {!closing && (voice ? voiceDock : editor)}
        </div>
        </>}
      </section>
      {coach && <aside className="live-coach" aria-label="AI 实时教练">
        <div className="live-coach-head">
          <strong><Sparkles /> AI 实时教练</strong>
          <span className="pill tabular"><span className={`status-dot ${coachDot}`} />{coachStatus}</span>
        </div>
        {pending && dirty && <div className="coach-revision-live">
          新回答 {answer.length} 字 · {busy === 'answer' ? '正在重新评估，下方为上次结果。'
            : immersive ? '提交语音后重新评估，下方为上次结果。' : '按 Enter 重新评估，下方为上次结果。'}
        </div>}
        <div className="live-feedback" ref={feedback} tabIndex={0}>
          {phase && phase !== 'interview' ? <PhaseGuide phase={phase} /> : effectiveAnalysis ? <CoachFeedback analysis={effectiveAnalysis} key={session.version} />
            : busy === 'answer' ? <div className="empty-state" role="status">正在核对回答要点，生成五维评分…</div>
            : <ExpressionCheck answer={answer} current={current} />}
        </div>
        {isRandom && !pending && <div className="live-actions"><button className="btn" disabled={locked} onClick={() => void submit('next-random')}><Shuffle />随机下一道</button></div>}
        {pending && <div className="live-actions">
          <button className="btn" disabled={locked} onClick={revise}><Pencil />{immersive ? '重新语音作答本轮' : '修改本轮回答并重测'}</button>
          <button className="btn btn-primary" disabled={locked || dirty} onClick={() => void submit(isRandom ? 'next-random' : 'confirm-round')}>
            {busy ? status : isRandom ? <><Shuffle />随机下一道</> : confirmLabel}<ArrowRight />
          </button>
          {isRandom && <button className="btn" disabled={locked} onClick={() => void submit('finish')}>结束并查看报告</button>}
          {dirty && !immersive && <button disabled={locked} className="btn btn-sm btn-ghost" onClick={discardRevision}>放弃未提交的修改</button>}
        </div>}
      </aside>}
    </div>
  </section>
}
