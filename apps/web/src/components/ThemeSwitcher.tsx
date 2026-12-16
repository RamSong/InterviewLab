import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Palette } from 'lucide-react'
import { getThemeId, getThemeMeta, switchTheme, THEMES } from '../themes/registry'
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
      {layout === 'sidebar' && (
        <>
          <path fill={chrome} d="M0 0h14v38H0z" />
          <path stroke={accent} d="M3 6h8M3 10h7M3 14h6M19 7h20" />
          <path fill={card} stroke={chrome} d="M19 12h32v8H19zM19 24h32v8H19z" />
        </>
      )}
      {layout === 'topnav' && (
        <>
          <path fill={chrome} d="M0 0h56v7H0z" />
          <path stroke={accent} d="M4 3h7M18 3h5M26 3h5M34 3h5" />
          <path fill={card} d="M4 11h22v10H4zM30 11h22v10H30zM4 24h28v10H4zM35 24h17v10H35z" />
        </>
      )}
      {layout === 'masthead' && (
        <>
          <path stroke={accent} strokeWidth="2" d="M4 5h22" />
          <path stroke={chrome} d="M4 9h48M4 11h48M33 14v20M4 17h23M4 23h23M4 29h23" />
          <path fill={card} stroke={chrome} d="M37 15h15v18H37z" />
        </>
      )}
      {layout === 'frameset' && (
        <>
          <path fill={chrome} d="M0 0h56v8H0z" />
          <path fill={chrome} opacity=".14" d="M0 8h14v30H0z" />
          <path fill={card} stroke={chrome} strokeWidth=".65" d="M17 12h35v8H17zM17 23h35v11H17z" />
          <path
            stroke={accent}
            strokeWidth=".7"
            d="M2 12h10M4 14v7h7M4 17h7M2 26h10M17 15h35M36 12v8M17 27h35M17 31h35M27 23v11M42 23v11"
          />
        </>
      )}
      {layout === 'portal' && (
        <>
          <path fill={chrome} d="M0 0h56v6H0z" />
          <path
            fill={card}
            d="M0 6h56v4H0zM4 13h14v9H4zM21 13h14v9H21zM38 13h14v9H38zM4 25h31v10H4zM38 25h14v10H38z"
          />
          <path stroke={accent} d="M4 10h10M4 13h14M21 13h14M38 13h14M4 27h13M38 27h7" />
          <path stroke={chrome} opacity=".35" d="M4 30h27M4 33h27M38 30h11" />
        </>
      )}
    </svg>
  )
}

function anchorFor(button: HTMLButtonElement) {
  const host = button.closest<HTMLElement>('.app-shell') ?? document.body
  // The transformed preview shell establishes its own fixed positioning context.
  const frame = host.matches('.mobile-preview-host .app-shell.is-mobile') ? host : null
  const bounds = frame?.getBoundingClientRect()
  const rect = button.getBoundingClientRect()
  const width = frame?.clientWidth ?? document.documentElement.clientWidth
  const height = frame?.clientHeight ?? window.innerHeight
  const x = rect.left - (bounds?.left ?? 0) - (frame?.clientLeft ?? 0)
  const y = rect.top - (bounds?.top ?? 0) - (frame?.clientTop ?? 0)
  const left = Math.max(12, Math.min(x, width - 268 - 12))
  const bottom = Math.max(12, Math.min(height - y + 6, height - 80))
  return { host, style: { left, bottom, maxHeight: height - bottom - 12 } }
}

export function ThemeSwitcher({ variant }: { variant: 'sidebar' | 'floating' }) {
  const themeId = getThemeId()
  const meta = getThemeMeta(themeId)
  const listId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<ReturnType<typeof anchorFor> | null>(null)
  const sidebar = variant === 'sidebar'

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
    const scroller = trigger.current?.closest('.sidebar, .xg-sidebar')
    scroller?.addEventListener('scroll', dismiss)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', dismiss)
    return () => {
      scroller?.removeEventListener('scroll', dismiss)
      document.removeEventListener('pointerdown', outside)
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

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={sidebar ? 'nav-item theme-switcher-btn' : 'theme-floating-btn'}
        title="切换界面主题"
        aria-label={`界面主题，当前为${meta.name}`}
        aria-haspopup="listbox"
        aria-controls={anchor ? listId : undefined}
        aria-expanded={!!anchor}
        onClick={(event) => setAnchor(anchor ? null : anchorFor(event.currentTarget))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            setAnchor(anchorFor(event.currentTarget))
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
          <span>{meta.name}</span>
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
          </div>,
          anchor.host,
        )}
    </>
  )
}
