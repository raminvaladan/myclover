'use client'

import { useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * The confirmation this section asks with, replacing `window.confirm`.
 *
 * ── Why the native one had to go ─────────────────────────────────────────────────────────────────
 * `window.confirm` paints Chrome's own grey box at the top of the viewport, in the browser's
 * language rather than the reader's, with "OK" on an irreversible action that locks a tournament's
 * terms forever. It cannot say what is about to be frozen, cannot colour a destructive press
 * differently from a routine one, and on some mobile browsers can be suppressed entirely — which
 * would silently turn "are you sure?" into "done".
 *
 * ── What this is, and what it deliberately is not ────────────────────────────────────────────────
 * A portal to `document.body`, so no ancestor's `overflow` or `transform` can clip or re-anchor it —
 * the same trap the bracket tooltip hit. It traps nothing and virtualises nothing: it is one dialog
 * with at most two buttons, and a focus-trap library for that is more code than the thing it guards.
 * What it DOES do is the accessible minimum that actually matters: `role="dialog"`, `aria-modal`,
 * focus moved to the confirming button on open and restored on close, Escape to cancel, and a
 * backdrop press that cancels rather than confirms.
 *
 * 🚨 <b>Escape and the backdrop always CANCEL.</b> Every escape hatch out of this dialog must land on
 * the safe side, because the two things it is used for — publishing (which freezes terms) and
 * cancelling a tournament (which cannot be undone) — are both worse to do by accident than to skip.
 */
export default function ConfirmDialog({
  open, title, body, confirmLabel, cancelLabel, tone = 'primary', busy, onConfirm, onCancel,
}: {
  open: boolean
  title: string
  body: string
  confirmLabel: string
  cancelLabel: string
  /** `danger` for anything that cannot be undone. */
  tone?: 'primary' | 'danger'
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  /** Whatever had focus before we stole it, so closing puts the reader back where they were. */
  const returnRef = useRef<Element | null>(null)

  const close = useCallback(() => { if (!busy) onCancel() }, [busy, onCancel])

  useEffect(() => {
    if (!open) return
    returnRef.current = document.activeElement
    // Focus the CONFIRM button rather than the dialog: it is where a keyboard reader expects to be,
    // and Escape is right there as the way out. Deferred a frame because the node is only in the DOM
    // after this effect's render commits on the very first open.
    const raf = requestAnimationFrame(() => confirmRef.current?.focus())

    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('keydown', onKey)
    // The page behind must not scroll under an open dialog.
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      if (returnRef.current instanceof HTMLElement) returnRef.current.focus()
    }
  }, [open, close])

  // `document` does not exist during the server render, and this component is only ever mounted from
  // a client page — the guard is for the first pass, not for a missing browser.
  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div className="cfd-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className={`cfd cfd-${tone}`} role="dialog" aria-modal="true" aria-labelledby="cfd-t">
        <div className="cfd-mark" aria-hidden="true">{tone === 'danger' ? '⚠' : '🏆'}</div>
        <h2 className="cfd-title" id="cfd-t">{title}</h2>
        <p className="cfd-body">{body}</p>
        <div className="cfd-row">
          <button type="button" className="tn-btn tn-btn-quiet" onClick={close} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={`tn-btn ${tone === 'danger' ? 'tn-btn-danger cfd-go-danger' : 'tn-btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
