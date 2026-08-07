'use client'

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useLocale, useTranslations } from 'next-intl'
import { useAnchoredPopup } from '@/lib/ui/use-anchored-popup'

/** Never fires — this store never changes, so the snapshot alone carries the answer. */
const NEVER_CHANGES = () => () => {}

/** The platform is adults-only (Terms §"Eligibility"). One constant, imported by every caller. */
export const MIN_AGE = 18
/** Oldest selectable year. Nobody's birth year is further back than this. */
const MAX_AGE = 120

/**
 * A date of birth is a CALENDAR DATE, not an instant — so the value is a plain `YYYY-MM-DD`
 * string and it is never round-tripped through `new Date(string)`, which parses ISO dates as
 * **UTC** and hands back the previous day to everyone west of Greenwich. Every Date built here
 * goes through the numeric constructor, which is local.
 */
export function parseISODate(v: string): { y: number; mo: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '')
  if (!m) return null
  const y = +m[1], mo = +m[2] - 1, d = +m[3]
  const probe = new Date(y, mo, d)
  // Rejects 2001-02-30 and friends, which the regex happily accepts.
  if (probe.getFullYear() !== y || probe.getMonth() !== mo || probe.getDate() !== d) return null
  return { y, mo, d }
}

const iso = (y: number, mo: number, d: number) =>
  `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const isoOf = (d: Date) => iso(d.getFullYear(), d.getMonth(), d.getDate())

/** Completed years lived, as a human counts them (birthday-inclusive). `null` if unparseable. */
export function ageFrom(value: string, now: Date = new Date()): number | null {
  const p = parseISODate(value)
  if (!p) return null
  let age = now.getFullYear() - p.y
  const hadBirthday =
    now.getMonth() > p.mo || (now.getMonth() === p.mo && now.getDate() >= p.d)
  if (!hadBirthday) age -= 1
  return age
}

/** The single gate every caller asks. A missing or malformed date is NOT an adult. */
export function isAdult(value: string, now: Date = new Date()): boolean {
  const age = ageFrom(value, now)
  return age !== null && age >= MIN_AGE
}

/** The latest date of birth that still clears the gate — the youngest legal adult, today. */
function cutoffDate(now: Date): Date {
  return new Date(now.getFullYear() - MIN_AGE, now.getMonth(), now.getDate())
}

type Pane = 'days' | 'months' | 'years'

/**
 * Date-of-birth picker for the auth pages.
 *
 * ── 🩸 Why this is not `<input type="date">`, and why it is not {@link DateTimePicker} either ─────
 * A native date input opens a calendar the **operating system** draws — its own colours, its own
 * size, on a page whose whole point is that it looks like MY CLOVER. That lesson is already paid
 * for (see `components/ui/Listbox.tsx`). And the app's existing `DateTimePicker` steps a month at a
 * time, which is right for "when does this lottery draw" and absurd for a birth date: 1994 is 380
 * clicks away.
 *
 * So this uses the pane pattern instead — tap the header and the grid becomes years, then months,
 * then days. Three taps to any date in the last 120 years, no scrolling contest, and the whole
 * control stays inside the auth theme.
 *
 * The eligibility line is the other half of the job: dates after the 18th-birthday cutoff stay
 * **selectable but marked**, so a minor gets an explanation instead of a control that silently
 * refuses to respond.
 *
 * 🩸 The styles live in `app/(auth)/auth.css` under `.bdp*`, NOT in a `<style>` here. Shipping them
 * inline — the way `DateTimePicker` does — left /register as a permanent spinner, because React 19
 * treats `<style>` as a hoistable resource and the page's Suspense boundary never resolved. The
 * full story is in the comment above those rules. It also means this control is dressed by the auth
 * stylesheet: rendering it outside `.au` gives you working markup with no theme.
 */
export default function BirthDatePicker({
  value,
  onChange,
  invalid = false,
  id,
  ariaLabel,
  placeholder,
}: {
  /** `YYYY-MM-DD`, or '' for nothing chosen. */
  value: string
  onChange: (v: string) => void
  invalid?: boolean
  id?: string
  ariaLabel?: string
  placeholder?: string
}) {
  const locale = useLocale()
  const t = useTranslations('birthDate')
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>('days')
  /**
   * "Has this hydrated?" — false on the server, true in the browser, with no effect and no state.
   *
   * 🩸 It was `useState(false)` flipped from a `requestAnimationFrame` (the trick DateTimePicker
   * uses to satisfy `react-hooks/set-state-in-effect`). A tab that is not compositing never runs
   * rAF, so the flag stayed false forever and everything behind it silently vanished. The two
   * snapshots below say the same thing without depending on a frame ever being painted.
   *
   * Only the age chip needs it: the server renders this page in the box's timezone and the browser
   * in the user's, so an age computed during SSR is a hydration mismatch waiting for the first
   * user who is a day either side of a birthday.
   */
  const mounted = useSyncExternalStore(NEVER_CHANGES, () => true, () => false)
  const rootRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const yearsRef = useRef<HTMLDivElement>(null)

  useAnchoredPopup(open, rootRef, popRef, { gap: 8, minHeight: 300 })

  const sel = parseISODate(value)
  const now = new Date()
  const thisYear = now.getFullYear()

  /** The month the grid is showing. Opens on the selection, else ~a generation back. */
  const [view, setView] = useState(() =>
    sel ? { y: sel.y, mo: sel.mo } : { y: new Date().getFullYear() - 25, mo: new Date().getMonth() },
  )
  /** Keyboard cursor inside the day grid (roving focus), as `YYYY-MM-DD`. */
  const [cursor, setCursor] = useState<string | null>(null)

  /**
   * Opening re-homes the grid on the current selection. It has to happen somewhere: picking a
   * trailing day of the previous month (the greyed cells) moves the value out of the month on
   * screen, and reopening would otherwise show a calendar with no selection visible. Doing it in
   * the click handler rather than an effect keeps it a plain event — no `set-state-in-effect`,
   * no extra render pass — and every external change to `value` is followed by a click here anyway.
   */
  const toggle = () => {
    if (!open && sel) setView({ y: sel.y, mo: sel.mo })
    setOpen(o => !o)
    setPane('days')
    setCursor(null)
  }

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const inRoot = rootRef.current?.contains(e.target as Node)
      const inPop = popRef.current?.contains(e.target as Node)
      if (!inRoot && !inPop) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setPane('days') } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Scroll the chosen year into the middle of the year pane when it opens.
  useEffect(() => {
    if (pane !== 'years') return
    yearsRef.current?.querySelector('[data-on="1"]')?.scrollIntoView({ block: 'center' })
  }, [pane])

  // ── localized names ────────────────────────────────────────────────────────
  const monthsLong = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { month: 'long' })
    return Array.from({ length: 12 }, (_, i) => f.format(new Date(2023, i, 1)))
  }, [locale])
  const monthsShort = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { month: 'short' })
    return Array.from({ length: 12 }, (_, i) => f.format(new Date(2023, i, 1)))
  }, [locale])
  const weekdays = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { weekday: 'narrow' })
    // 2023-01-01 was a Sunday.
    return Array.from({ length: 7 }, (_, i) => f.format(new Date(2023, 0, 1 + i)))
  }, [locale])

  // ── the 6×7 grid for the visible month ────────────────────────────────────
  const cells = useMemo(() => {
    const first = new Date(view.y, view.mo, 1)
    const start = new Date(first)
    start.setDate(1 - first.getDay())
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      return d
    })
  }, [view])

  /**
   * 🩸 These are NOT gated on `mounted`, and that was a real bug for one build. Gating them meant
   * `todayIso` was `''` before the mount flag flipped — and `key > ''` is true for every date, so
   * EVERY DAY IN THE CALENDAR RENDERED DISABLED. It survived review because the flag is set from
   * `requestAnimationFrame`, which normally fires before anyone can click; a browser tab that is
   * not compositing never fires it at all, and the whole control was dead.
   *
   * There is nothing to guard here anyway: the popup only exists while `open`, and `open` requires
   * a click, so none of this is ever evaluated during SSR. The one place a server/client clock
   * difference could show is the age chip on the trigger — that keeps the `mounted` guard.
   */
  const todayIso = isoOf(now)
  const cutoffIso = isoOf(cutoffDate(now))
  const age = ageFrom(value, now)
  const eligible = age !== null && age >= MIN_AGE

  const label = sel
    ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'long', year: 'numeric' })
        .format(new Date(sel.y, sel.mo, sel.d))
    : ''

  const commit = (d: Date) => {
    onChange(isoOf(d))
    setCursor(null)
    setOpen(false)
    setPane('days')
  }

  const shiftMonth = (by: number) => {
    setView(v => {
      const n = new Date(v.y, v.mo + by, 1)
      return { y: n.getFullYear(), mo: n.getMonth() }
    })
  }

  // Arrow-key navigation over the day grid — a themed control a keyboard cannot drive is a
  // downgrade wearing better colours (same rule as Listbox).
  const onGridKey = (e: React.KeyboardEvent) => {
    const base = cursor ? parseISODate(cursor) : sel
    const from = base ? new Date(base.y, base.mo, base.d) : new Date(view.y, view.mo, 1)
    const step = (days: number, months = 0) => {
      e.preventDefault()
      const n = new Date(from.getFullYear(), from.getMonth() + months, from.getDate() + days)
      if (n > now || n.getFullYear() < thisYear - MAX_AGE) return
      setCursor(isoOf(n))
      setView({ y: n.getFullYear(), mo: n.getMonth() })
    }
    switch (e.key) {
      case 'ArrowLeft': return step(-1)
      case 'ArrowRight': return step(1)
      case 'ArrowUp': return step(-7)
      case 'ArrowDown': return step(7)
      case 'PageUp': return step(0, -1)
      case 'PageDown': return step(0, 1)
      case 'Enter':
      case ' ':
        if (cursor) { e.preventDefault(); const c = parseISODate(cursor)!; commit(new Date(c.y, c.mo, c.d)) }
        return
    }
  }

  useEffect(() => {
    if (!cursor || pane !== 'days') return
    ;(gridRef.current?.querySelector('[data-cursor="1"]') as HTMLElement | null)?.focus()
  }, [cursor, pane])

  return (
    <div className={`bdp${invalid ? ' bdp--err' : ''}`} ref={rootRef}>
      <button
        type="button"
        id={id}
        className={`bdp-field${open ? ' is-open' : ''}${label ? ' has-val' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="bdp-ico" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4.5" width="18" height="17" rx="3.5" /><path d="M16 2.5v4M8 2.5v4M3 10h18" />
          </svg>
        </span>
        <span className="bdp-txt">
          {label
            ? <span className="bdp-val">{label}</span>
            : <span className="bdp-ph">{placeholder || t('placeholder')}</span>}
        </span>
        {mounted && age !== null && (
          <span className={`bdp-age${eligible ? ' ok' : ' no'}`}>{t('age', { n: age })}</span>
        )}
        <svg className="bdp-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {/*
        🩸 PORTALLED TO <body>, and both reasons are in `.au-split` — the card this field sits in:

          .au-split { overflow: hidden;                       ← clips the calendar away entirely
                      backdrop-filter: blur(18px) ... }       ← makes it the containing block for
                                                                 position:fixed descendants

        The second is the one that hides rather than merely trims. `useAnchoredPopup` writes VIEWPORT
        coordinates, and a fixed element inside a backdrop-filtered ancestor resolves them against that
        ancestor instead — measured on the real stylesheet: asked for 680,188 and landed at 1112,248,
        off by exactly the card's own origin. Then overflow:hidden clipped what was left. The field
        looked like it did nothing at all.

        A portal fixes both at once: <body> has no clipping ancestor and no containing block, so the
        hook's coordinates mean what they say. `mounted` keeps it off the server, where there is no
        document — it is the hydration-safe flag above, NOT a rAF one; see the note on it.
      */}
      {open && mounted && createPortal(
        <div className="bdp-pop" ref={popRef} role="dialog" aria-label={ariaLabel || t('placeholder')}>
          {/* header — the label is a button: it is how you get to years without scrolling */}
          <div className="bdp-head">
            <button type="button" className="bdp-nav" aria-label={t('prevMonth')}
              disabled={pane !== 'days'} onClick={() => shiftMonth(-1)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M15 6l-6 6 6 6" /></svg>
            </button>
            <button type="button" className={`bdp-caption${pane !== 'days' ? ' is-open' : ''}`}
              onClick={() => setPane(p => (p === 'days' ? 'years' : 'days'))}>
              <span>{pane === 'years' ? t('year') : pane === 'months' ? String(view.y) : `${monthsLong[view.mo]} ${view.y}`}</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            <button type="button" className="bdp-nav" aria-label={t('nextMonth')}
              disabled={pane !== 'days'} onClick={() => shiftMonth(1)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
            </button>
          </div>

          {/* ── years ── */}
          {pane === 'years' && (
            <div className="bdp-years" ref={yearsRef}>
              {Array.from({ length: MAX_AGE + 1 }, (_, i) => thisYear - i).map(y => (
                <button key={y} type="button" data-on={view.y === y ? '1' : undefined}
                  className={`bdp-cell${view.y === y ? ' sel' : ''}${y > thisYear - MIN_AGE ? ' na' : ''}`}
                  onClick={() => { setView(v => ({ ...v, y })); setPane('months') }}>
                  {y}
                </button>
              ))}
            </div>
          )}

          {/* ── months ── */}
          {pane === 'months' && (
            <div className="bdp-months">
              {monthsShort.map((m, i) => (
                <button key={m} type="button"
                  className={`bdp-cell${view.mo === i ? ' sel' : ''}`}
                  disabled={new Date(view.y, i, 1) > now}
                  onClick={() => { setView(v => ({ ...v, mo: i })); setPane('days') }}>
                  {m}
                </button>
              ))}
            </div>
          )}

          {/* ── days ── */}
          {pane === 'days' && (
            <>
              <div className="bdp-wd" aria-hidden="true">
                {weekdays.map((w, i) => <span key={i}>{w}</span>)}
              </div>
              <div className="bdp-grid" ref={gridRef} role="grid" onKeyDown={onGridKey}>
                {cells.map((d, i) => {
                  const key = isoOf(d)
                  const inMonth = d.getMonth() === view.mo
                  const future = key > todayIso
                  const minor = key > cutoffIso        // born after the cutoff ⇒ under 18 today
                  const isSel = !!sel && key === iso(sel.y, sel.mo, sel.d)
                  const isCursor = cursor === key || (!cursor && isSel)
                  return (
                    <button
                      key={i}
                      type="button"
                      role="gridcell"
                      aria-selected={isSel}
                      data-cursor={isCursor ? '1' : undefined}
                      tabIndex={isCursor ? 0 : -1}
                      disabled={future}
                      title={minor && !future ? t('underage') : undefined}
                      className={`bdp-day${isSel ? ' sel' : ''}${!inMonth ? ' out' : ''}${key === todayIso ? ' today' : ''}${minor && !future ? ' na' : ''}`}
                      onClick={() => commit(d)}
                    >
                      {d.getDate()}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {/* footer — the verdict, in words, the moment a date exists */}
          <div className="bdp-foot">
            {age === null ? (
              <span className="bdp-hint">{t('hint')}</span>
            ) : (
              <span className={`bdp-verdict${eligible ? ' ok' : ' no'}`}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {eligible ? <path d="M4 12.5l5.5 5.5L20 7" /> : <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.4v.1" /></>}
                </svg>
                {eligible ? t('eligible') : t('underage')}
              </span>
            )}
            {!!value && (
              <button type="button" className="bdp-clear" onClick={() => { onChange(''); setCursor(null) }}>
                {t('clear')}
              </button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
