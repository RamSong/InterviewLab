import { Fragment, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AudioLines,
  BookOpen,
  Captions,
  ChevronRight,
  Clock3,
  Code2,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Pencil,
  PhoneOff,
  Power,
  Plus,
  Settings,
  ShieldCheck,
  Signal,
  Smartphone,
  Sparkles,
  Square,
  Target,
  UserRound,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react'
import { YouthAvatar, InterviewerAvatar } from '../../../components/Avatars'
import { Breadcrumb, WorkspaceFrame } from '../../../App'
import { navigation, type Destination } from '../../../components/Icons'
import { ThemeSwitcher } from '../../../components/ThemeSwitcher'
import {
  CoachFeedback,
  LiveDialogs,
  PhaseGuide,
  ExpressionCheck,
  Timer,
  Turn,
  useLiveController,
} from '../../../pages/Live'
import {
  AdvancedChoices,
  Interaction,
  PositionChoices,
  QuestionChoices,
  StrategyChoices,
} from '../../../pages/Setup'
import { useHomeModel, useSetupController } from '../../headless'
import type {
  ThemeHomeProps,
  ThemeLiveProps,
  ThemePackage,
  ThemeRuntimeContext,
  ThemeSetupProps,
} from '../../types'
import './theme.css'

const railDestinations: readonly { id: Destination; label: string }[] = [
  { id: 'home', label: '会议' },
  { id: 'practice', label: '专项' },
  { id: 'knowledge', label: '知识' },
  { id: 'records', label: '回顾' },
  { id: 'growth', label: '成长' },
]

function CloudMeetingShell({ ctx }: { ctx: ThemeRuntimeContext }) {
  const rail = (
    <aside className="cm-rail no-print" aria-label="主导航">
      <button
        type="button"
        className="cm-rail-avatar"
        title={`个人档案 · ${ctx.profile.name}`}
        aria-label={`个人档案，${ctx.profile.name}`}
        aria-current={ctx.page === 'profile' ? 'page' : undefined}
        onClick={() => ctx.navigate('profile')}
      >
        <YouthAvatar />
        {ctx.session && <i className="cm-avatar-live" aria-hidden="true" />}
      </button>
      <nav className="cm-rail-nav" aria-label="会议工作台导航">
        {railDestinations.map(({ id, label }) => {
          const Icon = id === 'home' ? Video : navigation[id].icon
          const active =
            ctx.page === id ||
            (id === 'home' && (ctx.page === 'simulation' || ctx.page === 'coaching')) ||
            (id === 'records' && ctx.page === 'report')
          return (
            <button
              type="button"
              key={id}
              className={`cm-rail-item ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => ctx.navigate(id)}
            >
              <Icon className="icon" />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>
      <div className="cm-rail-foot">
        <button
          type="button"
          className={`cm-rail-icon ${ctx.page === 'settings' ? 'active' : ''}`}
          title="系统设置"
          aria-label="系统设置"
          aria-current={ctx.page === 'settings' ? 'page' : undefined}
          onClick={() => ctx.navigate('settings')}
        >
          <Settings className="icon" />
        </button>
        <ThemeSwitcher variant="rail" />
        {!ctx.small && (
          <button
            type="button"
            className="cm-rail-icon"
            title={ctx.preview ? '切回桌面版视图' : '切换手机版预览'}
            aria-label={ctx.preview ? '切回桌面版视图' : '切换手机版预览'}
            onClick={ctx.togglePreview}
          >
            {ctx.preview ? <Monitor className="icon" /> : <Smartphone className="icon" />}
          </button>
        )}
      </div>
    </aside>
  )

  const header =
    ctx.page === 'home' ? null : (
      <header className="topbar cm-sub-topbar no-print">
        <div className="topbar-left">
          <Breadcrumb ctx={ctx} />
        </div>
        <div className="topbar-right">
          {ctx.session && (
            <button type="button" className="btn btn-sm btn-primary" onClick={ctx.resumeLive}>
              <Video className="icon" />
              返回面试间
            </button>
          )}
        </div>
      </header>
    )

  return (
    <WorkspaceFrame
      ctx={ctx}
      className={ctx.live ? 'cm-shell cm-shell-live' : ctx.page === 'home' ? 'cm-shell cm-shell-home' : 'cm-shell'}
      sidebar={rail}
      header={header}
      hideFloatingSwitcher
    />
  )
}

function EmptyCupArt() {
  return (
    <svg className="cm-empty-cup" viewBox="0 0 120 110" fill="none" aria-hidden="true">
      <path
        d="M46 28c0-6 5-7 5-13M60 25c0-6 5-7 5-13M74 28c0-6 5-7 5-13"
        stroke="#d7dde6"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <rect x="28" y="38" width="56" height="44" rx="14" fill="#eef2f7" stroke="#dfe5ee" strokeWidth="2" />
      <path
        d="M84 48h8a9 9 0 0 1 0 18h-8"
        stroke="#dfe5ee"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <ellipse cx="56" cy="40" rx="26" ry="5" fill="#f7f9fc" />
      <ellipse cx="58" cy="90" rx="34" ry="5" fill="#edf1f6" />
    </svg>
  )
}

const lobbyTiles = [
  { id: 'simulation', label: '完整模拟', desc: '双人视频面试', icon: Plus },
  { id: 'coaching', label: '实时指导', desc: '逐轮教练反馈', icon: Zap },
  { id: 'practice', label: '专项练习', desc: '单点强化训练', icon: Target },
  { id: 'knowledge', label: '知识中心', desc: '岗位核心题库', icon: BookOpen },
] as const

function CloudMeetingHome(props: ThemeHomeProps) {
  const { meta, profile, dashboard, session, navigate, onResume, onReport, onPractice } = props
  const { weak, bio, stats, recent } = useHomeModel(props)
  const now = new Date()
  const dateHeading = `${now.getMonth() + 1}月${now.getDate()}日`
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(now)

  return (
    <div className="cm-lobby">
      <div className="cm-lobby-main">
        <section className="cm-lobby-left" aria-label="快捷入口">
          <div className="cm-tile-grid">
            {lobbyTiles.map(({ id, label, desc, icon: Icon }) => (
              <button
                type="button"
                key={id}
                className="cm-action-tile"
                onClick={() => navigate(id)}
                title={desc}
              >
                <span className="cm-action-squircle">
                  <Icon size={28} strokeWidth={2.2} />
                </span>
                <strong>{label}</strong>
                <small>{desc}</small>
              </button>
            ))}
          </div>
          {session && (
            <button type="button" className="cm-active-meeting" onClick={onResume}>
              <span className="status-dot" />
              <span>
                <strong>正在进行的面试</strong>
                <small>
                  {meta.positions[session.config.positionId]?.shortName} ·{' '}
                  {navigation[session.config.mode].name}
                </small>
              </span>
              <span className="cm-join-pill">返回面试</span>
            </button>
          )}
        </section>

        <section className="cm-lobby-right" aria-label="面试日程与记录">
          <div className="cm-date-head">
            <div>
              <h1>{dateHeading}</h1>
              <p>
                {weekday} · {profile.name}
                {bio ? ` · ${bio}` : ''}
              </p>
            </div>
            <button type="button" className="cm-all-btn" onClick={() => navigate('records')}>
              全部记录
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="cm-mini-stats" aria-label="训练统计">
            {stats.map(([label, value]) => (
              <div key={label}>
                <span>{label}</span>
                <strong className="tabular">{dashboard ? value : '—'}</strong>
              </div>
            ))}
          </div>

          <div className="cm-schedule-body">
            {recent.length > 0 ? (
              <div className="cm-meeting-list">
                {recent.slice(0, 4).map((report) => (
                  <button
                    type="button"
                    key={report.id}
                    className="cm-meeting-row"
                    onClick={() => onReport(report.id)}
                  >
                    <div className="cm-meeting-row-main">
                      <strong>{report.positionName}</strong>
                      <small>
                        {navigation[report.config.mode].name} ·{' '}
                        {new Date(report.date).toLocaleString('zh-CN', {
                          month: 'numeric',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </small>
                    </div>
                    <span className="cm-meeting-score tabular">
                      <strong>{report.overallScore}</strong> 分
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="cm-empty-schedule">
                <EmptyCupArt />
                <p>{dashboard ? '暂无面试记录' : '正在加载会议记录…'}</p>
                <small>点击「完整模拟」或「实时指导」即可开启视频面试间</small>
              </div>
            )}

            {weak && (
              <div className="cm-weak-bar">
                <div>
                  <span className="cm-weak-tag">薄弱项复盘</span>
                  <strong>{weak.title}</strong>
                  <small>
                    {meta.positions[weak.positionId]?.shortName} · 上次 {weak.score} 分
                  </small>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onPractice(weak.positionId, weak.questionId)}
                >
                  重练此题
                </button>
              </div>
            )}
          </div>
        </section>
      </div>

      <footer className="cm-lobby-dock" aria-label="快速操作条">
        <button
          type="button"
          className="cm-dock-circle"
          title="查看历史面试记录"
          aria-label="查看历史面试记录"
          onClick={() => navigate('records')}
        >
          <Clock3 size={18} />
        </button>
        <div className="cm-dock-pill">
          <span className="cm-dock-hint">
            {session
              ? `当前有未完成的${navigation[session.config.mode].name}，点击右侧按钮立即返回会议室`
              : '选择岗位与面试官，进入双人视频会议室开始实战演练'}
          </span>
          <button
            type="button"
            className="cm-dock-go"
            title={session ? '返回面试间' : '立即配置完整模拟'}
            aria-label={session ? '返回面试间' : '立即配置完整模拟'}
            onClick={() => (session ? onResume() : navigate('simulation'))}
          >
            <ArrowUp size={17} />
          </button>
        </div>
        <button
          type="button"
          className="cm-dock-resume"
          title="修改个人简历"
          onClick={() => navigate('profile')}
        >
          <YouthAvatar className="cm-dock-avatar" />
          <span>修改简历</span>
        </button>
      </footer>
    </div>
  )
}

function CloudMeetingSetup(props: ThemeSetupProps) {
  const c = useSetupController(props)
  return (
    <div className="page-container wide cm-setup-wrap">
      <header className="cm-setup-head">
        <div>
          <span className="cm-mode-badge">{c.coaching ? '实时指导会议间' : '拟真视频面试间'}</span>
          <h1 className="page-h1">{navigation[props.mode].name}</h1>
          <p className="page-subtitle">
            {c.coaching
              ? '从自我介绍到反问收尾，按完整面试流程练习。计分环节可查看教练反馈并重答。'
              : '进入双人视频画面模拟真实远程面试，默认隐藏聊天侧栏，结束后统一生成多维评估报告。'}
          </p>
        </div>
      </header>
      <div className="cm-setup-grid">
        <section className="card setup-options cm-setup-card">
          <PositionChoices controller={c} />
          <Interaction value={c.interaction} onSelect={c.setInteraction} />
          <QuestionChoices controller={c} />
          <StrategyChoices controller={c} />
          <AdvancedChoices controller={c} includeStrategy={false} />
        </section>
        <aside className="card cm-setup-aside">
          <div className="cm-aside-title">
            <h2>会议室参数</h2>
            <span>{c.position.shortName}</span>
          </div>
          <dl className="cm-summary-list">
            <dt>面试岗位</dt><dd>{c.position.name}</dd>
            <dt>交互方式</dt><dd>{c.interaction === 'immersive' ? '沉浸模式（纯语音）' : '标准模式（语音 + 文字）'}</dd>
            <dt>出题模式</dt><dd>{c.questionMode === 'ai' ? '生成式面试' : '标准题库'}</dd>
            {c.questionMode === 'ai' && c.focusTopic.trim() && <><dt>聚焦主题</dt><dd>{c.focusTopic.trim()}</dd></>}
            <dt>面试官</dt><dd>{c.interviewer?.name ?? 'AI 面试官'}</dd>
            <dt>追问节奏</dt><dd>{c.strategy?.name ?? '自适应'}</dd>
          </dl>
          <div className="cm-weights-box" aria-label="岗位能力权重">
            {c.position.competencies.map((item) => (
              <div className="meter-row" key={item.id}>
                <div className="meter-head">
                  <span>{item.name}</span>
                  <span className="tabular">{item.weight}%</span>
                </div>
                <div className="meter-track">
                  <div className="meter-fill" style={{ width: `${item.weight}%` }} />
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-lg cm-start-btn"
            disabled={props.busy}
            onClick={c.start}
          >
            <Video className="icon" />
            {props.busy ? '正在进入会议室…' : c.coaching ? '进入实时指导间' : '进入视频面试间'}
          </button>
        </aside>
      </div>
    </div>
  )
}

function useLocalCamera() {
  const [cameraOn, setCameraOn] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const streamRef = useRef<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraOn(false)
  }

  async function toggleCamera() {
    if (cameraOn) {
      stopCamera()
      setCameraError('')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前浏览器环境不支持本地摄像头预览。')
      return
    }
    setCameraError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 540 }, facingMode: 'user' },
        audio: false,
      })
      streamRef.current = stream
      setCameraOn(true)
    } catch {
      setCameraError('无法开启摄像头：请检查浏览器权限或确认未被其他应用占用（画面仅本地显示，不会上传）。')
      stopCamera()
    }
  }

  useEffect(() => {
    const el = videoRef.current
    if (cameraOn && el && streamRef.current) {
      el.srcObject = streamRef.current
      void el.play().catch(() => {
        /* Autoplay may wait for gesture in restricted containers. */
      })
    }
  }, [cameraOn])

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    },
    [],
  )

  return { cameraOn, cameraError, setCameraError, videoRef, toggleCamera, stopCamera }
}

function CloudMeetingLive(props: ThemeLiveProps) {
  return <MeetingRoom key={props.session.id} {...props} />
}

function MeetingRoom(props: ThemeLiveProps) {
  const c = useLiveController(props)
  const {
    session,
    meta,
    settings,
    config,
    current,
    history,
    coach,
    pending,
    effectiveAnalysis,
    pane,
    setPane,
    immersive,
    retaking,
    setRetaking,
    micButton,
    draft,
    setDraft,
    codeOpen,
    setCodeOpen,
    code,
    setCode,
    busy,
    error,
    setError,
    generating,
    timedOut,
    setTimedOut,
    setRetry,
    audio,
    recording,
    input,
    transcript,
    question,
    feedback,
    captions,
    answer,
    oversized,
    locked,
    dirty,
    phase,
    closing,
    asking,
    openEndModal,
    isRandom, confirmLabel,
    submit,
    requestLeave,
    revise,
    dictate,
    captureAnswer,
    discardRevision,
    micLabel,
    micStatus,
    progress,
    reading,
    status,
    coachStatus,
    coachDot,
    micDisabled,
    reviewing,
    liveCaption,
    interviewerName,
    positionName,
    candidateName,
  } = c

  const { cameraOn, cameraError, setCameraError, videoRef, toggleCamera, stopCamera } = useLocalCamera()
  const [viewMode, setViewMode] = useState<'grid' | 'speaker'>('grid')
  const [sidebarOpen, setSidebarOpen] = useState(() => coach && !document.body.classList.contains('mobile-preview-host') && window.innerWidth > 840)
  const [bottomChatOpen, setBottomChatOpen] = useState(false)
  const [bottomHistoryOpen, setBottomHistoryOpen] = useState(false)
  const prevPending = useRef(false)
  useEffect(() => {
    if (coach && pending && !prevPending.current) {
      setPane('coach')
      setSidebarOpen(true)
    }
    prevPending.current = Boolean(pending)
  }, [coach, pending, setPane])
  const [captionsOn, setCaptionsOn] = useState<boolean>(true)
  useEffect(() => {
    if (!recording || immersive) return
    if (coach) {
      setPane('chat')
      setSidebarOpen(true)
    } else {
      setBottomChatOpen(true)
    }
  }, [recording, immersive, coach, setPane])
  const [activePopover, setActivePopover] = useState<'info' | 'members' | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const roomRef = useRef<HTMLElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!activePopover) return
    function outside(event: PointerEvent) {
      const target = event.target
      if (target instanceof Element && !popoverRef.current?.contains(target) && !target.closest('[data-popover-trigger]')) {
        setActivePopover(null)
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setActivePopover(null)
        roomRef.current?.querySelector<HTMLButtonElement>(`[data-popover-trigger="${activePopover}"]`)?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [activePopover])

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  if (!current || session.status !== 'in_progress') return null

  const interviewerActive = audio.speaking || Boolean(busy) || generating
  const showSidePanel = coach && sidebarOpen
  const chatOpen = coach ? sidebarOpen && pane === 'chat' : bottomChatOpen
  const composerVisible = !closing && !immersive && chatOpen
  const quickSend = !immersive && !composerVisible && dirty && !closing
  const randomNext = isRandom && <button type="button" className="btn btn-primary" disabled={locked || Boolean(pending && dirty)}
    onClick={() => void submit('next-random')}>随机下一道</button>
  const stageAction = quickSend || (isRandom && !showSidePanel)

  function handleToggleFullscreen() {
    const node = roomRef.current
    if (!node) return
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {})
    } else {
      void node.requestFullscreen?.().catch(() => {})
    }
  }

  const voiceLabel = immersive && audio.mic === 'listening' ? '说完提交'
    : recording ? micLabel : immersive ? '语音回答' : '麦克风'

  function handleMicClick() {
    if (!settings.asr.enabled) {
      setError(immersive ? '请在系统设置中启用语音识别。' : '语音识别未开启，可点击「聊天」输入回答。')
      return
    }
    if (immersive) captureAnswer()
    else dictate()
  }

  function togglePane(target: 'chat' | 'coach') {
    const opening = !sidebarOpen || pane !== target
    setSidebarOpen(opening)
    setPane(target)
    if (opening && target === 'chat' && !immersive && !recording) {
      window.requestAnimationFrame(() => input.current?.focus())
    }
  }

  function handleChatToggle() {
    if (coach) return togglePane('chat')
    setBottomChatOpen(!bottomChatOpen)
    if (!bottomChatOpen && !immersive && !recording && !closing) {
      window.requestAnimationFrame(() => input.current?.focus())
    }
  }

  function handleRevise() {
    setSidebarOpen(true)
    revise()
  }

  const strategyName = meta.strategies.find((item) => item.id === config.strategyId)?.name
  const candidateLevel = meta.candidates.find((item) => item.id === config.candidateId)?.name

  const chatLog = <>
    {history.map((turn, i) => (
      <Fragment key={i}>
        <Turn label={interviewerName} text={turn.question} />
        <Turn
          user
          label={closing && i === history.length - 1 ? '我的提问' : candidateName}
          text={turn.answer}
        />
      </Fragment>
    ))}
    <div className="turn-block" key={history.length} ref={question}>
      <div className="turn-speaker">
        <MessageSquare size={13} />
        {current.followUp ? `${interviewerName} · 追问` : interviewerName}
      </div>
      <div className="turn-text">{current.question}</div>
    </div>
    {pending && <Turn user label={candidateName} text={pending} />}
  </>

  const composerForm = !closing && !immersive && (
    <form
      className="cm-composer"
      onSubmit={(event) => {
        event.preventDefault()
        void submit('answer')
      }}
    >
      <textarea
        ref={input}
        className="cm-composer-input"
        value={draft}
        readOnly={locked || generating}
        aria-label="我的回答"
        placeholder={
          pending
            ? '修改并重新提交本轮回答…'
            : asking
              ? '输入你想反问面试官的问题…'
              : phase === 'intro'
                ? '介绍一下你自己和你参与过的项目…'
                : '输入回答（Enter 发送，Shift + Enter 换行），或点击麦克风语音输入…'
        }
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return
          event.preventDefault()
          if (!event.repeat) void submit('answer')
        }}
        onChange={(event) => setDraft(event.target.value)}
      />
      {codeOpen && (
        <textarea
          className="cm-composer-code"
          value={code}
          readOnly={locked || generating}
          aria-label="附带代码"
          placeholder="补充伪代码或架构要点…"
          onChange={(event) => setCode(event.target.value)}
        />
      )}
      {answer.length > 5500 && (
        <div className={oversized ? 'live-limit live-danger' : 'live-limit'} role="status">
          {answer.length} / 6000{oversized && '，请精简回答后再提交'}
        </div>
      )}
      <div className="cm-composer-foot">
        <div className="cm-composer-tools">
          {settings.asr.enabled && (
            <button
              type="button"
              className={`btn btn-sm ${recording ? 'is-live' : 'btn-ghost'}`}
              disabled={micDisabled}
              onClick={handleMicClick}
            >
              {recording ? <Square size={13} /> : <Mic size={13} />}
              {voiceLabel}
            </button>
          )}
          {coach && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-expanded={codeOpen}
              disabled={locked}
              onClick={() => setCodeOpen((open) => !open)}
            >
              <Code2 size={14} />
              {codeOpen ? '收起代码' : code ? '已附代码' : '附带代码'}
            </button>
          )}
        </div>
        <button
          type="submit"
          className="btn btn-sm btn-primary"
          disabled={generating || locked || !dirty || oversized}
        >
          <ArrowUp size={14} />
          {busy === 'answer' ? '提交中…' : pending ? '重新评估' : asking ? '提问' : '发送回答'}
        </button>
      </div>
    </form>
  )

  return (
    <section
      ref={roomRef}
      className="cm-room"
      aria-label={coach ? '实时指导视频会议室' : '完整模拟视频会议室'}
    >
      <LiveDialogs c={c} stopCamera={stopCamera} />
      <header className="cm-room-top">
        <div className="cm-room-top-left">
          <button
            type="button"
            className="cm-top-btn"
            disabled={Boolean(busy)}
            onClick={requestLeave}
            title="返回工作台"
            aria-label="返回工作台"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className={`cm-top-btn cm-info-btn ${activePopover === 'info' ? 'active' : ''}`}
            aria-label="会议详情"
            data-popover-trigger="info"
            aria-expanded={activePopover === 'info'}
            onClick={() => setActivePopover((p) => (p === 'info' ? null : 'info'))}
          >
            <ShieldCheck size={15} className="cm-shield" />
            <span>会议详情</span>
            <strong className="cm-room-topic">
              {positionName} · {coach ? '实时指导' : '完整模拟'}
            </strong>
          </button>
          <Timer startedAt={session.startedAt} className="cm-room-timer tabular" />
          <span
            className={`cm-signal ${error ? 'is-err' : busy || generating ? 'is-busy' : 'is-ok'}`}
            title={status}
            role="status"
          >
            <Signal size={14} />
            <span className="cm-signal-text">{status}</span>
          </span>
          {config.questionMode === 'ai' && config.focusTopic && (
            <span className="cm-focus-chip" title={config.focusTopic}>
              聚焦 · {config.focusTopic}
            </span>
          )}
        </div>

        <div className="cm-room-top-right">
          <button
            type="button"
            className="cm-top-btn"
            onClick={() => setViewMode((m) => (m === 'grid' ? 'speaker' : 'grid'))}
            title="切换宫格与演讲者视图"
          >
            <LayoutGrid size={14} />
            <span>{viewMode === 'grid' ? '宫格布局' : '演讲者视图'}</span>
          </button>
          {settings.tts.enabled && (
            <button
              type="button"
              className="cm-top-btn"
              disabled={locked || Boolean(pending)}
              title={reading}
              aria-label={reading}
              onClick={audio.speaking ? audio.silence : audio.speak}
            >
              {audio.speaking ? <VolumeX size={14} /> : <Volume2 size={14} />}
              <span>{audio.speaking ? '停止播报' : '播报题目'}</span>
            </button>
          )}
          <button
            type="button"
            className="cm-top-btn cm-fullscreen-btn"
            title={fullscreen ? '退出全屏' : '全屏'}
            aria-label={fullscreen ? '退出全屏' : '全屏'}
            onClick={handleToggleFullscreen}
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <ThemeSwitcher variant="topbar" />
        </div>
      </header>

      {/* Info / Members floating popovers */}
      {activePopover === 'info' && (
        <div ref={popoverRef} className="cm-popover cm-popover-info" role="dialog" aria-label="会议详情">
          <div className="cm-popover-head">
            <strong>
              {meta.positions[config.positionId]?.name ?? positionName}
            </strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              onClick={() => setActivePopover(null)}
            >
              <X size={14} />
            </button>
          </div>
          <dl className="cm-info-list">
            <div>
              <dt>会议模式</dt>
              <dd>
                {coach ? '实时指导（逐轮评分）' : '完整模拟'} · {immersive ? '纯语音沉浸' : '语音 + 文字'}
              </dd>
            </div>
            <div>
              <dt>当前进度</dt>
              <dd>{progress}</dd>
            </div>
            <div>
              <dt>面试官</dt>
              <dd>{interviewerName}</dd>
            </div>
            {candidateLevel && (
              <div>
                <dt>候选人级别</dt>
                <dd>{candidateLevel}</dd>
              </div>
            )}
            {strategyName && (
              <div>
                <dt>追问策略</dt>
                <dd>{strategyName}</dd>
              </div>
            )}
            {config.questionMode === 'ai' && config.focusTopic && (
              <div>
                <dt>聚焦主题</dt>
                <dd>{config.focusTopic}</dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {activePopover === 'members' && (
        <div ref={popoverRef} className="cm-popover cm-popover-members" role="dialog" aria-label="参会成员">
          <div className="cm-popover-head">
            <strong>参会成员 (2)</strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              onClick={() => setActivePopover(null)}
            >
              <X size={14} />
            </button>
          </div>
          <ul className="cm-member-list">
            <li>
              <span className="cm-member-dot is-interviewer"><InterviewerAvatar /></span>
              <div>
                <strong>{interviewerName}</strong>
                <small>{audio.speaking ? '正在提问' : busy ? '正在思考' : '主持人 · 面试官'}</small>
              </div>
              {audio.speaking ? <Mic size={14} className="cm-mic-live" /> : <Mic size={14} />}
            </li>
            <li>
              <span className="cm-member-dot is-self"><YouthAvatar /></span>
              <div>
                <strong>{candidateName}（我）</strong>
                <small>{recording ? '正在发言' : cameraOn ? '本地视频已开启' : '候选人'}</small>
              </div>
              {recording ? <Mic size={14} className="cm-mic-live" /> : <MicOff size={14} />}
            </li>
          </ul>
        </div>
      )}

      {/* Alerts */}
      {generating && timedOut && (
        <div className="cm-room-alert" role="alert">
          <span>暂时无法获取新问题。</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setTimedOut(false)
              setRetry((n) => n + 1)
            }}
          >
            重试
          </button>
        </div>
      )}
      {(error || cameraError) && (
        <div className="cm-room-alert" role="alert">
          <span>{error || cameraError}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭提示"
            onClick={() => {
              setError('')
              setCameraError('')
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Center Stage + Optional Collapsible Side Panel */}
      <div className={`cm-room-body ${showSidePanel ? 'has-side' : ''}`}>
        <div className="cm-stage-wrap">
          <div className={`cm-stage is-${viewMode}`}>
            {/* Interviewer Tile (Left in grid, Main in speaker) */}
            <div className={`cm-tile cm-tile-interviewer ${interviewerActive ? 'is-speaking' : ''}`}>
              <div className="cm-interviewer-center">
                <div className={`cm-avatar-ring ${interviewerActive ? 'is-active' : ''}`}>
                  <div className="cm-interviewer-avatar"><InterviewerAvatar /></div>
                </div>
                <div className="cm-interviewer-status" role="status">
                  {generating
                    ? '正在结合你的回答组织问题…'
                    : busy === 'finish'
                      ? '正在生成评估报告…'
                      : busy === 'answer' && coach
                        ? 'AI 教练正在评分与诊断…'
                        : busy
                          ? '面试官正在思考…'
                          : audio.speaking
                            ? '正在语音提问…'
                            : closing
                              ? '本场面试已结束'
                              : `${progress}`}
                </div>
              </div>
              <div className="cm-nameplate">
                {audio.speaking ? (
                  <Mic size={12} className="cm-mic-live" />
                ) : (
                  <AudioLines size={12} className="cm-mic-muted" />
                )}
                <span>{interviewerName}</span>
              </div>
            </div>

            {/* Candidate Tile (Right in grid, PiP in speaker) */}
            <div className={`cm-tile cm-tile-self ${cameraOn ? 'has-video' : ''} ${recording ? 'is-speaking' : ''}`}>
              {cameraOn ? (
                <video
                  ref={videoRef}
                  className="cm-self-video"
                  autoPlay
                  playsInline
                  muted
                  aria-label="本地摄像头预览"
                />
              ) : (
                <div className="cm-self-placeholder">
                  <div className={`cm-self-avatar ${recording ? 'is-active' : ''}`}>
                    <YouthAvatar />
                  </div>
                  {recording && (
                    <div className="cm-mini-wave" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </div>
                  )}
                  <span className="cm-self-hint">
                    {recording ? micStatus : '摄像头已关闭（纯本地预览，不上传视频）'}
                  </span>
                </div>
              )}
              <div className="cm-nameplate">
                <span className="cm-role-badge" aria-hidden="true">
                  <UserRound size={11} />
                </span>
                {recording ? (
                  <Mic size={12} className="cm-mic-live" />
                ) : (
                  <MicOff size={12} className="cm-mic-muted" />
                )}
                <span>{candidateName}</span>
              </div>
            </div>
          </div>

          {/* Captions + Stage Action Overlay */}
          {(stageAction || captionsOn || asking || closing || retaking || (reviewing && !sidebarOpen)) && (
            <div className="cm-stage-overlay">
              {captionsOn && (
                <div
                  className="cm-caption-card"
                  ref={captions}
                  tabIndex={0}
                  role="region"
                  aria-label="当前题目与实时字幕"
                >
                  <div className="cm-caption-line">
                    <span className="cm-caption-who">
                      {current.followUp ? '面试官追问' : '面试官'} · {progress}
                    </span>
                    <p>{current.question}</p>
                  </div>
                  {!closing && (liveCaption || recording) && (
                    <div className="cm-caption-line is-user">
                      <span className="cm-caption-who">{asking ? '我的提问' : '我的回答'}</span>
                      <p>{liveCaption || '正在转写你的语音…'}</p>
                    </div>
                  )}
                </div>
              )}

              {(stageAction || asking || closing || (immersive && !closing && !reviewing && retaking) || (reviewing && effectiveAnalysis && !sidebarOpen)) && (
                <div className="cm-stage-actions">
                  {!showSidePanel && randomNext}
                  {quickSend && <button className="btn btn-primary" disabled={locked || oversized || generating} onClick={() => void submit('answer')}>{pending ? '重新评估' : '发送回答'}</button>}
                  {asking && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={locked || dirty}
                      onClick={() => void submit('answer', '暂时没有问题')}
                    >
                      暂时没有问题
                    </button>
                  )}
                  {closing && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={locked}
                      onClick={() => void submit('finish')}
                    >
                      {busy ? '正在生成报告…' : '查看面试报告'}
                      <ArrowRight size={15} />
                    </button>
                  )}
                  {immersive && retaking && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={locked}
                      onClick={() => {
                        setDraft('')
                        setRetaking(false)
                        setPane('coach')
                        setSidebarOpen(true)
                        audio.silence()
                        setError('')
                      }}
                    >
                      保留上次回答
                    </button>
                  )}
                  {reviewing && effectiveAnalysis && !sidebarOpen && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setPane('coach')
                        setSidebarOpen(true)
                      }}
                    >
                      本轮评估 {effectiveAnalysis.totalScore} 分 · 查看教练诊断
                      <ArrowRight size={14} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {!coach && bottomChatOpen && (
            <div className="cm-bottom-chat">
              <div className="cm-bottom-chat-head">
                <span className="cm-bottom-chat-title"><MessageSquare size={14} />聊天</span>
                <div className="cm-bottom-chat-actions">
                  {!immersive && !closing && history.length > 0 && (
                    <button type="button" className="btn btn-sm btn-ghost" aria-expanded={bottomHistoryOpen}
                      onClick={() => setBottomHistoryOpen(open => !open)}>
                      {bottomHistoryOpen ? '收起记录' : '问答记录 (' + history.length + ')'}
                    </button>
                  )}
                  <button type="button" className="icon-btn" aria-label="收起聊天" onClick={() => setBottomChatOpen(false)}>
                    <X size={15} />
                  </button>
                </div>
              </div>
              {(immersive || closing || bottomHistoryOpen) && (
                <div className="live-log cm-bottom-chat-log" ref={transcript} role="log" aria-label="问答记录" tabIndex={0}>
                  {chatLog}
                </div>
              )}
              {immersive && !closing && <div className="cm-immersive-note">点击底部「语音回答」开始录音，再点「说完提交」。</div>}
              {composerForm}
            </div>
          )}
        </div>

        {/* Collapsible Right Drawer */}
        {showSidePanel && (
          <aside className="cm-side-panel" aria-label="实时指导与聊天记录">
            <div className="cm-side-head">
                <div className="segmented cm-side-tabs" role="tablist" aria-label="侧栏视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pane === 'coach'}
                    className={`seg-btn ${pane === 'coach' ? 'selected' : ''}`}
                    onClick={() => setPane('coach')}
                  >
                    <Sparkles size={13} />
                    AI 教练
                    {effectiveAnalysis ? ` ${effectiveAnalysis.totalScore}分` : ''}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pane === 'chat'}
                    className={`seg-btn ${pane === 'chat' ? 'selected' : ''}`}
                    onClick={() => setPane('chat')}
                  >
                    <MessageSquare size={13} />
                    聊天 ({history.length + 1})
                  </button>
                </div>
              <button
                type="button"
                className="icon-btn"
                title="收起侧栏"
                aria-label="收起侧栏"
                onClick={() => setSidebarOpen(false)}
              >
                <X size={15} />
              </button>
            </div>

            {pane === 'coach' ? (
              <div className="cm-side-coach">
                <div className="cm-coach-status-bar">
                  <span className="pill tabular">
                    <span className={`status-dot ${coachDot}`} />
                    {coachStatus}
                  </span>
                  <span className="cm-coach-progress">{progress}</span>
                </div>
                {pending && dirty && (
                  <div className="coach-revision-live">
                    新回答 {answer.length} 字 ·{' '}
                    {busy === 'answer'
                      ? '正在重新评估，下方为上次结果。'
                      : immersive
                        ? '提交语音后重新评估，下方为上次结果。'
                        : '按 Enter 重新评估，下方为上次结果。'}
                  </div>
                )}
                <div className="live-feedback cm-side-scroll" ref={feedback} tabIndex={0}>
                  {phase && phase !== 'interview' ? <PhaseGuide phase={phase} /> : effectiveAnalysis ? (
                    <CoachFeedback analysis={effectiveAnalysis} key={session.version} />
                  ) : busy === 'answer' ? (
                    <div className="empty-state" role="status">
                      正在核对回答要点，生成五维评分…
                    </div>
                  ) : (
                    <ExpressionCheck answer={answer} current={current} />
                  )}
                </div>
                {isRandom && !pending && <div className="cm-side-actions">{randomNext}</div>}
                {pending && (
                  <div className="live-actions cm-side-actions">
                    <button type="button" className="btn" disabled={locked} onClick={handleRevise}>
                      <Pencil size={14} />
                      {immersive ? '重新语音作答本轮' : '修改本轮回答并重测'}
                    </button>
                    {isRandom ? <>{randomNext}<button className="btn" disabled={locked} onClick={openEndModal}>结束会议</button></> : (
                      <button className="btn btn-primary" disabled={locked || dirty} onClick={() => void submit('confirm-round')}>
                        {busy ? status : confirmLabel}<ArrowRight size={14} />
                      </button>
                    )}
                    {dirty && !immersive && (
                      <button
                        type="button"
                        disabled={locked}
                        className="btn btn-sm btn-ghost"
                        onClick={discardRevision}
                      >
                        放弃未提交的修改
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="cm-side-chat">
                <div
                  className="live-log cm-side-scroll"
                  ref={transcript}
                  role="log"
                  aria-label="问答记录"
                  tabIndex={0}
                >
                  {chatLog}
                </div>
                {isRandom && !pending && <div className="cm-side-actions">{randomNext}</div>}
                <div className="cm-side-composer">
                  {immersive ? (
                    <div className="cm-immersive-note">
                      点击底部「语音回答」开始录音，再点「说完提交」。
                    </div>
                  ) : (
                    composerForm
                  )}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Classic Video Meeting Control Bar */}
      <footer className="cm-room-bar" aria-label="会议控制栏">
        <div className="cm-bar-left">
          <span className="cm-bar-stage">{progress}</span>
        </div>

        <div className="cm-bar-center">
          <button
            type="button"
            ref={micButton}
            className={`cm-ctrl-btn ${recording ? 'is-live' : ''}`}
            disabled={
              closing ||
              (reviewing && immersive) ||
              micDisabled ||
              (immersive && audio.mic === 'processing')
            }
            onClick={handleMicClick}
            title={settings.asr.enabled ? voiceLabel : '语音识别未开启'}
          >
            {recording ? <Square size={20} /> : settings.asr.enabled ? <Mic size={20} /> : <MicOff size={20} />}
            <span>{voiceLabel}</span>
          </button>

          <button
            type="button"
            className={`cm-ctrl-btn ${cameraOn ? 'is-on' : ''}`}
            onClick={() => void toggleCamera()}
            title="本地摄像头预览（不上传视频）"
          >
            {cameraOn ? <Video size={20} /> : <VideoOff size={20} />}
            <span>{cameraOn ? '停止视频' : '开启视频'}</span>
          </button>

          <button type="button" className={`cm-ctrl-btn ${chatOpen ? 'is-on' : ''}`}
            aria-expanded={chatOpen} onClick={handleChatToggle}
            title={immersive ? '聊天记录' : '聊天与文字输入'}>
            <MessageSquare size={20} /><span>聊天</span>
          </button>
          {coach && <button type="button" className={`cm-ctrl-btn ${sidebarOpen && pane === 'coach' ? 'is-on' : ''}`}
            aria-expanded={sidebarOpen && pane === 'coach'} onClick={() => togglePane('coach')}>
            <Sparkles size={20} /><span>AI 教练</span>
            {effectiveAnalysis && (!sidebarOpen || pane !== 'coach') && (
              <i className="cm-ctrl-badge">{effectiveAnalysis.totalScore}</i>
            )}
          </button>}

          <button
            type="button"
            className={`cm-ctrl-btn ${captionsOn ? 'is-on' : ''}`}
            onClick={() => setCaptionsOn((on) => !on)}
            title="开启或关闭底部字幕"
          >
            <Captions size={20} />
            <span>字幕</span>
          </button>

          <button
            type="button"
            className={`cm-ctrl-btn ${activePopover === 'members' ? 'is-on' : ''}`}
            data-popover-trigger="members"
            aria-expanded={activePopover === 'members'}
            onClick={() => setActivePopover((p) => (p === 'members' ? null : 'members'))}
          >
            <Users size={20} />
            <span>成员(2)</span>
          </button>

          {settings.tts.enabled && !pending && (
            <button
              type="button"
              className={`cm-ctrl-btn ${audio.speaking ? 'is-on' : ''}`}
              disabled={locked}
              onClick={audio.speaking ? audio.silence : audio.speak}
              title={reading}
            >
              {audio.speaking ? <VolumeX size={20} /> : <Volume2 size={20} />}
              <span>{audio.speaking ? '停止朗读' : '重播题目'}</span>
            </button>
          )}
        </div>

        <div className="cm-bar-right">
          <button type="button" className="cm-end-btn" disabled={Boolean(busy)}
            title={closing ? '生成评估报告' : '保留进度，返回首页'}
            onClick={() => {
              if (closing) {
                stopCamera()
                void submit('finish')
              } else requestLeave()
            }}>
            <PhoneOff size={15} />
            <span>{closing ? '查看报告' : '离开会议'}</span>
          </button>
          <button type="button" className="cm-force-end-btn" disabled={Boolean(busy)}
            title="结束会议" aria-label="结束会议" onClick={openEndModal}>
            <Power size={16} />
          </button>
        </div>
      </footer>
    </section>
  )
}

export default {
  id: 'cloud-meeting',
  Shell: CloudMeetingShell,
  pages: {
    Home: CloudMeetingHome,
    Setup: CloudMeetingSetup,
    Live: CloudMeetingLive,
  },
} satisfies ThemePackage
