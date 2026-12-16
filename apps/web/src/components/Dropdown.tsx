import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export type DropdownOption<T extends string = string> = { id: T; name: string; meta?: string }
type Props<T extends string> = {
  value: T
  options: readonly DropdownOption<T>[]
  onChange: (id: T) => void
  placeholder?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  align?: 'start' | 'end'
  className?: string
}

export function Dropdown<T extends string>({
  value, options, onChange, placeholder = '请选择', ariaLabel, ariaLabelledBy, align = 'start', className = '',
}: Props<T>) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const open = active !== null && options.length > 0
  const index = Math.min(active ?? 0, options.length - 1)
  const selected = options.findIndex(option => option.id === value)
  const current = options[selected]
  const label = { 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledBy }

  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setActive(null)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  useLayoutEffect(() => {
    const menu = list.current
    const button = trigger.current
    if (!menu || !button) return
    const rect = button.getBoundingClientRect()
    const bounds = button.closest('.main-area')?.getBoundingClientRect()
    const below = Math.min(window.innerHeight, bounds?.bottom ?? Infinity) - rect.bottom - 14
    const above = rect.top - Math.max(0, bounds?.top ?? 0) - 14
    const flip = below < menu.offsetHeight && above > below
    menu.classList.toggle('opens-up', flip)
    menu.style.maxHeight = `${Math.min(264, Math.max(60, flip ? above : below))}px`
    menu.focus({ preventScroll: true })
  }, [open])

  useLayoutEffect(() => {
    if (open) list.current?.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open, index])

  function close() {
    setActive(null)
    trigger.current?.focus({ preventScroll: true })
  }
  function choose(option: DropdownOption<T>) {
    close()
    if (option.id !== value) onChange(option.id)
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = options.length - 1
    if (last < 0 || event.nativeEvent.isComposing) return
    switch (event.key) {
      case 'ArrowDown': setActive(open ? Math.min(index + 1, last) : Math.max(selected, 0)); break
      case 'ArrowUp': setActive(open ? Math.max(index - 1, 0) : selected < 0 ? last : selected); break
      case 'Home': setActive(0); break
      case 'End': setActive(last); break
      case 'Escape':
        if (!open) return
        event.stopPropagation()
        close()
        break
      case 'Enter': case ' ':
        if (!open) return
        choose(options[index])
        break
      default: return
    }
    event.preventDefault()
  }

  return <div ref={root} className={`dropdown align-${align} ${className}`} onKeyDown={keyDown}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setActive(null) }}>
    <button ref={trigger} type="button" className="dropdown-trigger" {...label} disabled={!options.length}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      onMouseDown={event => { if (open) event.preventDefault() }}
      onClick={() => open ? close() : setActive(Math.max(selected, 0))}>
      <span className={`dropdown-value${current ? '' : ' is-placeholder'}`}>{current?.name ?? placeholder}</span>
      {current?.meta && <span className="dropdown-trigger-meta tabular">{current.meta}</span>}
      <ChevronDown className="icon dropdown-chevron" aria-hidden="true" />
    </button>
    {open && <div id={id} ref={list} role="listbox" {...label} tabIndex={-1} className="dropdown-menu"
      aria-activedescendant={`${id}-${index}`}>
      {options.map((option, i) => (
        <button key={option.id} type="button" id={`${id}-${i}`} role="option" tabIndex={-1}
          aria-selected={selected === i} title={option.name}
          className={`dropdown-item${i === selected ? ' selected' : ''}${index === i ? ' active' : ''}`}
          onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(i)} onClick={() => choose(option)}>
          <span className="dropdown-item-name">{option.name}</span>
          <span className="dropdown-item-right">
            {option.meta && <span className="dropdown-item-meta tabular">{option.meta}</span>}
            <span className="dropdown-check" aria-hidden="true">{selected === i && <Check className="icon" />}</span>
          </span>
        </button>
      ))}
    </div>}
  </div>
}
