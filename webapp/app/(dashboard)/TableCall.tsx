'use client'

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import { tournamentApi, type TableCall } from '@/lib/games/tournaments'

/**
 * «The call» — the app carrying a player's obligation with them, on every authed page.
 *
 * ── The hole this fills ──────────────────────────────────────────────────────────────────────────
 * Ramin described it exactly: somebody registers for a tournament, sees that it has not started, and
 * closes the page. They come back later — and nothing in this app tells them where to be. A
 * tournament is the one thing here that puts a person on a clock <b>they did not start</b>: the
 * engine opens a round without anybody pressing anything, deals a board, and a presence window of a
 * few minutes begins. Miss it and the match is awarded to the opponent.
 *
 * Until now exactly two surfaces knew: the tournament's own page — the page a lost player cannot
 * find — and a notification bell they have to decide to open, which carries no clock. Everywhere
 * else in the app was silent while the window ran down.
 *
 * ── Why this is one object and not a notification ────────────────────────────────────────────────
 * A notification is a record of something that happened. This is a <b>standing state</b>: it is true
 * for as long as the board is undealt-with, it has a deadline that moves every second, and it stops
 * being true the moment the player sits down. Those are different lifetimes, and rendering the second
 * out of the first is how you end up with a stale red banner nobody can dismiss.
 *
 * 🚨 So the notification is only ever used as a <b>hint to re-ask</b>. Every push refetches
 * `GET /games/tournaments/my-call`, which is the single source of truth for both the deadline and
 * whether the call still stands. The deadline is deliberately NOT copied into the notification's
 * payload: two places holding a forfeit time is one place too many.
 *
 * ── Three ways it stays true, because one is not enough ──────────────────────────────────────────
 * Realtime is the fast path, and this section has already paid for trusting it alone: a channel dies
 * silently on a JWT expiry once an hour, and DELIVERED is not the same as "the UI updated". So:
 * realtime push → refetch · every return to the tab → refetch · and a slow poll underneath, which is
 * the only thing that discovers a call that arrived while the socket was dead.
 */

/* ───────────────────────── the clock ─────────────────────────
 *
 * ONE second-resolution clock for the whole page, in the shape `TournamentsClient` established.
 * `Date.now()` in a render body is impure — eslint's `react-hooks/purity` refuses it and it would
 * differ between the server render and the first client render — and `setNow(Date.now())` at the top
 * of an effect is a synchronous setState in an effect body, which `react-hooks/set-state-in-effect`
 * refuses. Neither is caught by `next build`.
 *
 * Seconds, not minutes, because this one counts down a forfeit window. The store is lazy: the
 * interval starts with the first subscriber and stops with the last, so an app with nothing on the
 * clock ticks nothing at all.
 */
let clockNow = 0
const clockSubs = new Set<() => void>()
let clockTimer: ReturnType<typeof setInterval> | null = null

