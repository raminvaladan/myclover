'use client'

import { useEffect, useRef } from 'react'

/**
 * MY CLOVER admin — the dialog shell, once.
 *
 * ── What the copies got wrong (marketplace AD1) ──────────────────────────────────────────────────
 * Every admin modal reimplemented the same five lines: a fixed overlay whose `onClick` closes, an
 * inner panel with `onClick={e => e.stopPropagation()}` so a click inside does not fall through to
 * it, a `×` button, the header, and the footer. Mechanically fine — and every copy was missing the
 * same three things, because they are the parts you only notice when you go looking:
 *
 *   • **Escape did not close it.** Not one copy bound it.
 *   • **The page behind it still scrolled.** On a long user list, spinning the wheel over a dialog
 *     scrolled the table underneath and left the dialog floating over unrelated rows.
 *   • **Focus was never moved into it**, so a keyboard user tabbing after it opened walked the page
 *     behind the overlay — invisible, but still focusable and still clickable by Enter. That is the
 *     one that matters here, because the controls behind an admin dialog move money.
 *
 * Fixing them in seven files was never going to happen; fixing them in the shell is one change.
 *
 * ⚠️ Deliberately NOT a `<dialog>`: the native element's top layer escapes the admin panel's stacking
 * context, and its `::backdrop` cannot read the ivory tokens `.adm-modal-overlay` is built from.
 */
export default function AdminModal({
  title, subtitle, onClose, children, footer, maxWidth,
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
  /** Buttons. Rendered in `.adm-modal-foot`; omit for a dialog with no actions. */
  footer?: React.ReactNode
  maxWidth?: number
}) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)

    // Freeze the page behind the overlay. Restore the ORIGINAL value rather than assuming '' —
    // a nested dialog would otherwise unfreeze the page while the outer one is still open.
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    // Send focus into the dialog, and remember where it came from so closing returns it there.
    const returnTo = document.activeElement as HTMLElement | null
    panelRef.current?.focus()

    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
      returnTo?.focus?.()
    }
  }, [onClose])

  return (
    <div className="adm-modal-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="adm-modal"
        style={maxWidth ? { maxWidth } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" className="adm-modal-x" onClick={onClose} aria-label="Close">×</button>
        <div className="adm-modal-h">
          <h3>{title}</h3>
          {subtitle != null && <p>{subtitle}</p>}
        </div>
        {children}
        {footer != null && <div className="adm-modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
