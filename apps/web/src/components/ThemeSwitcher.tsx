import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Palette } from 'lucide-react'
import {
  getThemeAccent,
  getThemeId,
  getThemeMeta,
  setThemeAccent,
  subscribeThemeAccent,
  switchTheme,
  THEMES,
} from '../themes/registry'
import type { ThemeManifest } from '../themes/types'

function previewWindow({ layout, preview }: ThemeManifest) {
  const { chrome, canvas, card, accent, radius } = preview
  return (
    <svg
      className="theme-thumb"
      aria-hidden="true"
      viewBox="0 0 56 38"
      style={{ background: canvas, borderRadius: radius }}
    >
      {layout === 'meeting' && (
        <>
          <path fill={chrome} d="M0 0h10v38H0z" />
          <circle cx="5" cy="7" r="2.6" fill="#fff" stroke={accent} strokeWidth=".8" />
          <rect x="2" y="13" width="6" height="4" rx="1" fill={accent} />
          <rect x="2" y="20" width="6" height="3" rx=".8" fill="#8b95a5" opacity=".6" />
          <rect x="14" y="7" width="11" height="11" rx="2.5" fill={card} />
          <rect x="27" y="7" width="11" height="11" rx="2.5" fill={card} opacity=".9" />
          <rect x="14" y="20" width="11" height="11" rx="2.5" fill={card} opacity=".85" />
          <path stroke={chrome} strokeWidth="1.2" d="M41 7h11M41 11h8M41 16h11M41 21h9M41 26h10" />
        </>
      )}
      {layout === 'sidebar' && (
        <>
          <path fill={chrome} d="M0 0h14v38H0z" />
          <path stroke={accent} d="M3 6h8M3 10h7M3 14h6M19 7h20" />
          <path fill={card} stroke={chrome} d="M19 12h32v8H19zM19 24h32v8H19z" />
        </>
      )}
      {layout === 'intranet' && (
        <>
          <path fill={chrome} d="M0 0h56v7H0z" />
          <path fill="#d2d8e2" d="M0 7h14v31H0z" />
          <path fill={card} stroke="#7f8ea0" strokeWidth=".8" d="M17 11h35v8H17zM17 22h35v12H17z" />
          <path
            stroke="#7f8ea0"
            strokeWidth=".7"
            d="M17 15h35M28 11v8M40 11v8M17 26h35M17 30h35M27 22v12M41 22v12"
          />
          <path stroke={accent} strokeWidth=".9" d="M2 12h10M2 17h10M2 22h10" />
        </>
      )}
    </svg>
  )
}

export function StudioAccentSwitch({ compact = false }: { compact?: boolean }) {
  const [accent, setAccent] = useState(getThemeAccent)
  useEffect(() => subscribeThemeAccent(setAccent), [])
  const on = accent === 'multi'

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={compact ? 'theme-accent-switch is-compact' : 'nav-item theme-accent-switch'}
      title="在极简黑白与蓝黄多强调色之间即时切换，不会重载页面"
      onClick={() => setThemeAccent(on ? 'neutral' : 'multi')}
    >
      <span className="theme-accent-dots" aria-hidden="true">
        <i style={{ background: '#2563eb' }} />
        <i style={{ background: '#e8c36a' }} />
      </span>
      <span>多强调色</span>
      <span className={`theme-toggle-pill ${on ? 'is-on' : ''}`} aria-hidden="true">
        <i />
      </span>
    </button>
  )
}

function anchorFor(button: HTMLButtonElement, placement: 'up' | 'down' | 'right') {
  const fsHost = document.fullscreenElement instanceof HTMLElement && document.fullscreenElement.contains(button)
    ? document.fullscreenElement
    : null
  const host = fsHost ?? button.closest<HTMLElement>('.app-shell') ?? document.body
  // The transformed preview shell establishes its own fixed positioning context.
  const frame = host.matches('.mobile-preview-host .app-shell.is-mobile') ? host : null
  const bounds = frame?.getBoundingClientRect()
  const rect = button.getBoundingClientRect()
  const width = frame?.clientWidth ?? document.documentElement.clientWidth
  const height = frame?.clientHeight ?? window.innerHeight
  const x = rect.left - (bounds?.left ?? 0) - (frame?.clientLeft ?? 0)
  const y = rect.top - (bounds?.top ?? 0) - (frame?.clientTop ?? 0)
  if (placement === 'down') {
    const top = Math.max(12, Math.min(rect.bottom - (bounds?.top ?? 0) - (frame?.clientTop ?? 0) + 6, height - 180))
    const left = Math.max(12, Math.min(x + rect.width - 268, width - 268 - 12))
    return { host, style: { left, top, maxHeight: Math.max(160, height - top - 12) } as CSSProperties }
  }
  if (placement === 'right') {
    const left = Math.max(12, Math.min(rect.right - (bounds?.left ?? 0) - (frame?.clientLeft ?? 0) + 8, width - 268 - 12))
    const bottom = Math.max(12, Math.min(height - (rect.bottom - (bounds?.top ?? 0) - (frame?.clientTop ?? 0)), height - 172))
    return { host, style: { left, bottom, maxHeight: Math.max(160, height - bottom - 12) } as CSSProperties }
  }
  const left = Math.max(12, Math.min(x, width - 268 - 12))
  const bottom = Math.max(12, Math.min(height - y + 6, height - 172))
  return { host, style: { left, bottom, maxHeight: Math.max(160, height - bottom - 12) } as CSSProperties }
}