function subscribeToClock(notify: () => void): () => void {
  clockSubs.add(notify)
  if (clockTimer === null) {
    clockNow = Date.now()
    clockTimer = setInterval(() => {
      clockNow = Date.now()
      clockSubs.forEach((fn) => fn())
    }, 1000)
  }
  return () => {
    clockSubs.delete(notify)
    if (clockSubs.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }
}
const clockSnapshot = () => clockNow
/** 0 on the server, which every reader treats as "I do not know what time it is". */
const clockServerSnapshot = () => 0

/* ───────────────────────── the state ───────────────────────── */

/** How often to re-ask when realtime has told us nothing. The backstop, not the mechanism. */
const POLL_MS = 60_000

interface TableCallState {
  call: TableCall | null
  refresh: () => void
}

/**
 * Defaults to "nothing", and that is load-bearing: `Header` is ALSO rendered by the public
 * `app/[locale]/(app)` shell, which has no provider above it. A context with no default would make
 * the header throw on the marketing pages.
 */
const Ctx = createContext<TableCallState>({ call: null, refresh: () => {} })

/** What the header pill reads. Safe to call anywhere — outside a provider it is simply null. */
export function useTableCall(): TableCallState {
  return useContext(Ctx)
}

/** The two kinds that may take over the screen: a board exists and a clock is on it. */
function isUrgent(call: TableCall | null): boolean {
  return call?.kind === 'seat_now' || call?.kind === 'resume'
}

export function TableCallProvider({ children }: { children: React.ReactNode }) {
  const [call, setCall] = useState<TableCall | null>(null)
  const [userId, setUserId] = useState('')

  const load = useCallback(async () => {
    try {
      setCall(await tournamentApi.myCall())
    } catch {
      // Signed out, offline, or the API is unreachable. A player who is owed nothing and a player we
      // could not ask look the same from here, and the failure direction has to be "say nothing":
      // a bar that appeared on an error would be a forfeit warning invented by a network problem.
    }
  }, [])

  /**
   * The first ask, and who is asking — one effect, because they are one question on a page load.
   *
   * 🩸 The async IIFE with an `alive` flag is this app's standard shape and it is not stylistic:
   * `useEffect(() => { void load() }, [load])` puts a setState lexically in an effect body, which
   * `react-hooks/set-state-in-effect` refuses — and neither `tsc` nor `next build` says a word about
   * it. It was caught here by running eslint, exactly as the webapp's own scar says to.
   *
   * 🩸 `getSession()`, never `getUser()`. This provider mounts on EVERY authed page, and `getUser()`
   * is a network round-trip to Supabase where `getSession()` reads local storage. The header already
   * pays that cost once; the whole app should not pay it again on every navigation.
   */
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession()
        if (alive && session?.user?.id) setUserId(session.user.id)
      } catch { /* signed out — nothing to watch */ }
      if (alive) await load()
    })()
    return () => { alive = false }
  }, [load])

  // The fast path. Any tournament notification means something about this player's position may have
  // changed — so re-ask rather than trying to read the answer out of the push.
  useRealtimeChannel('table-call', !!userId, [
    { event: 'INSERT', table: 'notifications', filter: `user_id=eq.${userId}`, handler: () => void load() },
  ], load)

  useResyncOnVisible(!!userId, () => void load())

  // The backstop. Realtime can be dead without saying so, and this is the only thing that discovers
  // a board dealt while the socket was down.
  useEffect(() => {
    if (!userId) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [userId, load])

  const value = useMemo<TableCallState>(() => ({ call, refresh: () => void load() }), [call, load])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/* ───────────────────────── the bar ───────────────────────── */

/**
 * The loud one. Fixed to the bottom on every width — above the mobile nav, clear of the sidebar —
 * because the bottom of the screen is where a thumb already is and because the top-right corner is
 * occupied by `.db-topbar` at every width.
 *
 * 🚫 <b>It cannot be dismissed while the clock runs.</b> It COLLAPSES to a bead that still carries
 * the countdown, and that is the whole of the concession: a dismiss button on a forfeit clock is a
 * control whose only function is to help somebody lose a match they paid to enter.
 */
export function TableCallBar() {
  const t = useTranslations('tournaments.call')
  const { call } = useTableCall()
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)

  /**
   * Silent at the table. A banner telling somebody to go where they already are is noise, and on a
   * phone it would be noise sitting on top of the board — this section's standing rule is that
   * nothing may float over the playing surface.
   */
  const atTheTable = pathname === '/play/backgammon'
  const show = isUrgent(call) && !atTheTable

  useTabTitle(show ? call : null)

  if (!show || !call) return null

  const opponent = call.opponent?.username ?? t('yourOpponent')

  if (collapsed) {
    return (
      <div className="tc-bead-wrap">
        <button type="button" className="tc-bead" onClick={() => setCollapsed(false)}>
          <span className="tc-dot" aria-hidden="true" />
          <Countdown at={call.at} className="tc-bead-time" />
        </button>
      </div>
    )
  }

  return (
    <div className="tc-bar" role="alert">
      <div className="tc-bar-in">
        <span className="tc-mark" aria-hidden="true">
          <span className="tc-dot" />
        </span>

        <div className="tc-txt">
          <p className="tc-t">{call.kind === 'resume' ? t('resumeTitle') : t('seatTitle')}</p>
          <p className="tc-b">
            {t.rich('line', {
              b: (c) => <b>{c}</b>,
              round: call.round ?? 1,
              opponent,
              title: call.title,
            })}
          </p>
        </div>

        {/* The deadline, as the only number on the bar that moves. `seat_now` is the kind that has
            one; a match already under way is governed by its own board clock, not by this. */}
        {call.kind === 'seat_now' && call.at && (
          <div className="tc-clock">
            <Countdown at={call.at} className="tc-clock-v" />
            <span className="tc-clock-l">{t('untilForfeit')}</span>
          </div>
        )}

        {/* 🎯 ONE destination, and it is not a per-match URL: `/play/backgammon` resumes whatever
            match this player is in, and a tournament board is an ordinary match. One entry point,
            no second way in — the same rule the tournament page's own card follows. */}
        <Link className="tc-go" href="/play/backgammon">
          {call.kind === 'resume' ? t('backToBoard') : t('takeSeat')}
        </Link>

        <button type="button" className="tc-fold" onClick={() => setCollapsed(true)}
                aria-label={t('collapse')} title={t('collapse')}>
          ⌄
        </button>
      </div>
    </div>
  )
}

