'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import './game-dialog.css'

/**
 * MY CLOVER — the guided pop-up the games section sets a match up in. Lobby redesign Phase 2.
 *
 * ── Why a primitive rather than a one-off ────────────────────────────────────────────────────────
 * Phases 3–5 all live inside this thing: the stake table, the speed presets, the share link. Writing
 * it once, with the accessibility done properly, is cheaper than writing the accessibility four times
 * and getting it right in three of them. It knows nothing about backgammon — it is a titled, escapable,
 * focus-trapped container with an optional back arrow, and the step machine lives in the caller.
 *
 * ── The four things a dialog gets wrong when it is written in a hurry ───────────────────────────
 *  1. **Focus is not trapped**, so Tab walks out into the page behind it and the next Enter presses a
 *     button nobody can see. Handled here, including the wrap in both directions.
 *  2. **Focus is not returned.** Opening a dialog from a button and closing it should put the caret
 *     back on that button; without it a keyboard user restarts at the top of the document.
 *  3. **The page behind keeps scrolling** under a fixed overlay, which on a phone reads as the app
 *     falling apart. The previous `overflow` is saved and restored rather than assumed to be `visible`
 *     — the table sets `overflow: hidden` on the body while a match is on screen.
 *  4. **It is a shrunken desktop dialog on a phone.** Below 640px this is a bottom sheet, which is
 *     where a thumb already is.
 *
 * ── Portalled ────────────────────────────────────────────────────────────────────────────────────
 * Into `document.body`, because the dashboard's chrome creates stacking contexts (sidebar, top bar and
 * bottom nav all carry z-indexes) and a dialog rendered inside the page content would have to out-rank
 * them from a lower context — which cannot be done, only faked until someone changes a z-index.
 */

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',')

export interface GameDialogProps {
  open: boolean
  /** Called by Escape, the backdrop, and the × — every one of which means "nothing was created". */
  onClose: () => void
  title: string
  /** Small line under the title: what this whole flow is for, e.g. "Playing for 10 TRX". */
  subtitle?: string
  /** Present ⇒ a back arrow is drawn. Absent ⇒ this is the first step. */
  onBack?: () => void
  /**
   * Changes whenever the body does.
   *
   * 🩸 Without it the trap has a hole: moving to the next step unmounts the button that was focused,
   * focus falls back to `<body>` — which is OUTSIDE the panel — and the Tab handler below never fires
   * again, so the next Tab walks into the page behind the overlay. Focus is re-placed on every change
   * of this value, which is why it is a required-in-practice prop rather than a nicety.
   */
  stepKey?: string | number
  children: React.ReactNode
}

export default function GameDialog({ open, onClose, title, subtitle, onBack, stepKey, children }: GameDialogProps) {
  const t = useTranslations('common')
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [mounted, setMounted] = useState(false)

  useEffect(() => setMounted(true), [])

  // ── the session: who opened it, the page behind it, and where focus goes back to ──
  useEffect(() => {
    if (!open) return
    opener.current = document.activeElement as HTMLElement | null

    // Saved and restored rather than assumed to be `visible`: the table sets `overflow: hidden` on the
    // body while a match is on screen, and stomping that would silently unlock the page behind it.
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      document.body.style.overflow = prevOverflow
      opener.current?.focus?.()
    }
  }, [open])

  // ── focus placement: on open AND on every step ──
  //
  // The BODY first, then the panel. Searching the whole panel put focus on the back arrow on every
  // step that has one, because the header comes first in the DOM — predictable, but it means arriving
  // at a step already pointed at the way out. The body's first control is what the step is FOR.
  //
  // The panel itself is focusable (tabIndex -1), so a step with no controls at all still lands focus
  // inside the trap and announces its title, instead of leaving it on whatever the overlay covered.
  // 🩸 That fallback is load-bearing: focus outside the panel is exactly the hole the Tab handler
  // cannot close, which is why this effect re-runs on every `stepKey`.
  useEffect(() => {
    if (!open) return
    const body = panel.current?.querySelector<HTMLElement>('.gd-body')
    const first = body?.querySelector<HTMLElement>(FOCUSABLE)
      ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? panel.current)?.focus()
  }, [open, stepKey])

  // Escape listens on the DOCUMENT, not on the panel.
  //
  // 🩸 A handler bound to the panel only fires while focus is inside it, which is exactly the state
  // that fails when something unexpected steals focus — i.e. the case you most want Escape to rescue.
  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('keydown', onEsc, true)
    return () => document.removeEventListener('keydown', onEsc, true)
  }, [open, onClose])

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return

    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
      .filter((el) => el.offsetParent !== null || el === document.activeElement)
    if (items.length === 0) { e.preventDefault(); return }

    const firstEl = items[0]
    const lastEl = items[items.length - 1]
    if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus() }
    else if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus() }
    // No dependencies: this reads only the DOM and its own event. `onClose` was listed and never used,
    // and because the caller passes an inline arrow that meant re-creating the handler on every render
    // of the page behind the dialog.
  }, [])

  if (!mounted || !open) return null

  return createPortal(
    <div className="gd-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div
        ref={panel}
        className="gd-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="gd-head">
          {onBack
            ? (
              <button type="button" className="gd-icon" onClick={onBack} aria-label={t('back')}>
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
              </button>
            )
            : <span className="gd-icon gd-icon-ghost" aria-hidden="true" />}

          <div className="gd-titles">
            <h2 className="gd-title" id={titleId}>{title}</h2>
            {subtitle && <p className="gd-sub">{subtitle}</p>}
          </div>

          <button type="button" className="gd-icon" onClick={onClose} aria-label={t('close')}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className="gd-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * One large choice inside a dialog step. A title, a sentence saying what pressing it actually does,
 * and a chevron — because "Quick game" and "Play a friend" differ in ways the two words do not carry.
 */
export function GameDialogChoice({
  icon, title, note, onClick, tone = 'plain', disabled,
}: {
  icon?: React.ReactNode
  title: string
  note?: string
  onClick: () => void
  tone?: 'plain' | 'primary'
  disabled?: boolean
}) {
  return (
    <button type="button" className={`gd-choice gd-choice-${tone}`} onClick={onClick} disabled={disabled}>
      {icon && <span className="gd-choice-ic" aria-hidden="true">{icon}</span>}
      <span className="gd-choice-txt">
        <span className="gd-choice-t">{title}</span>
        {note && <span className="gd-choice-n">{note}</span>}
      </span>
      <svg className="gd-choice-go" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 5l7 7-7 7" />
      </svg>
    </button>
  )
}
