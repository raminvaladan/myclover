'use client'

import { useEffect } from 'react'

/**
 * MY CLOVER — "the page under the dashboard header is dark".
 *
 * The dashboard is ivory and this app has no dark mode, so the header's icons are **dark PNGs**. A
 * page that paints its own deep-forest background (the games hub, the backgammon lobby) leaves those
 * icons dark-on-dark and effectively invisible — which is exactly what Ramin reported on `/play`.
 * The rules that fix it live next to `.db-hbtn` in `dashboard.css`, because that is where the thing
 * being corrected is defined and the group layout always loads it.
 *
 * ── Why a body class and not `:has()` ────────────────────────────────────────────────────────────
 * `body:has(.hub)` reads better and makes the whole document a re-evaluation candidate on every DOM
 * mutation inside it — a price paid continuously to answer a question whose answer changes twice per
 * visit. The table already made this call for the same reason (`play.css`, `body.bgx-playing`).
 *
 * ── Why a hook and not four lines in each page ───────────────────────────────────────────────────
 * The class name has to match the stylesheet exactly, and a second copy of a magic string is how a
 * third dark page ends up half-fixed. There is one spelling of it, here.
 */
export function useDarkDashboard() {
  useEffect(() => {
    document.body.classList.add('db-dark')
    // Removed on the way out, so the ivory pages are untouched.
    return () => document.body.classList.remove('db-dark')
  }, [])
}