/* ───────────────────────── the header pill ───────────────────────── */

/**
 * The quiet half, and the one that answers the question Ramin actually asked: a player who comes back
 * to the site with no idea where the thing they signed up for lives. It sits in the header beside the
 * bell on every page, says what they are in and when it starts, and goes to the tournament.
 *
 * Deliberately NOT shown for the urgent kinds — the bar has the screen then, and the same fact said
 * twice in two places is a reader wondering whether they are two facts.
 */
export function TableCallPill() {
  const t = useTranslations('tournaments.call')
  const { call } = useTableCall()

  if (!call || isUrgent(call)) return null

  const mark = call.kind === 'appointment' ? '📅'
    : call.kind === 'drawing' ? '🎲'
    : call.kind === 'waiting' ? '⏳'
    : call.kind === 'in_play' ? '🏆'
    : '🎟️'

  // Amber only for the kind with a real appointment on it; everything else is simply information.
  const soon = call.kind === 'appointment'

  return (
    <Link
      className={`tc-pill${soon ? ' is-soon' : ''}`}
      href={`/play/backgammon/tournaments/${call.tournament_id}`}
      title={call.title}
    >
      <span className="tc-pill-mark" aria-hidden="true">{mark}</span>
      <span className="tc-pill-txt">
        <span className="tc-pill-t">{call.title}</span>
        <span className="tc-pill-s">
          {call.kind === 'appointment' && call.at ? <Countdown at={call.at} />
            : call.kind === 'enrolled' && call.at ? <Countdown at={call.at} />
            : t(`state_${call.kind}`)}
        </span>
      </span>
    </Link>
  )
}

/* ───────────────────────── pieces ───────────────────────── */

/**
 * A deadline, counted down. `mm:ss` under an hour — a forfeit window is minutes, and a player
 * reading "0h 4m" has to do arithmetic to find out they have four minutes.
 *
 * Renders the absolute time until the client clock is real, so the server render and the first client
 * render agree. Past the deadline it says so rather than counting up: the sweeper decides a walkover,
 * not this component, and a bar showing "-00:12" would be claiming an outcome it does not know.
 */
function Countdown({ at, className }: { at: string | null; className?: string }) {
  const t = useTranslations('tournaments.call')
  const now = useSyncExternalStore(subscribeToClock, clockSnapshot, clockServerSnapshot)
  if (!at) return null

  const left = new Date(at).getTime() - now
  if (!now) return <span className={className}>{new Date(at).toLocaleTimeString()}</span>
  if (left <= 0) return <span className={className}>{t('timeUp')}</span>

  return <span className={className}>{formatLeft(left)}</span>
}

