'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useAnchoredPopup } from '@/lib/ui/use-anchored-popup'

export interface ListboxOption {
  value: string
  label: string
  /** Second line, for options whose difference lives in the detail rather than the name. */
  hint?: string
  disabled?: boolean
}

/**
 * A `<select>` the platform actually owns.
 *
 * ── 🩸 Why a native `<select>` was not enough, and CSS could never have fixed it ──────────────────
 * Ramin's report was that the wizard's dropdowns "اصلا با تم هماهنگ نیست" — and he was looking at the
 * OPEN list, not the closed control. The closed control had already been restyled (border, radius,
 * our own chevron); what he saw was the **option list**, which is painted by the operating system in
 * its own colours, at its own size, with its own blue selection bar. `<option>` accepts almost no CSS
 * in any browser, and none of the properties that would matter here. A control that looks like the
 * app until you click it is arguably worse than one that never did.
 *
 * So this is the real thing: a button, a popup, and a `role="listbox"`. It keeps what the native
 * element gave for free and is easy to lose — a labelled trigger, `aria-activedescendant`, arrow
 * keys, Home/End, Enter/Escape, and type-ahead — because a themed control that a keyboard cannot
 * drive is a downgrade wearing better colours.
 *
 * ⚠️ The popup is positioned in VIEWPORT coordinates by {@link useAnchoredPopup}: the tournament
 * wizard's panel sets `overflow: hidden`, so an absolutely-positioned list is cut off exactly where
 * the last controls on a step are.
 */
export default function Listbox({
  value, options, onChange, label, className, disabled,
}: {
  value: string
  options: ListboxOption[]
  onChange: (value: string) => void
  /** Accessible name for the trigger — this control has no `<label for>` of its own. */
  label: string
  className?: string
  disabled?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  /** Type-ahead buffer, exactly as a native select keeps one. Reset after a pause. */
  const typed = useRef({ text: '', at: 0 })

  useAnchoredPopup(open, triggerRef, listRef, { matchWidth: true })
  const selectedIndex = options.findIndex((o) => o.value === value)
  const current = selectedIndex >= 0 ? options[selectedIndex] : undefined

  const openList = useCallback(() => {
    if (disabled) return
    setActive(selectedIndex >= 0 ? selectedIndex : 0)
    setOpen(true)
  }, [disabled, selectedIndex])

  const close = useCallback((refocus = true) => {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }, [])

  const commit = useCallback((index: number) => {
    const option = options[index]
    if (!option || option.disabled) return
    onChange(option.value)
    close()
  }, [options, onChange, close])

  // Dismiss on an outside press. `mousedown` rather than `click` so a press that starts outside
  // cannot finish on an option that moved under it — the same family as the wizard's rail bug.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // Keep the highlighted option in view when the arrows walk past the edge of a scrolled list.
  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function step(delta: number) {
    setActive((i) => {
      let next = i
      // Skip disabled entries rather than landing on one and doing nothing on Enter.
      for (let n = 0; n < options.length; n++) {
        next = (next + delta + options.length) % options.length
        if (!options[next]?.disabled) return next
      }
      return i
    })
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (disabled) return

    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        openList()
      }
      return
    }

    switch (e.key) {
      case 'Escape': e.preventDefault(); close(); return
      case 'Tab': setOpen(false); return
      case 'ArrowDown': e.preventDefault(); step(1); return
      case 'ArrowUp': e.preventDefault(); step(-1); return
      case 'Home': e.preventDefault(); setActive(0); return
      case 'End': e.preventDefault(); setActive(options.length - 1); return
      case 'Enter':
      case ' ': e.preventDefault(); commit(active); return
    }

    // Type-ahead: "16" jumps to "16 players", as a native select would.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const now = Date.now()
      typed.current = {
        text: now - typed.current.at > 900 ? e.key : typed.current.text + e.key,
        at: now,
      }
      const needle = typed.current.text.toLowerCase()
      const hit = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(needle))
      if (hit >= 0) setActive(hit)
    }
  }

  return (
    <div className={`lbx${className ? ` ${className}` : ''}`} ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={triggerRef}
        className={`lbx-trigger${open ? ' is-open' : ''}`}
        onClick={() => (open ? close(false) : openList())}
        disabled={disabled}
        // The ARIA 1.2 "select-only combobox" pattern, and the role is load-bearing:
        // `aria-activedescendant` is not supported on a plain button, so without `role="combobox"`
        // the attribute is ignored and the announcement is silently wrong. eslint's
        // `role-supports-aria-props` is what caught that.
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-label={label}
        // On the TRIGGER, because that is where focus stays while the list is open — pointing a
        // screen reader at the active option from an element that is not focused says nothing.
        aria-activedescendant={open ? `${id}-${active}` : undefined}
      >
        <span className="lbx-value">{current?.label ?? ''}</span>
        <span className="lbx-chev" aria-hidden="true" />
      </button>

      {open && (
        <ul
          className="lbx-list"
          id={`${id}-list`}
          ref={listRef}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              data-active={i === active}
              className={`lbx-option${o.value === value ? ' is-on' : ''}${o.disabled ? ' is-off' : ''}`}
              // `mouseDown` would fire before the trigger's blur and fight the dismiss handler above;
              // hovering to highlight and clicking to choose is what a native list does anyway.
              onMouseEnter={() => !o.disabled && setActive(i)}
              onClick={() => commit(i)}
            >
              <span className="lbx-option-l">{o.label}</span>
              {o.hint && <span className="lbx-option-h">{o.hint}</span>}
              <span className="lbx-tick" aria-hidden="true" />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
