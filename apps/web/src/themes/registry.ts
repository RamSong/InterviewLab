import type { PageId, ThemeId, ThemeManifest, ThemePackage } from './types'
import type { PracticeId } from '../pages/Training'

export const THEME_STORAGE_KEY = 'interviewlab.theme'
export const RELOAD_NAV_KEY = 'interviewlab.reload_nav'
export const DEFAULT_THEME_ID: ThemeId = 'studio-light'

// Each literal import is a separate Vite entry. Never eagerly import package CSS here.
export const THEMES: readonly ThemeManifest[] = [
  {
    id: 'studio-light',
    name: '极简工作台',
    tagline: '左侧导航 · 单栏专注视图',
    scheme: 'light',
    layout: 'sidebar',
    preview: { chrome: '#e4e7eb', canvas: '#fff', card: '#f2f3f5', accent: '#20242b', radius: 3 },
    load: () => import('./packages/studio-light'),
  },
  {
    id: 'obsidian-dark',
    name: '暗夜指挥舱',
    tagline: '顶栏中枢 · Bento 矩阵看板',
    scheme: 'dark',
    layout: 'topnav',
    preview: { chrome: '#334158', canvas: '#090b10', card: '#20293a', accent: '#dce5f2', radius: 3 },
    load: () => import('./packages/obsidian-dark'),
  },
  {
    id: 'editorial-paper',
    name: '暖纸书卷',
    tagline: '报刊双栏 · 书卷档案手札',
    scheme: 'light',
    layout: 'masthead',
    preview: { chrome: '#b9ac95', canvas: '#f6f1e7', card: '#fffdf9', accent: '#453727', radius: 1 },
    load: () => import('./packages/editorial-paper'),
  },
  {
    id: 'xinchuang-gov',
    name: '政务信创',
    tagline: '政务红顶栏 · 厂字形工作台',
    scheme: 'light',
    layout: 'frameset',
    preview: { chrome: '#9e1c28', canvas: '#f0f2f5', card: '#ffffff', accent: '#9e1c28', radius: 2 },
    load: () => import('./packages/xinchuang-gov'),
  },
  {
    id: 'xinchuang-ent',
    name: '政企信创',
    tagline: '政企蓝双栏 · 传统门户布局',
    scheme: 'light',
    layout: 'portal',
    preview: { chrome: '#164c8c', canvas: '#edf1f7', card: '#ffffff', accent: '#164c8c', radius: 1 },
    load: () => import('./packages/xinchuang-ent'),
  },
  {
    id: 'multi-accent',
    name: '多强调色',
    tagline: '暖白底色 · 蓝黄双强调色',
    scheme: 'light',
    layout: 'sidebar',
    preview: { chrome: '#f6e8c6', canvas: '#fffdf7', card: '#eff6ff', accent: '#2563eb', radius: 5 },
    load: () => import('./packages/multi-accent'),
  },
]

export function resolveThemeId(raw?: string | null): ThemeId {
  if (raw === 'dark') return 'obsidian-dark'
  return THEMES.find((theme) => theme.id === raw)?.id ?? DEFAULT_THEME_ID
}

let currentThemeId: ThemeId = DEFAULT_THEME_ID
export const getThemeId = () => currentThemeId
export const getThemeMeta = (id = currentThemeId) => THEMES.find((theme) => theme.id === id) ?? THEMES[0]

function applyRoot(id: ThemeId) {
  const { dataset } = document.documentElement
  dataset.theme = id
  dataset.scheme = getThemeMeta(id).scheme
}

function initTheme() {
  let raw = document.documentElement.dataset.theme
  try {
    raw ??= localStorage.getItem(THEME_STORAGE_KEY) ?? undefined
    if (raw && resolveThemeId(raw) !== raw) localStorage.setItem(THEME_STORAGE_KEY, resolveThemeId(raw))
  } catch {
    /* The HTML bootstrap also works without persistent storage. */
  }
  currentThemeId = resolveThemeId(raw)
  applyRoot(currentThemeId)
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