/** `mm:ss` up to an hour, then `h:mm`, then days. Never a unit the reader has to convert. */
function formatLeft(ms: number): string {
  const total = Math.floor(ms / 1000)
  const s = total % 60
  const m = Math.floor(total / 60) % 60
  const h = Math.floor(total / 3600)
  const pad = (n: number) => String(n).padStart(2, '0')
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`
  return `${pad(m)}:${pad(s)}`
}

/**
 * The countdown in the TAB TITLE — the piece that reaches somebody who is not looking at us.
 *
 * 🎯 This is the honest answer to "they closed the page". While our tab is merely in the background
 * we can still be seen, and a title that reads «⏱ 04:12 — take your seat» is visible from another
 * tab, from the taskbar, and from a phone's tab switcher. (Reaching a genuinely closed browser needs
 * the Notification API and a permission prompt; that is a later, separate decision.)
 *
 * 🩸 The base title is captured ONCE and re-captured on navigation, never on every tick — the naive
 * version saves the title in the effect body, which after one second is saving its own countdown,
 * and restoring then leaves a frozen clock in the tab forever. The marker check makes that
 * impossible rather than merely unlikely.
 */
const TITLE_MARK = '⏱ '

function useTabTitle(call: TableCall | null) {
  const t = useTranslations('tournaments.call')
  const pathname = usePathname()
  const now = useSyncExternalStore(subscribeToClock, clockSnapshot, clockServerSnapshot)
  const baseRef = useRef<string | null>(null)

  // A route change means a new page title underneath ours — forget what we saved rather than
  // restoring a title that belongs to a page the reader has left.
  useEffect(() => { baseRef.current = null }, [pathname])

  const at = call?.at ?? null
  const left = at && now ? new Date(at).getTime() - now : null
  const label = t('tabSeat')

  useEffect(() => {
    if (typeof document === 'undefined') return

    if (!call) {
      if (baseRef.current !== null) { document.title = baseRef.current; baseRef.current = null }
      return
    }
    // Never capture our own output as the base title.
    if (baseRef.current === null && !document.title.startsWith(TITLE_MARK)) {
      baseRef.current = document.title
    }
    document.title = left != null && left > 0
      ? `${TITLE_MARK}${formatLeft(left)} — ${label}`
      : `${TITLE_MARK}${label}`
  }, [call, left, label])

  // Leaving the app entirely (sign-out, a hard navigation) must not leave a stopped clock behind.
  useEffect(() => () => {
    if (typeof document !== 'undefined' && baseRef.current !== null) document.title = baseRef.current
  }, [])

  useAlarmFavicon(!!call)
}

/**
 * A red bead on the tab icon while the clock runs.
 *
 * The title is the sentence; this is what survives a crowded tab bar, where a title is squeezed to a
 * few characters and the icon is all that is left. Drawn as an inline SVG data URI so it costs no
 * request and cannot 404 — the same reason this app self-hosts its Lottie files.
 */
const ALARM_ICON =
  'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<circle cx="16" cy="16" r="15" fill="#E5484D"/>' +
    '<rect x="14" y="7" width="4" height="12" rx="2" fill="#fff"/>' +
    '<circle cx="16" cy="24" r="2.4" fill="#fff"/></svg>')

function useAlarmFavicon(on: boolean) {
  const savedRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]')
    if (!link) return

    if (on) {
      if (savedRef.current === null) savedRef.current = link.getAttribute('href') ?? ''
      link.setAttribute('href', ALARM_ICON)
    } else if (savedRef.current !== null) {
      link.setAttribute('href', savedRef.current)
      savedRef.current = null
    }
  }, [on])

  useEffect(() => () => {
    if (typeof document === 'undefined' || savedRef.current === null) return
    document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.setAttribute('href', savedRef.current)
  }, [])
}
