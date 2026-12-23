import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

type Props = {
  open: boolean
  title: string
  description: string
  onClose: () => void
  actions: { label: string; variant?: 'primary' | 'danger' | 'default'; disabled?: boolean; title?: string; onClick: () => void }[]
}

export function ConfirmModal({ open, title, description, actions, onClose }: Props) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement
    panel.current?.querySelector('button')?.focus()
    return () => { if (previous instanceof HTMLElement) previous.focus() }
  }, [open])
  if (!open) return null
  const host = document.fullscreenElement ?? document.querySelector('.app-shell') ?? document.body
  return createPortal(<div className="app-modal-backdrop" onClick={event => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <div ref={panel} className="app-modal" role="dialog" aria-modal="true" aria-labelledby={id} aria-describedby={`${id}-desc`}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose() }
        if (event.key !== 'Tab') return
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
        const first = buttons[0], last = buttons[buttons.length - 1]
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          if (event.shiftKey) last.focus()
          else first.focus()
        }
      }}>
      <div className="app-modal-head"><h2 id={id}>{title}</h2>
        <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}><X /></button>
      </div>
      <p className="app-modal-desc" id={`${id}-desc`}>{description}</p>
      <div className="app-modal-actions">{actions.map(action => <button key={action.label} type="button"
        className={`btn ${action.variant === 'danger' ? 'btn-danger-solid' : action.variant === 'primary' ? 'btn-primary' : ''}`}
        disabled={action.disabled} title={action.title} onClick={action.onClick}>{action.label}</button>)}</div>
    </div>
  </div>, host)
}
