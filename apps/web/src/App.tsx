import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Menu, Monitor, Smartphone, X } from 'lucide-react'
import type {
  CreateInterviewInput,
  Dashboard,
  InterviewSessionDto,
  Meta,
  PublicSettingsView,
  UserProfile,
} from '@interviewlab/shared'
import { BrandMark, navigation, type Destination } from './components/Icons'
import { api, refreshMeta } from './lib/api'
import { useProMode, setProMode } from './lib/preferences'
import { setDebug } from './lib/debug'
import { DebugOverlay } from './components/DebugOverlay'
import { ThemeSwitcher } from './components/ThemeSwitcher'
import { Home as DefaultHome } from './pages/Home'
import { Profile, Setup as DefaultSetup } from './pages/Setup'
import { KnowledgeCenter, Practice, practiceOptions, type PracticeId } from './pages/Training'
import { Live as DefaultLive } from './pages/Live'
import { Settings } from './pages/Settings'
import { Reports } from './pages/Reports'

import { consumeReloadNav, setNavSnapshotGetter } from './themes/registry'
import type { PageId as Page, ThemePackage, ThemeRuntimeContext } from './themes/types'

const SimpleMode = lazy(() => import('./pages/SimpleMode'))

export const primaryDestinations = [
  'home',
  'simulation',
  'coaching',
  'practice',
  'knowledge',
  'records',
  'growth',
] as const
type Workspace = {
  meta: Meta
  profile: UserProfile
  settings: PublicSettingsView
  dashboard: Dashboard | null
}
const mobileQuery = window.matchMedia('(max-width:768px), (pointer:coarse) and (max-width:900px)')
const sessionKey = 'interviewlab.active'
const message = (error: unknown) => (error instanceof Error ? error.message : '服务暂不可用，请重试。')

function loadWorkspace(): Promise<Workspace> {
  return Promise.all([
    api<Meta>('/meta'),
    api<UserProfile>('/profile'),
    api<PublicSettingsView>('/settings'),
    api<Dashboard>('/dashboard'),
  ]).then(([meta, profile, settings, dashboard]) => ({ meta, profile, settings, dashboard }))
}

