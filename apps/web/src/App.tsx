import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Menu, Monitor, Moon, PanelLeft, Smartphone, Sun, X } from 'lucide-react'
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
import {setDebug} from './lib/debug'
import {DebugOverlay} from './components/DebugOverlay'
import { Home } from './pages/Home'
import { Profile, Setup } from './pages/Setup'
import { KnowledgeCenter, Practice, practiceOptions, type PracticeId } from './pages/Training'
import { Live } from './pages/Live'
import { Settings } from './pages/Settings'
import { Reports } from './pages/Reports'

type Page = Destination | 'report' | 'live'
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

export function App() {
  const [data, setData] = useState<Workspace | null>(null)
  const [page, setPage] = useState<Page>('home')
  const [practiceSub, setPracticeSub] = useState<PracticeId | null>(null)
  const [reportId, setReportId] = useState('')
  const [session, setSession] = useState<InterviewSessionDto | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const [dark, setDark] = useState(() => localStorage.getItem('interviewlab.theme') === 'dark')
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('interviewlab.collapsed') === 'true')
  const [small, setSmall] = useState(mobileQuery.matches)
  const [preview, setPreview] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const dashboardVersion = useRef(0)
  const mainArea = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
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
            setPage('live')
          } else {
            sessionStorage.removeItem(sessionKey)
            if (restored.reportId) {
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
  }, [retry])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('interviewlab.theme', dark ? 'dark' : 'light')
  }, [dark])
  useLayoutEffect(() => {
    document.body.classList.toggle('mobile-preview-host', preview && !small)
  }, [preview, small])
  useLayoutEffect(() => {
    document.title = `InterviewLab · ${title}`
    window.scrollTo(0, 0)
    mainArea.current?.scrollTo(0, 0)
  }, [title, reportId, practiceSub])
  useEffect(() => {
    const resize = () => {
      setSmall(mobileQuery.matches)
      setPreview(false)
      setDrawer(false)
    }
    mobileQuery.addEventListener('change', resize)
    return () => mobileQuery.removeEventListener('change', resize)
  }, [])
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

  function navigate(next: Page) {
    setPracticeSub(null)
    setDrawer(false)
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
    if (!session?.history.length && !session?.pendingAnswer && !session?.coachAnalysis) {
      sessionStorage.removeItem(sessionKey)
      setSession(null)
    }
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
      updateSession(await api<InterviewSessionDto>('/interviews', config))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  useLayoutEffect(()=>{setDebug(!!data?.settings.debug.enabled)},[data?.settings.debug.enabled])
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
  const trainingProfile = { ...profile, positionId: dashboard?.topPositionId ?? Object.keys(meta.positions)[0] }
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
  function navItem(id: Destination, bottom = false) {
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
  function toggleMenu() {
    if (mobile) setDrawer(true)
    else {
      localStorage.setItem('interviewlab.collapsed', String(!collapsed))
      setCollapsed(!collapsed)
    }
  }
  const toggleTitle = mobile ? '打开导航菜单' : collapsed ? '展开侧边栏' : '收起侧边栏'
  const className = [
    'app-shell',
    mobile && 'is-mobile',
    !mobile && (collapsed || live) && 'sidebar-collapsed',
    drawer && 'drawer-open',
    live && 'hide-tabbar',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className={className}>
      {settings.debug.enabled && <DebugOverlay page={title} session={live?session:null}/>}
      {drawer && <div className="mobile-backdrop" onClick={() => setDrawer(false)} />}
      {!live && (
        <aside id="navigation" className="sidebar" inert={mobile ? !drawer : collapsed}>
          <div className="brand-row">
            <button type="button" className="brand-left brand-home-btn" onClick={() => navigate('home')} title="返回工作台">
              <span className="brand-mark">
                <BrandMark />
              </span>
              <span className="brand-title">InterviewLab</span>
            </button>
            {mobile && (
              <button
                className="icon-btn"
                ref={closeButton}
                title="关闭菜单"
                onClick={() => setDrawer(false)}
              >
                <X className="icon" />
              </button>
            )}
          </div>
          <nav className="nav-list" aria-label="主导航">
            <div className="nav-group-label">面试训练</div>
            {navItem('home')}
            {navItem('simulation')}
            {navItem('coaching')}
            {navItem('practice')}
            <div className="nav-divider" />
            <div className="nav-group-label">知识与复盘</div>
            {navItem('knowledge')}
            {navItem('records')}
            {navItem('growth')}
          </nav>
          <div className="sidebar-section">
            <div className="sidebar-section-label">
              最近面试
            </div>
            {dashboard?.recent.slice(0, 3).map((report) => (
              <button key={report.id} className="recent-link" onClick={() => openReport(report.id)}>
                {meta.positions[report.config.positionId]?.shortName ?? report.positionName} ·{' '}
                {report.overallScore} 分
              </button>
            ))}
            {dashboard?.recent.length === 0 && <div className="sidebar-empty">暂无面试记录</div>}
            {!dashboard && (
              <button
                className="recent-link"
                onClick={() => {
                  setError('')
                  refreshDashboard()
                }}
              >
                刷新工作台
              </button>
            )}
          </div>
          <div className="sidebar-footer">
            {navItem('profile')}
            {navItem('settings')}
          </div>
        </aside>
      )}
      <div className="main-area" ref={mainArea} inert={drawer}>
        {live ? (
          <Live
            session={session}
            meta={meta}
            settings={settings}
            onChange={updateSession}
            onExit={exitLive}
          />
        ) : (
          <>
            <header className="topbar">
              <div className="topbar-left">
                <button
                  ref={menuButton}
                  className="icon-btn"
                  title={toggleTitle}
                  aria-controls="navigation"
                  aria-expanded={mobile ? drawer : !collapsed}
                  onClick={toggleMenu}
                >
                  {mobile ? <Menu className="icon" /> : <PanelLeft className="icon" />}
                </button>
                <div className="breadcrumb">
                  <button type="button" className="breadcrumb-link" onClick={() => navigate('home')} title="返回工作台">InterviewLab</button>
                  <span>/</span>
                  {page === 'practice' && practiceSub ? (
                    <>
                      <button type="button" className="breadcrumb-link" onClick={() => navigate('practice')}>专项练习</button>
                      <span>/</span>
                      <strong>{practiceOptions[practiceSub].title}</strong>
                    </>
                  ) : <strong>{title}</strong>}
                </div>
              </div>
              <div className="topbar-right">
                {!small && (
                  <button
                    className="icon-btn"
                    title={preview ? '切回桌面版视图' : '切换手机版预览'}
                    onClick={() => setPreview(!preview)}
                  >
                    {preview ? <Monitor className="icon" /> : <Smartphone className="icon" />}
                  </button>
                )}
                <button
                  className="icon-btn"
                  title={dark ? '切换浅色主题' : '切换深色主题'}
                  onClick={() => setDark(!dark)}
                >
                  {dark ? <Sun className="icon" /> : <Moon className="icon" />}
                </button>
              </div>
            </header>
            {error && (
              <div className="workspace-error" role="alert">
                {error}
                <button className="icon-btn" title="关闭提示" onClick={() => setError('')}>
                  <X className="icon" />
                </button>
              </div>
            )}
            <main aria-busy={busy} inert={busy}>
              {page === 'home' && (
                <Home
                  {...{ meta, profile, dashboard, session, navigate }}
                  onResume={() => navigate('live')}
                  onReport={openReport}
                  onPractice={practice}
                />
              )}
              {(page === 'simulation' || page === 'coaching') && (
                <Setup key={page} refresh={async()=>{
                    const meta=await refreshMeta()
                    setData(previous=>previous&&{...previous,meta})
                    refreshDashboard()
                  }} {...{ meta, busy }} profile={trainingProfile} mode={page} onStart={start} />
              )}
              {page === 'practice' && <Practice {...{ meta, busy }} profile={trainingProfile} active={practiceSub} onSelect={setPracticeSub} onStart={start} />}
              {page === 'knowledge' && <KnowledgeCenter meta={meta} profile={trainingProfile} onPractice={practice} />}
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
            </main>
          </>
        )}
      </div>
      {mobile && !live && (
        <nav className="mobile-tabbar" aria-label="移动端底部导航" inert={drawer}>
          {navItem('home', true)}
          {navItem('simulation', true)}
          {navItem('coaching', true)}
          {navItem('knowledge', true)}
          {navItem('records', true)}
        </nav>
      )}
    </div>
  )
}
