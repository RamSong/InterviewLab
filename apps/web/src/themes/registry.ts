import type { PageId, ThemeAccent, ThemeId, ThemeManifest, ThemePackage } from './types'
import type { PracticeId } from '../pages/Training'

export const THEME_STORAGE_KEY = 'interviewlab.theme'
export const ACCENT_STORAGE_KEY = 'interviewlab.studioAccent'
export const RELOAD_NAV_KEY = 'interviewlab.reload_nav'
export const DEFAULT_THEME_ID: ThemeId = 'studio-light'

// Each literal import is a separate Vite entry. Never eagerly import package CSS here.
export const THEMES: readonly ThemeManifest[] = [
  {
    id: 'cloud-meeting',
    name: '云会议室',
    tagline: '视频面试间 · 拟真双画面会控',
    scheme: 'light',
    layout: 'meeting',
    preview: { chrome: '#f2f4f7', canvas: '#ffffff', card: '#0066ff', accent: '#0066ff', radius: 4 },
    load: () => import('./packages/cloud-meeting'),
  },
  {
    id: 'studio-light',
    name: '极简工作台',
    tagline: '清爽专注 · 支持多强调色开关',
    scheme: 'light',
    layout: 'sidebar',
    preview: { chrome: '#e4e7eb', canvas: '#ffffff', card: '#f2f3f5', accent: '#20242b', radius: 3 },
    load: () => import('./packages/studio-light'),
  },
  {
    id: 'xinchuang',
    name: '政企信创',
    tagline: '政务蓝导航 · 分区测评工作台',
    scheme: 'light',
    layout: 'intranet',
    preview: { chrome: '#1352a0', canvas: '#f2f4f8', card: '#ffffff', accent: '#165dff', radius: 3 },
    load: () => import('./packages/xinchuang'),
  },
]

export function resolveThemeId(raw?: string | null): ThemeId {
  if (raw === 'xinchuang-gov' || raw === 'xinchuang-ent') return 'xinchuang'
  if (
    raw === 'multi-accent' ||
    raw === 'light' ||
    raw === 'dark' ||
    raw === 'obsidian-dark' ||
    raw === 'editorial-paper'
  )
    return 'studio-light'
  return THEMES.find((theme) => theme.id === raw)?.id ?? DEFAULT_THEME_ID
}

export function resolveAccent(raw?: string | null): ThemeAccent {
  return raw === 'multi' ? 'multi' : 'neutral'
}

let currentThemeId: ThemeId = DEFAULT_THEME_ID
let currentAccent: ThemeAccent = 'neutral'
const accentListeners = new Set<(accent: ThemeAccent) => void>()

export const getThemeId = () => currentThemeId
export const getThemeAccent = () => currentAccent
export const getThemeMeta = (id = currentThemeId) => THEMES.find((theme) => theme.id === id) ?? THEMES[0]

export function subscribeThemeAccent(listener: (accent: ThemeAccent) => void) {
  accentListeners.add(listener)
  return () => {
    accentListeners.delete(listener)
  }
}

function applyRoot(id: ThemeId, accent: ThemeAccent = currentAccent) {
  const { dataset } = document.documentElement
  dataset.theme = id
  dataset.scheme = getThemeMeta(id).scheme
  if (id === 'studio-light' && accent === 'multi') dataset.accent = 'multi'
  else delete dataset.accent
}

export function setThemeAccent(next: ThemeAccent) {
  currentAccent = resolveAccent(next)
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, currentAccent)
  } catch {
    /* Storage unavailable; apply in current tab only. */
  }
  applyRoot(currentThemeId, currentAccent)
  for (const listener of accentListeners) listener(currentAccent)
  return currentAccent
}

function initTheme() {
  let raw = document.documentElement.dataset.theme
  let rawAccent = document.documentElement.dataset.accent
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    raw ??= saved ?? undefined
    if (saved === 'multi-accent') {
      rawAccent = 'multi'
      localStorage.setItem(ACCENT_STORAGE_KEY, 'multi')
    } else {
      rawAccent ??= localStorage.getItem(ACCENT_STORAGE_KEY) ?? localStorage.getItem('interviewlab.accent') ?? undefined
    }
    const resolved = resolveThemeId(saved ?? raw)
    if (saved && resolved !== saved) localStorage.setItem(THEME_STORAGE_KEY, resolved)
  } catch {
    /* The HTML bootstrap also works without persistent storage. */
  }
  currentThemeId = resolveThemeId(raw)
  currentAccent = resolveAccent(rawAccent)
  applyRoot(currentThemeId, currentAccent)
}

export async function loadActiveTheme(): Promise<ThemePackage> {
  initTheme()
  const theme = (await getThemeMeta().load()).default
  if (theme.id !== currentThemeId) throw new Error('主题包与注册信息不匹配')
  return theme
}

type Snapshot = { page: PageId; practiceSub: PracticeId | null; reportId: string }
let getSnapshot: (() => Snapshot | null) | undefined
export function setNavSnapshotGetter(getter: () => Snapshot | null) {
  getSnapshot = getter
  return () => {
    if (getSnapshot === getter) getSnapshot = undefined
  }
}

export function consumeReloadNav(): Snapshot | null {
  try {
    const raw = sessionStorage.getItem(RELOAD_NAV_KEY)
    if (!raw) return null
    sessionStorage.removeItem(RELOAD_NAV_KEY)
    const snapshot = JSON.parse(raw)
    if (typeof snapshot?.page !== 'string' || typeof snapshot.reportId !== 'string') return null
    return snapshot
  } catch {
    return null
  }
}

export function switchTheme(next: ThemeId) {
  const id = resolveThemeId(next)
  if (id === currentThemeId) return false
  const snapshot = getSnapshot?.()
  if (
    snapshot?.page === 'live' &&
    !window.confirm('切换布局将重新加载页面，停止当前录音和播放，未提交的回答会丢失。确定切换吗？')
  )
    return false
  try {
    if (snapshot) sessionStorage.setItem(RELOAD_NAV_KEY, JSON.stringify(snapshot))
    localStorage.setItem(THEME_STORAGE_KEY, id)
  } catch {
    try {
      sessionStorage.removeItem(RELOAD_NAV_KEY)
    } catch {
      /* Storage unavailable. */
    }
    window.alert('无法保存界面主题，请允许浏览器使用本地存储。')
    return false
  }
  applyRoot(id)
  window.location.reload()
  return true
}