export function ThemeSwitcher({
  variant,
  placement,
  compact = false,
}: {
  variant: 'sidebar' | 'floating' | 'icon' | 'rail' | 'topbar'
  placement?: 'up' | 'down' | 'right'
  compact?: boolean
}) {
  const themeId = getThemeId()
  const meta = getThemeMeta(themeId)
  const listId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<ReturnType<typeof anchorFor> | null>(null)
  const sidebar = variant === 'sidebar'
  const iconOnly = variant === 'icon' || variant === 'rail' || compact
  const resolvePlacement =
    placement ?? (variant === 'icon' || variant === 'rail' ? 'right' : variant === 'topbar' ? 'down' : 'up')

  useLayoutEffect(() => {
    if (anchor) menu.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus()
  }, [anchor])

  useEffect(() => {
    if (!anchor) return
    function dismiss() {
      setAnchor(null)
    }
    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) dismiss()
    }
    const scroller = trigger.current?.closest('.sidebar, .xc-sidebar, .cm-rail')
    scroller?.addEventListener('scroll', dismiss)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('fullscreenchange', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      scroller?.removeEventListener('scroll', dismiss)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('fullscreenchange', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [anchor])

  function close() {
    setAnchor(null)
    trigger.current?.focus({ preventScroll: true })
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]'))
    const index = options.indexOf(event.target as HTMLButtonElement)
    let next = index
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % options.length
        break
      case 'ArrowUp':
        next = (index + options.length - 1) % options.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = options.length - 1
        break
      case 'Escape':
        event.stopPropagation() // Leave the mobile drawer open.
        event.preventDefault()
        close()
        return
      case 'Tab':
        close()
        return
      default:
        return // Enter and Space activate the focused button natively.
    }
    event.preventDefault()
    options[next]?.focus()
  }

  const className = sidebar
    ? 'nav-item theme-switcher-btn'
    : variant === 'rail'
      ? 'cm-rail-icon theme-rail-btn'
      : variant === 'topbar'
        ? 'cm-top-btn theme-topbar-btn'
        : variant === 'icon'
          ? 'icon-btn theme-icon-btn'
          : 'theme-floating-btn'

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={className}
        title={`切换界面主题（当前：${meta.name}）`}
        aria-label={`界面主题，当前为${meta.name}`}
        aria-haspopup="listbox"
        aria-controls={anchor ? listId : undefined}
        aria-expanded={!!anchor}
        onClick={(event) => setAnchor(anchor ? null : anchorFor(event.currentTarget, resolvePlacement))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            setAnchor(anchorFor(event.currentTarget, resolvePlacement))
          }
        }}
      >
        <Palette className="icon" />
        {sidebar ? (
          <>
            <span>界面主题</span>
            <small>{meta.name}</small>
            <span className="theme-mini-swatch" aria-hidden="true">
              <i style={{ background: meta.preview.chrome }} />
              <i style={{ background: meta.preview.accent }} />
            </span>
          </>
        ) : (
          !iconOnly && <span>{meta.name}</span>
        )}
      </button>
      {anchor &&
        createPortal(
          <div
            id={listId}
            ref={menu}
            className="theme-popover"
            style={anchor.style}
            role="listbox"
            aria-label="选择界面主题"
            onKeyDown={onKeyDown}
          >
            <div className="theme-reload-hint" role="presentation">
              切换后自动重载新布局，未保存的内容会丢失
            </div>
            {THEMES.map((theme) => (
              <button
                type="button"
                key={theme.id}
                role="option"
                tabIndex={-1}
                className="theme-option"
                aria-selected={theme.id === themeId}
                onClick={() => {
                  if (!switchTheme(theme.id)) close()
                }}
              >
                {previewWindow(theme)}
                <span className="theme-option-text">
                  {theme.name}
                  <small>{theme.tagline}</small>
                </span>
                {theme.id === themeId && <Check className="icon" />}
              </button>
            ))}
            {themeId === 'studio-light' && (
              <div className="theme-popover-extra" role="presentation">
                <StudioAccentSwitch compact />
              </div>
            )}
          </div>,
          anchor.host,
        )}
    </>
  )
}