export function App({ theme }: { theme: ThemePackage }) {
  const proMode = useProMode()
  const [saved] = useState(consumeReloadNav)
  const Home = theme.pages?.Home ?? DefaultHome
  const Setup = theme.pages?.Setup ?? DefaultSetup
  const LiveView = theme.pages?.Live ?? DefaultLive
  const [data, setData] = useState<Workspace | null>(null)
  const [page, setPage] = useState<Page>(() => {
    if (saved?.page === 'report' && saved.reportId) return 'report'
    return saved && Object.hasOwn(navigation, saved.page) ? saved.page : 'home'
  })
  const [practiceSub, setPracticeSub] = useState<PracticeId | null>(
    saved?.page === 'practice' && saved.practiceSub && Object.hasOwn(practiceOptions, saved.practiceSub)
      ? saved.practiceSub
      : null,
  )
  const [reportId, setReportId] = useState(saved?.reportId ?? '')
  const [session, setSession] = useState<InterviewSessionDto | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const [small, setSmall] = useState(mobileQuery.matches)
  const [preview, setPreview] = useState(false)
  const dashboardVersion = useRef(0)
  const mobile = small || preview
  const live = page === 'live' && session !== null
  const title = page === 'report' ? '评估报告' : page === 'live' ? '面试中' : navigation[page].name

  useEffect(() => {
    let active = true
    const id = sessionStorage.getItem(sessionKey)
    async function initialize() {
      const workspace = await loadWorkspace()
      if (!active) return
      if (id) {
        try {
          const restored = await api<InterviewSessionDto>(`/interviews/${encodeURIComponent(id)}`)
          if (!active) return
          if (restored.status === 'in_progress') {
            setSession(restored)
            if (!saved || saved.page === 'live') setPage('live')
          } else {
            sessionStorage.removeItem(sessionKey)
            if (restored.reportId && (!saved || saved.page === 'live')) {
              setReportId(restored.reportId)
              setPage('report')
            }
          }
        } catch (err) {
          if (!active) return
          setError(`暂时无法恢复上次面试。${message(err)}`)
        }
      }
      setData(workspace)
    }
    initialize().catch((err) => {
      if (active) setError(message(err))
    })
    return () => {
      active = false
    }
  }, [retry, saved])

  useLayoutEffect(() => {
    document.body.classList.toggle('mobile-preview-host', preview && !small)
  }, [preview, small])
  useLayoutEffect(() => {
    document.title = `InterviewLab · ${title}`
    window.scrollTo(0, 0)
  }, [title, reportId, practiceSub])
  useEffect(() => {
    const resize = () => {
      setSmall(mobileQuery.matches)
      setPreview(false)
    }
    mobileQuery.addEventListener('change', resize)
    return () => mobileQuery.removeEventListener('change', resize)
  }, [])
  useLayoutEffect(
    () => setNavSnapshotGetter(() => ({ page, practiceSub, reportId })),
    [page, practiceSub, reportId],
  )

  function navigate(next: Page) {
    setPracticeSub(null)
    setError('')
    setPage(next)
  }
  function openReport(id: string) {
    setReportId(id)
    navigate('report')
  }
  function refreshDashboard(nextProfile?: UserProfile) {
    const request = ++dashboardVersion.current
    setData(
      (previous) => previous && { ...previous, profile: nextProfile ?? previous.profile, dashboard: null },
    )
    api<Dashboard>('/dashboard')
      .then((dashboard) => {
        if (request === dashboardVersion.current)
          setData((previous) => previous && { ...previous, dashboard })
      })
      .catch((err) => {
        if (request === dashboardVersion.current) setError(`工作台更新失败。${message(err)}`)
      })
  }
  function updateSession(next: InterviewSessionDto) {
    if (next.status === 'in_progress') {
      sessionStorage.setItem(sessionKey, next.id)
      setSession(next)
      navigate('live')
      return
    }
    sessionStorage.removeItem(sessionKey)
    setSession(null)
    if (next.reportId) openReport(next.reportId)
    else navigate('records')
    refreshDashboard()
  }
  function exitLive() {
    navigate('home')
  }
  function forceEndLive() {
    sessionStorage.removeItem(sessionKey)
    setSession(null)
    navigate('home')
  }
  async function start(config: CreateInterviewInput) {
    if (
      busy ||
      (session && !window.confirm('已有未完成的面试。开始新面试后，将无法从此处继续上一场。确定开始吗？'))
    )
      return
    setBusy(true)
    setError('')
    try {
      const full = !config.practice || config.practice === 'normal'
      updateSession(await api<InterviewSessionDto>('/interviews', full ? { ...config, flow: 'full' } : config))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  useLayoutEffect(() => {
    setDebug(proMode && !!data?.settings.debug.enabled)
  }, [proMode, data?.settings.debug.enabled])
  if (!data)
    return (
      <main className="workspace-loading">
        <div className="brand-left">
          <span className="brand-mark">
            <BrandMark />
          </span>
          <span className="brand-title">InterviewLab</span>
        </div>
        {error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <button
              className="btn"
              onClick={() => {
                setError('')
                setRetry((value) => value + 1)
              }}
            >
              重新加载
            </button>
          </>
        ) : (
          <span role="status">正在加载工作台…</span>
        )}
      </main>
    )

  const { meta, profile, settings, dashboard } = data
  const trainingProfile = {
    ...profile,
    positionId: dashboard?.topPositionId ?? Object.keys(meta.positions)[0],
  }
  const practice = (positionId: string, questionId: string) =>
    start({
      positionId,
      questionId,
      mode: 'coaching',
      practice: 'topic',
      interaction: 'standard',
      interviewerId: 'coach',
      candidateId: profile.candidateId,
      companyId: profile.companyId,
      projectSummary: profile.projectSummary,
    })
  function renderPage() {
    if (!proMode && (page === 'home' || page === 'simulation' || page === 'coaching')) {
      return <Suspense fallback={<div className="page-container"><div className="empty-state" role="status">正在加载默认模式…</div></div>}>
        <SimpleMode key={page} {...{ meta, dashboard, session, busy, navigate }} profile={trainingProfile}
          initialPreset={page === 'coaching' ? 'coach' : 'full-sim'} onEnablePro={() => setProMode(true)}
          onStart={start} onResume={() => navigate('live')} onReport={openReport} />
      </Suspense>
    }
    if (live && session)
      return (
        <LiveView
          session={session}
          meta={meta}
          settings={settings}
          candidateName={profile.name}
          onChange={updateSession}
          onExit={exitLive}
          onForceEnd={forceEndLive}
        />
      )
    return (
      <>
        {page === 'home' && (
          <Home
            {...{ meta, profile, dashboard, session, navigate }}
            onResume={() => navigate('live')}
            onReport={openReport}
            onPractice={practice}
          />
        )}
        {(page === 'simulation' || page === 'coaching') && (
          <Setup
            key={page}
            refresh={async () => {
              const meta = await refreshMeta()
              setData((previous) => previous && { ...previous, meta })
              refreshDashboard()
            }}
            {...{ meta, busy }}
            profile={trainingProfile}
            mode={page}
            onStart={start}
          />
        )}
        {page === 'practice' && (
          <Practice
            {...{ meta, busy }}
            profile={trainingProfile}
            active={practiceSub}
            onSelect={setPracticeSub}
            onStart={start}
          />
        )}
        {page === 'knowledge' && (
          <KnowledgeCenter meta={meta} profile={trainingProfile} onPractice={practice} />
        )}
        {page === 'profile' && <Profile {...{ profile, meta }} onSave={refreshDashboard} />}
        {page === 'settings' && (
          <Settings
            settings={settings}
            onChange={(next) => setData((previous) => previous && { ...previous, settings: next })}
          />
        )}
        {(page === 'report' || page === 'growth' || page === 'records') && (
          <Reports {...{ page, reportId, meta, dashboard }} onReport={openReport} onPractice={practice} />
        )}
      </>
    )
  }
  const ctx: ThemeRuntimeContext = {
    proMode,
    page,
    title,
    practiceSub,
    live,
    busy,
    error,
    mobile,
    small,
    preview,
    meta,
    profile,
    trainingProfile,
    settings,
    dashboard,
    session,
    navigate,
    setPracticeSub,
    openReport,
    togglePreview: () => setPreview(!preview),
    clearError: () => setError(''),
    refreshDashboard,
    resumeLive: () => navigate('live'),
    renderPage,
  }
  return <theme.Shell ctx={ctx} />
}

type ContextProps = { ctx: ThemeRuntimeContext }

export function Breadcrumb({ ctx }: ContextProps) {
  const { page, practiceSub, navigate, title } = ctx
  return (
    <div className="breadcrumb">
      <button type="button" className="breadcrumb-link" onClick={() => navigate('home')} title="返回工作台">
        InterviewLab
      </button>
      <span>/</span>
      {page === 'practice' && practiceSub ? (
        <>
          <button type="button" className="breadcrumb-link" onClick={() => navigate('practice')}>
            专项练习
          </button>
          <span>/</span>
          <strong>{practiceOptions[practiceSub].title}</strong>
        </>
      ) : (
        <strong>{title}</strong>
      )}
    </div>
  )
}

export function PreviewToggle({ ctx }: ContextProps) {
  const { small, preview } = ctx
  return (
    <div className="topbar-right">
      {!small && (
        <button
          className="icon-btn"
          title={preview ? '切回桌面版视图' : '切换手机版预览'}
          onClick={ctx.togglePreview}
        >
          {preview ? <Monitor className="icon" /> : <Smartphone className="icon" />}
        </button>
      )}
    </div>
  )
}

function navItem(ctx: ThemeRuntimeContext, id: Destination, bottom = false) {
  const { page, session, navigate } = ctx
  const { icon: Icon, name } = navigation[id]
  const selected = id === page || (page === 'report' && id === 'records')
  const label = bottom && id === 'records' ? '记录' : bottom && id === 'knowledge' ? '知识' : name
  return (
    <button
      key={id}
      className={`${bottom ? 'mobile-tab-item' : 'nav-item'} ${selected ? 'active' : ''}`}
      aria-current={selected ? 'page' : undefined}
      onClick={() => navigate(id === session?.config.mode ? 'live' : id)}
    >
      <Icon className="icon" />
      <span>{label}</span>
      {!bottom && id === session?.config.mode && <span className="nav-meta">进行中</span>}
    </button>
  )
}

export function NavigationPanel({
  ctx,
  hidden,
  onClose,
  closeButton,
}: ContextProps & {
  hidden: boolean
  onClose?: () => void
  closeButton?: React.RefObject<HTMLButtonElement | null>
}) {
  const { dashboard, meta, refreshDashboard } = ctx
  const nav = onClose
    ? {
        ...ctx,
        navigate: (next: Page) => {
          onClose()
          ctx.navigate(next)
        },
      }
    : ctx
  const { navigate } = nav
  return (
    <aside id="navigation" className="sidebar" inert={hidden}>
      <div className="brand-row">
        <button
          type="button"
          className="brand-left brand-home-btn"
          onClick={() => navigate('home')}
          title="返回工作台"
        >
          <span className="brand-mark">
            <BrandMark />
          </span>
          <span className="brand-title">InterviewLab</span>
        </button>
        {onClose && (
          <button className="icon-btn" ref={closeButton} title="关闭菜单" onClick={onClose}>
            <X className="icon" />
          </button>
        )}
      </div>
      <nav className="nav-list" aria-label="主导航">
        <div className="nav-group-label">面试训练</div>
        {navItem(nav, 'home')}
        {navItem(nav, 'simulation')}
        {navItem(nav, 'coaching')}
        {navItem(nav, 'practice')}
        <div className="nav-divider" />
        <div className="nav-group-label">知识与复盘</div>
        {navItem(nav, 'knowledge')}
        {navItem(nav, 'records')}
        {navItem(nav, 'growth')}
      </nav>
      <div className="sidebar-section">
        <div className="sidebar-section-label">最近面试</div>
        {dashboard?.recent.slice(0, 3).map((report) => (
          <button
            key={report.id}
            className="recent-link"
            onClick={() => {
              onClose?.()
              ctx.openReport(report.id)
            }}
          >
            {meta.positions[report.config.positionId]?.shortName ?? report.positionName} ·{' '}
            {report.overallScore} 分
          </button>
        ))}
        {dashboard?.recent.length === 0 && <div className="sidebar-empty">暂无面试记录</div>}
        {!dashboard && (
          <button
            className="recent-link"
            onClick={() => {
              ctx.clearError()
              refreshDashboard()
            }}
          >
            刷新工作台
          </button>
        )}
      </div>
      <div className="sidebar-footer">
        {navItem(nav, 'profile')}
        {navItem(nav, 'settings')}

        {!hidden && <ThemeSwitcher variant="sidebar" />}
      </div>
    </aside>
  )
}

// Optional shared frame: keep the page subtree mounted when previewing mobile.
export function WorkspaceFrame({
  ctx,
  header,
  sidebar,
  collapsed,
  hideFloatingSwitcher,
  className,
}: ContextProps & {
  header: ReactNode
  sidebar?: ReactNode
  collapsed?: boolean
  hideFloatingSwitcher?: boolean
  className: string
}) {
  const { mobile, live, settings, session, title, error, busy, page, practiceSub } = ctx
  const [drawer, setDrawer] = useState(false)
  const mainArea = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    mainArea.current?.scrollTo(0, 0)
    setDrawer(false)
  }, [page, practiceSub, mobile])
  useEffect(() => {
    if (!drawer) return
    closeButton.current?.focus()
    const toggle = menuButton.current
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setDrawer(false)
    }
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('keydown', escape)
      toggle?.focus({ preventScroll: true })
    }
  }, [drawer])

  const classes = [
    'app-shell',
    className,
    mobile && 'is-mobile',
    drawer && 'drawer-open',
    !mobile && (collapsed || live) && 'sidebar-collapsed',
    live && 'hide-tabbar',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className={classes}>
      {ctx.proMode && settings.debug.enabled && <DebugOverlay page={title} session={live ? session : null} />}
      {drawer && <div className="mobile-backdrop" onClick={() => setDrawer(false)} />}
      {!live &&
        (mobile ? (
          <NavigationPanel
            ctx={ctx}
            hidden={!drawer}
            closeButton={closeButton}
            onClose={() => setDrawer(false)}
          />
        ) : (
          sidebar
        ))}
      {!mobile && !hideFloatingSwitcher && (live || collapsed || !sidebar) && (
        <ThemeSwitcher variant="floating" />
      )}
      <div className="main-area" ref={mainArea} inert={drawer}>
        {!live &&
          (mobile ? (
            <header className="topbar">
              <div className="topbar-left">
                <button
                  ref={menuButton}
                  className="icon-btn"
                  title="打开导航菜单"
                  aria-controls="navigation"
                  aria-expanded={drawer}
                  onClick={() => setDrawer(true)}
                >
                  <Menu className="icon" />
                </button>
                <Breadcrumb ctx={ctx} />
              </div>
              <PreviewToggle ctx={ctx} />
            </header>
          ) : (
            header
          ))}
        {!live && error && (
          <div className="workspace-error" role="alert">
            {error}
            <button className="icon-btn" title="关闭提示" onClick={ctx.clearError}>
              <X className="icon" />
            </button>
          </div>
        )}
        {live ? (
          ctx.renderPage()
        ) : (
          <main aria-busy={busy} inert={busy}>
            {ctx.renderPage()}
          </main>
        )}
      </div>
      {mobile && !live && (
        <nav className="mobile-tabbar" aria-label="移动端底部导航" inert={drawer}>
          {(['home', 'simulation', 'coaching', 'knowledge', 'records'] as const).map((id) =>
            navItem(ctx, id, true),
          )}
        </nav>
      )}
    </div>
  )
}
