'use client'

/**
 * MY CLOVER — the live backgammon table.
 *
 * The first place a human plays a real game. It owns three things and nothing else: the socket, what
 * the player has picked up, and how to draw a clock that ticks between messages.
 *
 * ── What this component deliberately does NOT do ─────────────────────────────────────────────────
 * It does not know the rules. Not one line here decides whether a move is legal, whose turn it is, or
 * who won — every one of those arrives in the snapshot, computed by the C# engine. `legalMoves` is
 * FILTERED for display (which targets light up for the checker you picked up) and never extended. That
 * is what makes the anti-cheat story simple enough to state in a sentence: a modified client can send
 * whatever it likes and the server will refuse it, because the server never asked the client anything.
 *
 * The same is true of the two conveniences added with the redesign. Auto-roll presses the roll button
 * at the moment the player would have; auto-move sends a move the server had already listed as the
 * only legal one. Neither computes anything the server did not compute first, which is why they are
 * device preferences rather than match settings.
 *
 * The board itself stays a pure presenter. It takes a position and some callbacks; it holds no game.
 * Everything below is the layer that turns a socket into those props.
 *
 * ── The table is a full-screen application, and the lobby is a page ──────────────────────────────
 * Once a match exists the dashboard's sidebar, header and bottom nav are hidden and the table takes
 * the whole viewport with nothing to scroll — the `bgx-playing` class this sets on `<body>`. That is
 * not a flourish: a board that scrolls is a board where the checker you are dragging leaves the
 * screen, and a clock you have to scroll to is a clock you will lose a match to. The lobby, which is
 * a list and genuinely wants to scroll, stays inside the dashboard.
 *
 * ── This component owns a clock, so it must not own a render ─────────────────────────────────────
 * It repaints five times a second. The board does not depend on the clock, so it is memoized and
 * every prop crossing into it is stabilised; the ticks stop at its edge. That is load-bearing, not
 * tidiness — see the note above the board's props.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { useTableSound } from '@/components/games/backgammon/useTableSound'
import { useTablePrefs } from '@/components/games/backgammon/useTablePrefs'
import {
  PlayerChip,
  ResultCard,
  Sheet,
  TableMenu,
  type MenuSwitch,
  type ResultSummary,
} from '@/components/games/backgammon/TableChrome'
import Avatar from '@/components/ui/Avatar'
import {
  BAR_POINT,
  OFF_POINT,
  parseBoard,
  pipCount,
  type Board,
  type Side,
} from '@/lib/games/backgammon-board'
import {
  newStage,
  withLanded,
  withOptimistic,
  withRefusal,
  withTarget,
  type Stage,
} from '@/lib/games/backgammon-flight'
import {
  GameConnection,
  matchApi,
  type ConnectionPhase,
  type GameRegistryEntry,
  type LobbyChallenge,
  type MatchMove,
  type FinishedGame,
  type MatchCube,
  type MatchSnapshot,
  type PlayerStats,
} from '@/lib/games/game-connection'
import { NETWORK_FEE_SUN, stakeLadder, stakeTerms } from '@/lib/games/registry'
import GameDialog, { GameDialogChoice } from '@/components/games/GameDialog'
import { useDarkDashboard } from '../../useDarkDashboard'
import './play.css'

const SLUG = 'backgammon'

/** sun → TRX for display. Never for arithmetic that decides money — that is all integer sun, server-side. */
const trx = (sun: number) => (sun / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })

/** A board to draw while the first snapshot is in flight — never a position anyone can act on. */
const OPENING = 'pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0'

/**
 * Shared empties, so "nothing to do" is the SAME array every render.
 *
 * A fresh `[]` is a new reference, and a new reference on a memoized child's prop is a re-render. On
 * this page "it is not your turn" is the common case, which means the naive `: []` would defeat the
 * board's memo exactly when the clock is ticking hardest.
 */
const NO_MOVES: MatchMove[] = []
const EMPTY_TARGETS: number[] = []

/**
 * A `useSyncExternalStore` subscription to something that cannot change: the page's own origin.
 *
 * Module-level so the reference is stable — an inline `() => () => {}` would re-subscribe on every
 * render, which is the one way to make a store this static expensive. Lobby redesign Phase 5.
 */
const NEVER_CHANGES = () => () => {}

/**
 * Translated names for the speed presets this platform ships. Lobby redesign Phase 4.
 *
 * A MAP rather than a translated list, because the list itself comes from the server and an operator
 * can add a preset this build has never heard of. An unknown name is shown as its own name — which is
 * honest and readable — instead of rendering a missing translation key at somebody mid-invitation.
 * `standard` is always present; the other two are what the Phase 4 migration seeds.
 */
const SPEED_LABEL_KEYS: Record<string, string> = {
  speed: 'lobby.speedFast',
  standard: 'lobby.speedStandard',
  casual: 'lobby.speedCasual',
}

export default function PlayBackgammonClient() {
  const t = useTranslations('games')
  const params = useSearchParams()

  const [snapshot, setSnapshot] = useState<MatchSnapshot | null>(null)
  const [phase, setPhase] = useState<ConnectionPhase>('closed')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [rotated, setRotated] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)
  const [game, setGame] = useState<GameRegistryEntry | null>(null)
  /** Which of the registry's three answers we have — see the fetch below. Phase 6. */
  const [gameState, setGameState] = useState<'loading' | 'ready' | 'unreachable'>('loading')
  /** Bumped by the lobby's Retry. A counter rather than a boolean, so a second press re-runs. */
  const [registryAttempt, setRegistryAttempt] = useState(0)
  const [sheet, setSheet] = useState<'menu' | 'info' | null>(null)
  const [resultSeen, setResultSeen] = useState<string | null>(null)
  /**
   * The game that just ended inside a match, held on screen for a moment. Match play, Phase 5.
   *
   * Without it a multi-game match reads as a series of unexplained fresh boards: your checkers are
   * suddenly back on the bar points and nothing said you won anything. Null the rest of the time, and
   * never shown for the game that ends the MATCH — the result card is what speaks then.
   */
  const [gameEnded, setGameEnded] = useState<GameEndedPanel | null>(null)
  /** An open challenge of this player's own, held but NOT resumed — the lobby shows it. */
  const [pending, setPending] = useState<MatchSnapshot | null>(null)

  const connection = useRef<GameConnection | null>(null)
  const sound = useTableSound()
  const prefs = useTablePrefs()

  /**
   * The clock between messages.
   *
   * `receivedAt` is written when a snapshot lands and read by the ticker — both are events, never
   * render. `elapsed` is plain state, so the render that draws the clock is pure and the React
   * compiler can do its job. The tempting shortcut (`Date.now()` straight in the render body) makes
   * every re-render produce a different number for reasons unrelated to the clock.
   */
  const receivedAt = useRef(0)
  const [elapsed, setElapsed] = useState(0)

  /**
   * What the board is SHOWING — see the flight machinery further down for the whole argument.
   *
   * Declared up here because the socket handler feeds it: a new position from the server is one of the
   * four events that can change what is on screen, and all four are event handlers rather than effects.
   */
  const [stage, setStage] = useState<Stage>(() => newStage(parseBoardOr(undefined)))

  /* ── the socket ───────────────────────────────────────────────────────────── */

  const attach = useCallback((matchId: string) => {
    connection.current?.stop()
    const conn = new GameConnection(matchId, {
      onState: (next) => {
        receivedAt.current = Date.now()
        setElapsed(0)

        // A game inside the match just ended — the SERVER says so, on the one message that announces
        // it. Phase 5 inferred this from the change in the score and named the result from the points;
        // Phase 8's cube made 2 points mean either a gammon or a doubled normal game, so the server now
        // sends the kind. Not shown when the MATCH is over: the result card owns that moment, and two
        // panels would fight over the same screen.
        if (next.lastGame && !next.matchOver) setGameEnded(next.lastGame)

        setSnapshot(next)
        // The position on screen walks toward this one, animating a single-move gap and jumping any
        // other. `withTarget` is pure and does the whole decision — see the flight section below.
        setStage((cur) => withTarget(cur, parseBoardOr(next.board)))
        // Anything the server just decided invalidates what was picked up: the turn may have passed,
        // the dice may have been spent, the move may have been refused. Clearing it here means there is
        // exactly one place a stale selection can survive, and it does not.
        setSelected(null)
        // A fresh snapshot supersedes whatever went wrong last time. The server does NOT broadcast on a
        // refused action, so a rejection message stays on screen until something actually changes.
        setError(next.problem ?? '')
      },
      onPhase: setPhase,
      onError: (message) => {
        setError(message)
        /**
         * 🚨 **The refusal path, and it is the whole of it.** `act()` reports a rejected move here and
         * sends no snapshot, so this is the explicit signal that an optimistic flight lost its bet.
         * Dropping it puts the checker back where it started — which it never actually left, because
         * the flight was drawn over a board the server had not moved. There is no position to roll
         * back, and so no frame in which the board disagreed with the transcript.
         *
         * Only optimistic flights: one derived from a snapshot describes a move that has already
         * happened, and an unrelated error must not erase it.
         */
        setStage(withRefusal)
      },
    })
    connection.current = conn
    void conn.start()
  }, [])

  /** One place a match becomes THE match, so no caller can attach a socket and forget the clock. */
  const enter = useCallback((found: MatchSnapshot) => {
    receivedAt.current = Date.now()
    setElapsed(0)
    setSnapshot(found)
    setResultSeen(null)
    setGameEnded(null)
    // Nothing to seed since Phase 8: `lastGame` rides on the message that announces the ending and on
    // no other, so re-opening a match several games in cannot announce a game that finished while
    // nobody was looking. That used to need a ref primed here.
    setPending(null)
    attach(found.matchId)
  }, [attach])

  /**
   * My user id, for working out which seat I am in.
   *
   * 🩸 This read `auth.getUser()` under a comment claiming it was "cheap and local — Supabase reads it
   * from the session already in memory". <b>It is not.</b> `getUser()` posts to `/auth/v1/user` to
   * revalidate the token, so on a slow link it can take seconds — while the match snapshot arrives over
   * the socket in milliseconds. That race is what let the seat be wrong (see `seat` above), and the
   * comment is why nobody expected it.
   *
   * `getSession()` IS the local one. It is enough here and it costs nothing: this id decides only which
   * way round to DRAW the board. It confers no authority — the server reads the seat from the JWT on
   * every single action and refuses anything else — so a stale session id can mislead this player's own
   * screen at worst, which is exactly what the fail-closed `seat` above now prevents.
   */
  useEffect(() => {
    let cancelled = false
    const client = createClient()

    client.auth.getSession()
      .then(({ data }) => {
        if (cancelled) return
        const id = data.session?.user?.id ?? null
        if (id) { setUserId(id); return }
        // No local session — fall back to the network read rather than sitting at null forever.
        return client.auth.getUser().then(({ data: fresh }) => {
          if (!cancelled) setUserId(fresh.user?.id ?? null)
        })
      })
      // Previously there was no rejection path at all: a failed auth read left `userId` null silently,
      // and the old fail-open seat then drew the board as player A indefinitely.
      .catch(() => { if (!cancelled) setError(t('table.seatUnknown')) })

    return () => { cancelled = true }
  }, [t])

  /**
   * The registry, for the stake options — and, since Phase 6, WHICH of its three answers we have.
   *
   * 🩸 `game === null` used to mean three different things at once: still loading, this game takes no
   * stakes, and the API could not be reached. All three rendered identically as "free play only", so a
   * player whose connection had dropped was quietly told the platform does not do stakes. A failure
   * here is still not fatal — free play works and the server is the authority on stakes either way —
   * but the lobby now says which of the three it is.
   */
  useEffect(() => {
    let cancelled = false
    matchApi.game(SLUG)
      .then((found) => { if (!cancelled) { setGame(found); setGameState('ready') } })
      .catch(() => { if (!cancelled) setGameState('unreachable') })
    return () => { cancelled = true }
  }, [registryAttempt])

  /**
   * Resume whatever this player is already in — or take the challenge in `?c=`, which is what a shared
   * link is.
   *
   * ── Which wins, and why it is not simply "resume" ────────────────────────────────────────────────
   * 🩸 It used to be: resume always won, so a player who had pressed "find a game" and was holding an
   * open challenge of their own opened a friend's link and was silently shown THEIR OWN challenge —
   * same page, same "waiting for an opponent", link quietly discarded. Two people could sit in one
   * lobby waiting for each other.
   *
   * The rule is about clocks, not about rows. A STARTED match wins, because it has a running clock and
   * abandoning it would forfeit it. An open challenge of one's own does not — it is a request for a
   * game, and an explicit invitation is a better answer to that request than the request itself. The
   * server withdraws it as part of the join, in the same transaction, so there is never a moment where
   * this player is waiting in two places.
   */
  useEffect(() => {
    let cancelled = false
    const invite = params.get('c')

    ;(async () => {
      try {
        const active = await matchApi.active(SLUG)
        if (cancelled) return

        /**
         * 🩸 **A challenge you are holding does not put you back on the waiting screen.**
         *
         * It used to. A player pressed "find a game", nobody came, they left — and every subsequent
         * visit dropped them straight back onto the same spinner, with no way to change their mind
         * about the stake without first finding and pressing Cancel. The lobby, which is the page that
         * answers "what am I playing for?", had become unreachable to the one person who wanted it.
         *
         * The rule is the same one the invite-link case settled on, and it is about clocks: a STARTED
         * match wins, because its clock is running and walking away from it forfeits it. An open
         * challenge has no clock. It is a request for a game, so the answer to arriving at the lobby
         * with one outstanding is to show the lobby — with the request listed on it, cancellable, and
         * withdrawn by the server the moment a new one is made.
         */
        const started = !!active && active.status !== 'open_challenge'
        const ownInvite = !!active && !!invite && active.matchId === invite
        if (started || ownInvite) { enter(active!); return }

        // Not resuming, but it still exists: the lobby shows it rather than pretending it does not.
        if (active) setPending(active)
        if (!invite) return

        const joined = await matchApi.join(invite)
        if (!cancelled && joined) enter(joined)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : t('errors.generic'))
      }
    })()

    return () => { cancelled = true }
    // `t` is stable for a locale and `params` for a URL; this must not re-run on every render, or a
    // shared link would be re-joined in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enter])

  useEffect(() => () => { void connection.current?.stop() }, [])

  /**
   * The dashboard's chrome steps aside while a match is on screen.
   *
   * A class on `<body>`, set here and removed on the way out, rather than a `body:has(.bgx-app)` rule.
   * `:has()` on the document root asks the browser to reconsider the whole page every time anything
   * inside it mutates — and what is inside it is a board that re-renders whenever the game moves. The
   * cleanup is what makes this safe: leaving the class behind would hide the sidebar on the next page.
   */
  const atTable = !!snapshot
  useEffect(() => {
    if (!atTable) return
    document.body.classList.add('bgx-playing')
    return () => document.body.classList.remove('bgx-playing')
  }, [atTable])

  // A phone in portrait gets the board turned a quarter turn: upright, the checkers land at about
  // 20px, which is under a thumb. The page decides, so the board stays a pure presenter.
  useEffect(() => {
    const media = window.matchMedia('(max-width: 820px) and (orientation: portrait)')
    const apply = () => setRotated(media.matches)
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  /* ── the clock, between messages ──────────────────────────────────────────── */

  // The tick measures how long ago the SERVER spoke — it never accumulates its own count. So a tab
  // that was asleep for a minute comes back showing the right time on its next paint instead of a
  // minute of imaginary thinking, and a dropped frame costs nothing.
  const running = snapshot?.status === 'in_progress' && !snapshot.over
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setElapsed(Date.now() - receivedAt.current), 200)
    return () => clearInterval(id)
  }, [running])

  /* ── who am I, and what may I do ──────────────────────────────────────────── */

  // Most of what follows is DERIVED from the snapshot on every render rather than memoized — the whole
  // derivation is filtering a list that is never longer than a handful of moves, and hand-written memo
  // dependencies for that cost more in "which of these is stale?" than they could ever save.
  //
  // 🩸 The EXCEPTION is anything handed to the board, and it is not a micro-optimisation. This
  // component repaints five times a second because it owns a clock; the board does not depend on the
  // clock at all. It is memoized so those ticks stop at its edge — and a memo is only as good as its
  // props, so every value below that crosses into it is stabilised. An inline `{ … }` or `() => …` in
  // that JSX silently switches the memo off and the table goes back to re-rendering ~300 nodes, thirty
  // filters and a 3D dice subtree twenty times a second.

  // Which seat is mine, worked out on the CLIENT by comparing user ids. Deliberate: the snapshot is one
  // payload broadcast to both players, which is what stops the two boards from ever disagreeing about
  // what happened. A per-viewer `side` field would make it two payloads to save this comparison.
  /**
   * Which seat is mine, worked out by matching user ids against BOTH players.
   *
   * 🩸 This used to read `playerB?.id === userId ? 'b' : 'a'` — which fails OPEN: any moment `userId`
   * was not yet known, the client silently decided it was player A. `userId` arrives from an async auth
   * call while the snapshot arrives over the socket, so player B reliably lost that race on every page
   * load, and every reconnect a player answered with a refresh. What they saw was the board mirrored,
   * the dice in their own colour on the opponent's roll, and a Roll button that was not theirs. The
   * server refused those actions correctly — it reads the seat from the JWT and never from the client —
   * so nothing illegal was ever recorded, but the screen was lying. Reported live 2026-07-29.
   *
   * Null means "not established yet", and it is not a board to draw: the table below refuses to render
   * until the seat is known. A viewer who matches NEITHER player is null too — the server 404s a
   * stranger, so reaching that state at all means something is wrong and a mirrored board is the worst
   * possible way to say so.
   */
  const seat: Side | null = snapshot && userId
    ? (snapshot.playerA?.id === userId ? 'a' : snapshot.playerB?.id === userId ? 'b' : null)
    : null

  /**
   * The seat the derived values below are computed for. They are consumed ONLY by the table render,
   * which does not happen while `seat` is null — so this placeholder is never what a player sees.
   */
  const viewer: Side = seat ?? 'a'
  const board: Board = useMemo(() => parseBoardOr(snapshot?.board), [snapshot?.board])

  const myTurn = !!snapshot && snapshot.turn === viewer && snapshot.status === 'in_progress' && !snapshot.over
  const legal: MatchMove[] = myTurn && snapshot ? snapshot.legalMoves : NO_MOVES

  /* ══════════════════════════════════════════════════════════════════════════════
     CHECKERS THAT TRAVEL — mobile-table Phase 3

     🩸 **Before this, nothing on the live table ever animated.** The board has taken an `animating`
     prop since Games Phase 2 and this page never passed it — only the admin preview did — so every
     checker on a real match *teleported*, which is what «پرشی» was describing. The plan's Phase 3 was
     written to move an existing animation off the main thread; there was no animation to move.

     ── The shape, and why it is this shape ──────────────────────────────────────────────────────────
     `drawn` is the position on screen. It lags `board` — the server's authority — by **at most one
     move, for at most one flight**, and it catches up by animating that move. Everything else on the
     page (the clock, the dice, the score, what is legal) reads `snapshot` directly, so the lag is
     confined to where the checkers are drawn, which is the only place an animation can live.

     🔑 **The move is derived from the two POSITIONS, never from `snapshot.played`.** `played` is the
     uncommitted part of a turn and `MoveAsync` commits in the same operation as a turn's last move, so
     the snapshot carrying the final move of every turn arrives with `played` already `[]` — half the
     moves in a game. `singleMoveBetween` reads before-and-after instead, and answers **null** the
     moment it is not exactly one checker: a reconnect, a new game, a two-move batch, a bare roll. Null
     means show the new position at once, which is why the lag can never accumulate and never stalls.

     🚨 **The rollback path, which the plan called the whole risk — and it turned out there is none.**
     The optimistic flight is drawn OVER a board that has not moved, so a refused move never made the
     board disagree with the server for a single frame. There is nothing to roll back: the flight is
     dropped, the checker is where it always was, and the error banner says why. `act()` reports a
     refusal through `onError` and sends no snapshot, so the signal is explicit rather than a timeout.
     ══════════════════════════════════════════════════════════════════════════════ */

  const onFlightEnd = useCallback((id: string) => setStage((s) => withLanded(s, id)), [])

  const shown = stage.drawn
  const flights = stage.flights

  /**
   * The double affordance: whether this seat may turn the cube, and — when not — the reason to SAY.
   *
   * Null means draw nothing at all, and it means exactly one thing: this match has no cube. Every
   * other unavailability is a rule the player is entitled to be told about, so it renders disabled
   * with `reason` on it rather than disappearing.
   *
   * ⚠️ Legality is the SERVER's. `canDoubleA`/`canDoubleB` and `veto` are computed by the engine and
   * projected onto the snapshot; nothing here recomputes them, because a browser that decided when a
   * double was allowed is a browser that can be edited into deciding differently.
   *
   * 🩸 **It lives HERE, above the early returns, because it is a HOOK.** Phase 9 wrote it down beside
   * the table markup that consumes it — which is below `if (!snapshot)` and `if (!seat)` — so it was
   * the only hook in this component that some renders called and others did not. The moment a lobby
   * render (no snapshot) was followed by a table render, React saw the hook count go up and threw
   * *"Rendered more hooks than during the previous render"*, and the error boundary turned the whole
   * page into "This page couldn't load". **Every** entry into the table hit it. Nothing above the
   * returns may be conditional, and nothing below them may be a hook.
   *
   * `live` is recomputed here rather than read from the table body for the same reason: that variable
   * is defined after the returns, and reaching for it is what pulled this down there in the first place.
   */
  const cubeAction = useMemo(() => {
    const cube = snapshot?.cube
    const live = snapshot?.status === 'in_progress' && !snapshot.over
    if (!cube || !live) return null
    const allowed = viewer === 'a' ? cube.canDoubleA : cube.canDoubleB
    if (allowed) return { allowed: true, reason: t('cube.doubleTo', { value: cube.value * 2 }) }
    // `veto` is the reason for whoever is ON ROLL, which is this seat whenever the button is drawn.
    const key = cube.veto ? `cube.veto.${cube.veto}` : 'cube.veto.unavailable'
    return { allowed: false, reason: t.has(key) ? t(key) : t('cube.veto.unavailable') }
  }, [snapshot?.cube, snapshot?.status, snapshot?.over, viewer, t])

  /**
   * What is picked up. A checker on the bar must be entered before anything else can move, so there is
   * nothing to choose and it is picked up for you.
   *
   * DERIVED rather than pushed into state by an effect: an effect would render once with nothing
   * selected and then correct itself, which is a visible flicker on the one turn where the player has
   * no options at all — and it is a second place the selection could be wrong.
   */
  const forcedFromBar = myTurn && board.bar[viewer] > 0
  const picked = selected ?? (forcedFromBar ? BAR_POINT : null)

  /** Targets for what is picked up. Purely for the glow; the server re-decides on arrival regardless. */
  const targets = useMemo(
    () => (picked === null || !prefs.showMoves
      ? EMPTY_TARGETS
      : legal.filter((m) => m.from === picked && m.to !== OFF_POINT).map((m) => m.to)),
    [picked, prefs.showMoves, legal],
  )

  const canBearOff = picked !== null && legal.some((m) => m.from === picked && m.to === OFF_POINT)

  /**
   * The dice, as one object rather than a fresh literal in the board's props.
   *
   * Keyed on the whole `snapshot`, not on `snapshot.dice` and `snapshot.diceSpent` separately: a new
   * snapshot is the only thing that can change either, so the finer dependency list buys nothing and
   * the React Compiler refuses to optimise a component whose manual deps it cannot prove equivalent —
   * trading a real optimisation for an imaginary one.
   */
  const diceView = useMemo(
    () => (snapshot?.dice ? { values: snapshot.dice, spent: snapshot.diceSpent } : null),
    [snapshot],
  )

  /* ── acting ───────────────────────────────────────────────────────────────── */

  const play = useCallback(async (from: number, to: number, moves: MatchMove[]) => {
    const move = moves.find((m) => m.from === from && m.to === to)
    if (!move) return
    setError('')
    /**
     * 🎯 **The travel starts HERE, on the tap — not on the reply.** This is the delay Ramin reported:
     * the checker used to wait for a round trip to France before it moved at all. The server still
     * decides; this is a bet, drawn over a board that has not moved, that it will say yes.
     *
     * `hit` is taken from the server's own legal list rather than worked out here. It is the one flag a
     * browser must never decide for itself — a client that could assert "this was not a hit" could
     * quietly un-hit its opponent — and the list already carries it.
     */
    setStage((cur) => withOptimistic(cur, viewer, { from: move.from, to: move.to, hit: move.hit, die: move.die }))
    // The sound is the FLIGHT's now, fired when the checker lands, for both seats and by one code path.
    // A move the server refuses therefore makes no sound, which is the honest outcome.
    await connection.current?.move(from, to, move.die)
  }, [viewer])

  // The three handlers the board holds. `useCallback` here is not ceremony: these ARE the board's
  // props, and a fresh function on each render is what would switch its memo off.
  const onPointClick = useCallback((point: number) => {
    if (!myTurn) return
    setError('')

    // A legal destination for what is already picked up? Play it. Checked BEFORE treating the tap as a
    // new pick-up, because a point can be both — moving 8/5 when the 5-point is also a legal origin.
    if (picked !== null && legal.some((m) => m.from === picked && m.to === point)) {
      void play(picked, point, legal)
      return
    }

    // Tapping the picked-up checker again puts it down — unless it is on the bar, where there is
    // nothing else to pick up and putting it down would only strand the player.
    if (picked === point) { setSelected(forcedFromBar ? BAR_POINT : null); return }

    if (legal.some((m) => m.from === point)) setSelected(point)
  }, [myTurn, picked, legal, forcedFromBar, play])

  const onTrayClick = useCallback(() => {
    if (!myTurn || picked === null || !canBearOff) return
    void play(picked, OFF_POINT, legal)
  }, [myTurn, picked, canBearOff, legal, play])

  const onBarClick = useCallback(() => {
    if (myTurn && legal.some((m) => m.from === BAR_POINT)) setSelected(BAR_POINT)
  }, [myTurn, legal])

  const roll = useCallback(() => {
    setError('')
    void connection.current?.roll()
  }, [])

  /* ── the two conveniences ─────────────────────────────────────────────────────
   *
   * Both are guarded by a key made of everything that would make firing again CORRECT — the match, the
   * ply, and how much of the turn has been played. Without it an auto-action re-fires on every render
   * caused by the clock ticking five times a second, which is a request storm rather than a
   * convenience. The ref is compared and written in the same effect, so there is no window in which two
   * renders both decide they are the first. */

  const autoFired = useRef('')
  const turnKey = snapshot ? `${snapshot.matchId}|${snapshot.ply}|${snapshot.played.length}` : ''

  useEffect(() => {
    if (!prefs.autoRoll || !snapshot?.canRoll || !myTurn) return
    const key = `roll:${turnKey}`
    if (autoFired.current === key) return
    autoFired.current = key
    roll()
  }, [prefs.autoRoll, snapshot?.canRoll, myTurn, turnKey, roll])

  useEffect(() => {
    // Exactly one legal move is not a decision. More than one and this must not touch the board — the
    // player is thinking, and a table that moves a checker while they think has stolen their turn.
    if (!prefs.autoMove || !myTurn || snapshot?.canRoll || legal.length !== 1) return
    const key = `move:${turnKey}`
    if (autoFired.current === key) return
    autoFired.current = key
    const only = legal[0]
    void play(only.from, only.to, legal)
  }, [prefs.autoMove, myTurn, snapshot?.canRoll, legal, turnKey, play])

  /* ── the countdown tick ────────────────────────────────────────────────────── */

  const clockView = snapshot?.clock
  const myPerMove = clockView && myTurn ? Math.max(0, clockView.perMoveRemainingMs - elapsed) : null
  const tickAt = myPerMove === null ? -1 : Math.ceil(myPerMove / 1000)
  const lastTick = useRef(-1)

  useEffect(() => {
    // Once a second, under FIVE, and only for the player who is actually on the clock.
    //
    // 🩸 It was ten, which meant ten ticks in the closing seconds of every single turn — a metronome
    // running for a fifth of the game. Five is the window where the sound is information rather than
    // pressure: it says "now", not "soon".
    if (tickAt < 0 || tickAt > 5 || tickAt === lastTick.current) { lastTick.current = tickAt; return }
    lastTick.current = tickAt
    if (tickAt > 0) sound.play('tick')
  }, [tickAt, sound])

  /* ── entering and leaving ─────────────────────────────────────────────────── */

  /** Every way into a match funnels through here so one error path serves all of them. */
  const start = useCallback(async (make: () => Promise<MatchSnapshot | null>) => {
    setBusy(true)
    setError('')
    try {
      const found = await make()
      if (found) enter(found)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('errors.noGame'))
    } finally {
      setBusy(false)
    }
  }, [enter, t])

  const findGame = useCallback(
    (stakeSun: number, clientSeed?: string) => start(() => matchApi.quick(SLUG, stakeSun, clientSeed)),
    [start],
  )

  /**
   * `speed` is a preset NAME the server resolves against its own allow-list — never a number of
   * milliseconds. Omitted here by the rematch below, which means standard, because a rematch repeats a
   * stake and an opponent, not a clock nobody re-chose.
   */
  const openChallenge = useCallback(
    (
      stakeSun: number, visibility: 'link' | 'direct', username?: string, clientSeed?: string,
      speed?: string, matchTo?: number,
    ) =>
      start(() => matchApi.challenge(SLUG, stakeSun, visibility, username, clientSeed, speed, matchTo)),
    [start],
  )

  const joinChallenge = useCallback(
    (matchId: string) => start(() => matchApi.join(matchId)),
    [start],
  )

  const leave = useCallback(async () => {
    const id = snapshot?.matchId
    await connection.current?.stop()
    connection.current = null
    if (id && snapshot?.status === 'open_challenge') {
      try { await matchApi.cancel(id) } catch { /* it may have been taken — that is fine */ }
    }
    setSnapshot(null)
    setSelected(null)
    setPending(null)
    setPhase('closed')
  }, [snapshot])

  /** Withdraw the challenge the lobby is showing. Local state follows the server, not the reverse. */
  const cancelPending = useCallback(async () => {
    if (!pending) return
    try { await matchApi.cancel(pending.matchId) } catch { /* it may have been taken — that is fine */ }
    setPending(null)
  }, [pending])

  /**
   * Rematch: challenge the same person again, at the same stake, DIRECTLY.
   *
   * Directed rather than a fresh public challenge on purpose — "play again" names an opponent, and a
   * public challenge would be taken by whoever pressed play first, which is not what either player just
   * asked for. The opponent finds it waiting at the top of their lobby.
   */
  const rematch = useCallback(async () => {
    if (!snapshot) return
    const them = viewer === 'a' ? snapshot.playerB : snapshot.playerA
    if (!them?.username) return
    await connection.current?.stop()
    connection.current = null
    setSnapshot(null)
    await openChallenge(snapshot.stakeSun, 'direct', them.username)
  }, [snapshot, viewer, openChallenge])

  /* ── render ───────────────────────────────────────────────────────────────── */

  if (!snapshot) {
    return (
      <Lobby
        onFind={findGame}
        onChallenge={openChallenge}
        onJoin={joinChallenge}
        onOpenPending={() => pending && enter(pending)}
        onCancelPending={cancelPending}
        pending={pending}
        busy={busy}
        error={error}
        game={game}
        gameState={gameState}
        // Back to `loading` HERE rather than at the top of the effect: this is the event that means
        // "try again", and an effect body that resets state on every run is a cascading render.
        onRetryRegistry={() => { setGameState('loading'); setRegistryAttempt((n) => n + 1) }}
      />
    )
  }

  // 🩸 A board drawn from the wrong seat is worse than no board: it mirrors the position, colours the
  // dice for the wrong player and offers a Roll button that belongs to the opponent. Until the seat is
  // established there is nothing honest to draw, so this waits instead of guessing — the guess is
  // exactly what was shipped before, and it is what made a live match unplayable.
  if (!seat) {
    return (
      <div className="bgx-app">
        <main className="bgx-stage">
          <div className="bgx-seating">
            <div className="bgx-spin" aria-hidden="true" />
            <p className="bgx-seating-t">{error || t('table.seating')}</p>
          </div>
        </main>
      </div>
    )
  }

  const opponentSide: Side = viewer === 'a' ? 'b' : 'a'
  const me = viewer === 'a' ? snapshot.playerA : snapshot.playerB
  const them = viewer === 'a' ? snapshot.playerB : snapshot.playerA
  const waiting = snapshot.status === 'open_challenge'
  const ended = snapshot.over || snapshot.status === 'finished'
  const live = snapshot.status === 'in_progress' && !snapshot.over

  const switches: MenuSwitch[] = [
    {
      key: 'autoRoll',
      icon: <IconDice />,
      label: t('menu.autoRoll'),
      note: t('menu.autoRollNote'),
      on: prefs.autoRoll,
      set: (on) => prefs.set('autoRoll', on),
    },
    {
      key: 'autoMove',
      icon: <IconChecker />,
      label: t('menu.autoMove'),
      note: t('menu.autoMoveNote'),
      on: prefs.autoMove,
      set: (on) => prefs.set('autoMove', on),
    },
    {
      key: 'sound',
      icon: <IconSound />,
      label: t('menu.sound'),
      note: t('menu.soundNote'),
      on: sound.enabled,
      set: sound.setEnabled,
    },
    {
      key: 'showMoves',
      icon: <IconTarget />,
      label: t('menu.showMoves'),
      note: t('menu.showMovesNote'),
      on: prefs.showMoves,
      set: (on) => prefs.set('showMoves', on),
    },
  ]

  /**
   * The two seats and the three nav buttons, as elements rather than markup — because on a phone they
   * live in DIFFERENT STRIPS than they do on a desktop and CSS cannot move a child between parents.
   *
   * Phone: the header is the OPPONENT's seat, full width, and the bottom band is your seat plus the
   * controls. Desktop: the header is everything, exactly as before. Declaring them once and placing
   * them twice is what keeps that from becoming two copies of a chip to keep in step.
   *
   * ⚠️ `rotated` is set by a `matchMedia` effect, so the first client paint is the desktop
   * arrangement and the second is this one. That flash is pre-existing — `rotated` already turns the
   * whole board a quarter turn — and fixing it properly means solving it for the board too.
   */
  const meChip = (
    <PlayerChip
      name={me?.displayName || me?.username || t('table.you')}
      avatarUrl={me?.avatarUrl}
      side={viewer}
      you
      present={viewer === 'a' ? snapshot.presence.a : snapshot.presence.b}
      onRoll={live && snapshot.turn === viewer}
      won={snapshot.over && snapshot.winner === viewer}
      clock={clockFor(snapshot, viewer, elapsed, live)}
      urgent={isUrgent(snapshot, viewer, elapsed, live)}
      pip={pipCount(board, viewer)}
      compact={rotated}
    />
  )

  const themChip = (
    <PlayerChip
      name={them?.displayName || them?.username || t('table.waitingOpponent')}
      avatarUrl={them?.avatarUrl}
      side={opponentSide}
      you={false}
      present={opponentSide === 'a' ? snapshot.presence.a : snapshot.presence.b}
      onRoll={live && snapshot.turn === opponentSide}
      won={snapshot.over && snapshot.winner === opponentSide}
      clock={clockFor(snapshot, opponentSide, elapsed, live)}
      urgent={isUrgent(snapshot, opponentSide, elapsed, live)}
      pip={pipCount(board, opponentSide)}
      compact={rotated}
    />
  )

  {/* Three separate elements, not one fragment: the desktop header interleaves them with the
      opponent's chip — info, chip, menu, exit — so that both faces sit on the OUTSIDE edges of the
      screen with the numbers toward the middle, which is what makes the two clocks land next to each
      other. The phone band wants all three together. Keeping them separate preserves the desktop
      arrangement byte for byte while the phone gets its own. */}
  const infoBtn = (
    // The money and the dice, one tap away rather than in a permanent rail. Both are claims the
    // platform makes about itself and both must stay reachable DURING the game — a rake you can only
    // read after you have lost is not a disclosure. What they must not do is occupy a quarter of a
    // table that has a running clock on it.
    <button className="bgx-iconbtn" onClick={() => setSheet('info')} aria-label={t('info.title')}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9">
        <path d="M12 3l7.5 3v5.6c0 4.3-3.1 8.1-7.5 9.4-4.4-1.3-7.5-5.1-7.5-9.4V6L12 3z" />
        <path d="M9.5 12.2l1.9 2 3.3-3.8" />
      </svg>
    </button>
  )

  const menuBtn = (
    <button className="bgx-iconbtn" onClick={() => setSheet('menu')} aria-label={t('menu.title')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
      <span>{t('menu.title')}</span>
    </button>
  )

  const exitBtn = (
    <Link className="bgx-iconbtn" href="/dashboard" aria-label={t('table.exit')}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 5H6v14h8M11 12h9m0 0l-3-3m3 3l-3 3" /></svg>
    </Link>
  )

  /* The take-back, in two places that never both exist: over the board on a wide screen, in the dock
     on a phone. One condition and one handler, so the two can never disagree about when it is legal. */
  const canUndo = myTurn && snapshot.played.length > 0
  const undo = () => connection.current?.undo()
  const undoIcon = (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M4 9h11a5 5 0 010 10h-3M4 9l4-4M4 9l4 4" />
    </svg>
  )

  const theirTurn = live && snapshot.turn === opponentSide

  return (
    <div className="bgx-app">
      {/* On a phone this strip IS the opponent's seat and it lights up when they are on roll; on a
          wider screen it is the shared chrome it has always been. */}
      <header className={`bgx-top ${rotated && theirTurn ? 'seat-live' : ''}`}>
        {rotated ? themChip : meChip}

        <div className="bgx-brand">
          {/* In match play the score replaces the game's NAME, not the stake: which game of a
              first-to-five you are in is the thing a player loses track of, and they already know what
              they are playing. A single game shows exactly what it always showed. */}
          {snapshot.matchTo > 1
            ? (
              <>
                <span className="bgx-brand-score">
                  <b>{viewer === 'a' ? snapshot.scoreA : snapshot.scoreB}</b>
                  <i aria-hidden="true">–</i>
                  <b>{viewer === 'a' ? snapshot.scoreB : snapshot.scoreA}</b>
                </span>
                <span className="bgx-brand-stake">
                  {t('table.matchProgress', {
                    game: snapshot.gameIndex + 1,
                    target: snapshot.matchTo,
                  })}
                  {/* The Crawford game, named where the score is — it is a fact about the SERIES, and
                      the only visible sign of it otherwise is a double button that will not press. */}
                  {snapshot.cube?.crawford && <b className="bgx-crawford">{t('cube.crawford')}</b>}
                </span>
              </>
            )
            : (
              <>
                <span className="bgx-brand-name">{t('backgammon')}</span>
                <span className="bgx-brand-stake">
                  {snapshot.stake
                    ? t('table.eachStake', { amount: trx(snapshot.stake.stakeSun) })
                    : t('table.freePlay')}
                </span>
              </>
            )}
        </div>

        {/* 🩸 Not rendered at all on a phone rather than emptied — `.bgx-top` is a two-column grid
            there, and a third grid item (even an empty div) is auto-placed onto a SECOND ROW. That is
            finding ④ exactly: the header used to spill to two rows because the score made three items
            fit into two columns, costing 52px of chrome and 2.7px of checker diameter. */}
        {!rotated && (
          <div className="bgx-right">
            {infoBtn}
            {themChip}
            {menuBtn}
            {exitBtn}
          </div>
        )}
      </header>

      <main className="bgx-stage">
        <div className="bgx-board-box">
          <Banner phase={phase} snapshot={snapshot} viewer={viewer} error={error} />

          <BackgammonBoard
            // `shown`, not `board`: the position on screen lags the server's by at most one move, for
            // the length of one flight, which IS the animation. Everything else on this page reads the
            // snapshot directly — see the flight machinery above.
            board={shown}
            viewer={viewer}
            turn={snapshot.turn}
            dice={diceView}
            legalTargets={targets}
            selectedPoint={picked}
            // "Show possible moves" already gates `targets`; the tray was highlighting regardless, so
            // turning hints off silenced the points and left the tray still telling you a bear-off was
            // legal. Gated HERE and not in `canBearOff`, because that one also guards the tray CLICK
            // and the hint line — a preference about highlights must not decide what a tap does.
            bearOffTarget={canBearOff && prefs.showMoves}
            flights={flights}
            onFlightEnd={onFlightEnd}
            onPointClick={onPointClick}
            onBarClick={onBarClick}
            onTrayClick={onTrayClick}
            // `sound.play` is already stable; wrapping it in an arrow here is exactly the kind of
            // innocuous-looking change that would turn the board's memo back off.
            onCue={sound.play}
            rotated={rotated}
          />

          {/* The cube, on the rail. Only when this match is played with one — a match without a cube
              draws exactly the board it drew before Phase 9 existed. */}
          {snapshot.cube && live && (
            <CubeChip cube={snapshot.cube} viewer={viewer} rotated={rotated} />
          )}

          {/* The two controls that belong ON the board rather than beside it: both answer "what do I do
              now", and an answer you have to look away to find is a worse answer.

              Roll and Double share a row because they are the same moment — you double BEFORE you
              roll, so the choice between them is the choice, and putting them anywhere but side by
              side would make one of them look like the answer. */}
          {snapshot.canRoll && myTurn && (
            <div className="bgx-floatrow">
              {cubeAction && (
                <button
                  type="button"
                  className={`bgx-fbtn bgx-double ${cubeAction.allowed ? '' : 'off'}`}
                  onClick={() => connection.current?.double()}
                  disabled={!cubeAction.allowed}
                  // 🩸 Disabled WITH A REASON, never merely missing. A control that vanishes teaches a
                  // player nothing; one that says "no doubling in the Crawford game" teaches them the
                  // rule they just ran into. The reason is the server's veto token, so the client
                  // never re-derives legality it could get wrong.
                  title={cubeAction.reason}
                  aria-label={cubeAction.allowed
                    ? t('cube.doubleTo', { value: snapshot.cube!.value * 2 })
                    : `${t('cube.double')} — ${cubeAction.reason}`}
                >
                  <IconCube />
                  {t('cube.double')}
                </button>
              )}
              <button className="bgx-fbtn bgx-roll" onClick={roll}>
                <IconDice />
                {t('table.roll')}
              </button>
            </div>
          )}

          {/* The exchange. It sits over the board because the board is frozen anyway — the server
              refuses every other action until this is answered. */}
          {snapshot.cube?.offer && live && (
            <CubeOfferPanel
              cube={snapshot.cube}
              viewer={viewer}
              themName={them?.displayName || them?.username || t('table.waitingOpponent')}
              onTake={() => connection.current?.take()}
              onDrop={() => connection.current?.drop()}
              busy={busy}
            />
          )}
          {/* ── the waiting screen ──
              One centred column rather than two cards each claiming the middle of the board: the
              invitation first, because it is the only thing here the player can act on, and the list
              of other takeable challenges under it. The wrapper takes no clicks of its own so the
              board behind it is never blocked by an empty box. */}
          {waiting && (
            <div className="bgx-overlay">
              <ShareInvite snapshot={snapshot} />
              <WaitingRoom onJoin={joinChallenge} busy={busy} />
            </div>
          )}

          {/* 🩸 **On a phone the take-back is NOT here — it is in the dock, and that is the fix for
              the thing Ramin kept hitting by accident.** Measured on a 390×664 board: this pill is
              140×48 dead-centre, and dead-centre of a rotated board is the bar. It covered **4 of the
              30 checkers**, **27% of the tap target of point 6 and 27% of point 19**, and one of the
              two dice — while appearing *exactly* when the player is mid-turn and tapping. There is
              nowhere on a phone board to put it instead: the board fills its box (376 of a 378 px
              container), and the one checker-free strip — the band between the two rows of point
              tips — is **45 px** wide, which is under a 44 px target once you allow any clearance.
              So it leaves the board. See `.bgx-undo-dock`. On a wider screen it stays exactly where it
              was: the board is far bigger, the pointer is a mouse, and nobody has reported it. */}
          {canUndo && !rotated && (
            <button className="bgx-float bgx-undo" onClick={undo}>
              {undoIcon}
              {t('table.undo')}
            </button>
          )}
        </div>
      </main>

      {/* On a phone this band is YOUR seat and everything you can press, at the bottom of the screen
          where a thumb already is; it lights up when you are on roll. On a wider screen it is the
          hint-and-preferences dock it has always been. */}
      <footer className={`bgx-dock ${rotated && myTurn ? 'seat-live' : ''}`}>
        {rotated && meChip}

        {/* The hint and the phone take-back share a line, and the line reserves its height whether
            the button is there or not — a row that grows mid-turn would resize the board under the
            finger that is playing on it. */}
        <div className="bgx-hintrow">
          <p className="bgx-hint">{t(hintKeyFor(snapshot, myTurn, picked, canBearOff, viewer))}</p>
          {canUndo && rotated && (
            <button type="button" className="bgx-undo-dock" onClick={undo}>
              {undoIcon}
              {t('table.undo')}
            </button>
          )}
        </div>

        <div className="bgx-dock-right">
          {/* 🩸 Auto-roll is NOT rendered on a phone, and that is a deletion rather than a hide: the
              same switch is already in the menu sheet, so a permanent toggle here was a duplicate
              control eating 116px of the width the opponent's name needed. The nav buttons take its
              place, down from the top-right corner Phase 0 measured as the hardest reach on the
              screen. */}
          {rotated ? (
            <>
              {infoBtn}
              {menuBtn}
              {exitBtn}
            </>
          ) : (
            <button
              type="button"
              role="switch"
              aria-checked={prefs.autoRoll}
              className={`bgx-autoroll ${prefs.autoRoll ? 'on' : ''}`}
              onClick={() => prefs.set('autoRoll', !prefs.autoRoll)}
            >
              <span>{t('table.autoRoll')}</span>
              <i />
            </button>
          )}

          {/* The copy-link button used to live here, and being here was the bug — see `ShareInvite`. */}
          {(waiting || ended) && (
            <button className="bgx-textbtn" onClick={leave}>
              {waiting ? t('table.cancel') : t('table.leave')}
            </button>
          )}
        </div>
      </footer>

      <TableMenu
        open={sheet === 'menu'}
        onClose={() => setSheet(null)}
        switches={switches}
        onResign={() => connection.current?.resign()}
        canResign={live}
      />

      <Sheet open={sheet === 'info'} onClose={() => setSheet(null)} title={t('info.title')}>
        <div className="bgx-info">
          <Pot snapshot={snapshot} viewer={viewer} />
          <Fairness snapshot={snapshot} />
          <Link className="bgx-link" href="/play/backgammon/history">{t('history.link')}</Link>
        </div>
      </Sheet>

      {gameEnded && !ended && (
        <GameEndedPanelView
          panel={gameEnded}
          viewer={viewer}
          matchTo={snapshot.matchTo}
          youName={me?.displayName || me?.username || t('table.you')}
          themName={them?.displayName || them?.username || t('table.waitingOpponent')}
          onDismiss={() => setGameEnded(null)}
        />
      )}

      {ended && resultSeen !== snapshot.matchId && (
        <ResultCard
          summary={summarise(snapshot, viewer, me, them, t)}
          canPlayAgain={!!them?.username}
          busy={busy}
          onPlayAgain={rematch}
          onClose={() => setResultSeen(snapshot.matchId)}
        />
      )}
    </div>
  )
}

/* ═══════════════════════════ the doubling cube (Phase 9) ═══════════════════════════ */

/**
 * The cube itself, on the rail beside the board.
 *
 * <b>Its POSITION is the information.</b> A real cube sits on the bar in front of whoever owns it and
 * in the middle when nobody does, and that is the only part of it a player reads at a glance — the
 * number says what the game is worth, the height says who may turn it next. Rendering it as a labelled
 * row of text would have been easier and would have thrown that away.
 *
 * It is not a button. Doubling happens on the affordance next to Roll, where the player's hand already
 * is; a cube you have to aim at is a cube you misclick while your clock runs.
 */
function CubeChip({ cube, viewer, rotated }: { cube: MatchCube; viewer: Side; rotated: boolean }) {
  const t = useTranslations('games')
  // Mine sits low, theirs sits high, centred sits centred — from THIS viewer's seat, like the board.
  const place = cube.owner === null ? 'centre' : cube.owner === viewer ? 'mine' : 'theirs'
  const pending = cube.offer !== null

  return (
    <div
      className={`bgx-cube ${place} ${pending ? 'pending' : ''} ${rotated ? 'rot' : ''}`}
      role="status"
      aria-live="polite"
      aria-label={t(
        pending ? 'cube.aria.pending' : place === 'centre' ? 'cube.aria.centred' : place === 'mine' ? 'cube.aria.yours' : 'cube.aria.theirs',
        { value: pending ? cube.offeredValue : cube.value },
      )}
    >
      <span className="bgx-cube-v" aria-hidden="true">{cube.value}</span>
      {cube.crawford && <span className="bgx-cube-tag" aria-hidden="true">{t('cube.crawfordShort')}</span>}
    </div>
  )
}

/**
 * The decision. One player has doubled; until it is answered nothing else on the board may happen —
 * the server refuses a roll while an offer stands, so this panel is not a suggestion.
 *
 * <b>Both seats get a panel, and only one of them gets buttons.</b> The player being doubled sees what
 * they are being asked for and the two answers; the doubler sees that they are waiting. Showing the
 * doubler nothing would leave them staring at a frozen board wondering whether their click registered.
 *
 * ⚠️ The clock that is running belongs to the ANSWERER — the server counts it that way — so the panel
 * says so rather than letting a player assume thinking time is free.
 */
function CubeOfferPanel({
  cube, viewer, themName, onTake, onDrop, busy,
}: {
  cube: MatchCube
  viewer: Side
  themName: string
  onTake: () => void
  onDrop: () => void
  busy: boolean
}) {
  const t = useTranslations('games')
  const mine = cube.answerer === viewer

  return (
    <div className="bgx-cubeoffer" role={mine ? 'dialog' : 'status'} aria-live="assertive"
      aria-label={t('cube.offer.title', { value: cube.offeredValue })}>
      <div className="bgx-cubeoffer-card">
        <p className="bgx-cubeoffer-n">{mine ? t('cube.offer.from', { name: themName }) : t('cube.offer.sent')}</p>
        <p className="bgx-cubeoffer-v">
          <b>{cube.offeredValue}</b>
          <em>{t('cube.offer.points')}</em>
        </p>

        {mine
          ? (
            <>
              <div className="bgx-cubeoffer-acts">
                {/* Take first: it is the answer that keeps the game going, and a destructive-looking
                    pair of buttons should not lead with the one that ends it. */}
                <button className="bgx-cubebtn take" onClick={onTake} disabled={busy} autoFocus>
                  {t('cube.offer.take', { value: cube.offeredValue })}
                </button>
                <button className="bgx-cubebtn drop" onClick={onDrop} disabled={busy}>
                  {t('cube.offer.drop', { value: cube.value })}
                </button>
              </div>
              <p className="bgx-cubeoffer-note">{t('cube.offer.yourClock')}</p>
            </>
          )
          : <p className="bgx-cubeoffer-note">{t('cube.offer.waiting', { name: themName })}</p>}
      </div>
    </div>
  )
}

/* ═══════════════════════ match play: the game that just ended ═══════════════════════ */

/**
 * What one finished game inside a match was worth. Phase 5, and since Phase 8 it is the server's
 * `FinishedGame` verbatim rather than something the table works out for itself.
 */
type GameEndedPanel = FinishedGame

/**
 * The moment between two games.
 *
 * <b>It exists because the alternative is silent.</b> When a game ends and the match carries on, the
 * server deals the next board in the same transaction — so without this the checkers simply jump back
 * to the opening position and nothing says who won anything. It dismisses itself, and it can be
 * dismissed early, because it is an announcement and not a decision.
 *
 * ✅ Phase 8 paid Phase 5's debt: the result is NAMED by the server (`resultKind`) instead of being
 * read off the points. Inferring it worked only while nothing multiplied them — with a cube, 2 points
 * is either a gammon or a normal game doubled once, and no arithmetic here can tell those apart. The
 * multiplier is shown alongside when it is not 1, because "2 points" and "1 point, doubled" are the
 * same number and a different story.
 */
function GameEndedPanelView({
  panel, viewer, matchTo, youName, themName, onDismiss,
}: {
  panel: GameEndedPanel
  viewer: Side
  matchTo: number
  youName: string
  themName: string
  onDismiss: () => void
}) {
  const t = useTranslations('games')
  const won = panel.winner === viewer
  const mine = viewer === 'a' ? panel.scoreA : panel.scoreB
  const theirs = viewer === 'a' ? panel.scoreB : panel.scoreA

  // Long enough to read, short enough that it never blocks the next roll. Cleared on unmount so a
  // rapid second game cannot leave a timer pointing at a panel that is gone.
  useEffect(() => {
    const id = setTimeout(onDismiss, 5200)
    return () => clearTimeout(id)
  }, [onDismiss, panel.gameIndex])

  return (
    <div className="bgx-gameend" role="status" aria-live="polite" onClick={onDismiss}>
      <div className={`bgx-gameend-card ${won ? 'won' : 'lost'}`}>
        <p className="bgx-gameend-n">{t('table.gameNumber', { game: panel.gameIndex + 1 })}</p>
        <p className="bgx-gameend-t">
          {won ? t('table.gameWon') : t('table.gameLost', { name: themName })}
        </p>
        <p className="bgx-gameend-p">
          {t(resultKeyFor(panel.resultKind))} · {t('table.gamePoints', { points: panel.points })}
          {panel.cube > 1 ? <> · {t('table.cubeAt', { cube: panel.cube })}</> : null}
        </p>
        <p className="bgx-gameend-s">
          <b>{mine}</b><i aria-hidden="true">–</i><b>{theirs}</b>
          <em>{t('table.ofTarget', { target: matchTo })}</em>
        </p>
      </div>
    </div>
  )
}

/* ═══════════════════════ derived views of the snapshot ═══════════════════════ */

/**
 * A seat's clock as two facts: the text, and whether that text is the RESERVE rather than the
 * per-move allowance. They are shown differently because "0:14" and "+0:14" mean very different
 * things — the first is thinking time, the second is the bank that decides the game.
 *
 * Computed here from the last snapshot plus how long ago it arrived — the same arithmetic the server
 * does, so the number on screen and the number that will decide the game agree. It is never counted
 * down independently, because a tab that was asleep for a minute would come back believing a minute of
 * thinking had happened.
 */
function clockFor(snapshot: MatchSnapshot, side: Side, elapsed: number, live: boolean) {
  const clock = snapshot.clock
  if (!clock) return null
  // Whose clock is actually running. With a double on the table that is the ANSWERER, not the side on
  // roll — the server counts it that way (`OnClock`), and a screen that counted down the other seat
  // would show a player time draining while their opponent was the one deciding.
  const onClock = snapshot.cube?.answerer ?? snapshot.turn
  const onRoll = onClock === side && live
  const perMove = Math.max(0, clock.perMoveRemainingMs - (onRoll ? elapsed : 0))
  if (perMove > 0) return { text: formatMs(perMove), reserve: false }

  const bank = side === 'a' ? clock.reserveMsA : clock.reserveMsB
  const overspend = onRoll ? Math.max(0, elapsed - clock.perMoveRemainingMs) : 0
  return { text: formatMs(Math.max(0, bank - overspend)), reserve: true }
}

/**
 * The clock is in trouble: this seat is on roll, its per-move allowance is gone, and what is left of
 * the reserve is under fifteen seconds. Only then — a pulsing clock that means "you have two minutes"
 * teaches a player to ignore the pulse.
 */
function isUrgent(snapshot: MatchSnapshot, side: Side, elapsed: number, live: boolean): boolean {
  if (!live || snapshot.turn !== side) return false
  const clock = snapshot.clock
  if (!clock) return false
  const perMove = clock.perMoveRemainingMs - elapsed
  if (perMove > 0) return false
  const bank = side === 'a' ? clock.reserveMsA : clock.reserveMsB
  return bank - Math.max(0, -perMove) < 15_000
}

/**
 * What a finished match says about itself.
 *
 * Only figures the platform recorded. The obvious model to copy shows a performance rating and a
 * blunder count, which come from a bot evaluating every position; there is no such bot here, so those
 * rows do not exist rather than existing with invented numbers in them.
 */
function summarise(
  snapshot: MatchSnapshot,
  viewer: Side,
  me: MatchSnapshot['playerA'],
  them: MatchSnapshot['playerA'],
  t: (key: string, values?: Record<string, string | number>) => string,
): ResultSummary {
  const won = snapshot.winner === viewer
  const s = snapshot.stake
  const rows: ResultSummary['rows'] = []

  // Match play leads with the SCORE, above the money. It is the answer to "what just happened" — the
  // last game's result is only the final line of a longer story, and on a first-to-five it is
  // routinely not even the interesting part.
  if (snapshot.matchTo > 1) {
    rows.push({
      label: t('result.matchScore', { target: snapshot.matchTo }),
      value: `${viewer === 'a' ? snapshot.scoreA : snapshot.scoreB} – ${viewer === 'a' ? snapshot.scoreB : snapshot.scoreA}`,
      strong: true,
    })
    rows.push({ label: t('result.gamesPlayed'), value: String(snapshot.gameIndex) })
    // The cube the LAST game was played at, and only when it was turned. A match that ended 8–2 should
    // be able to say where the 8 came from; a match nobody doubled says nothing, because "cube: 1" on
    // every result card is a row that means "ignore me".
    if (snapshot.cube && snapshot.cube.value > 1) {
      rows.push({ label: t('cube.lastGameCube'), value: `×${snapshot.cube.value}` })
    }
  }

  if (s) {
    rows.push({ label: t('pot.yourStake'), value: `${trx(s.stakeSun)} TRX` })
    rows.push({ label: t('pot.pot'), value: `${trx(s.potSun)} TRX` })
    rows.push({ label: t('pot.rake', { percent: (s.rakeBps / 100).toFixed(2) }), value: `−${trx(s.rakeSun)} TRX` })
    // The NET, not the payout. "Winner takes 19.4" is true and useless — half of it is the winner's
    // own stake, which never left their wallet. What changed hands is the number a player wants.
    rows.push({
      label: t('result.net'),
      // 🩸 The winner's net used to read `payoutSun − stakeSun`, which is the GROSS they were owed —
      // 0.5 TRX more than the chain actually delivers, because the settlement transfer is sent net of
      // the network fee. Showing a player a number their wallet will not match is the one thing a
      // result card must never do.
      value: `${won ? '+' : '−'}${trx(won ? s.payoutSun - s.stakeSun - NETWORK_FEE_SUN : s.stakeSun)} TRX`,
      strong: true,
    })
    rows.push({
      label: t('result.settlement'),
      value: t(`pot.state.${s.paid ? (won ? 'paidWon' : 'paidLost') : s.settled ? (won ? 'settledWon' : 'settledLost') : 'settling'}`),
    })
  } else {
    rows.push({ label: t('table.freePlay'), value: t('result.noStake') })
  }

  rows.push({ label: t('result.plies'), value: String(snapshot.ply) })

  return {
    won,
    reason: t(resultKeyFor(snapshot.resultKind)),
    me: { name: me?.displayName || me?.username || t('table.you'), avatarUrl: me?.avatarUrl },
    them: them ? { name: them.displayName || them.username || t('table.you'), avatarUrl: them.avatarUrl } : null,
    rows,
    verifyHref: `/verify/game/${snapshot.matchId}`,
    matchId: snapshot.matchId,
  }
}

/* ═══════════════════════ small table pieces ═══════════════════════ */

/**
 * Everyone else who is waiting, shown to a player who is also waiting.
 *
 * 🩸 **This is the fix for two people sitting in the same empty lobby for half an hour.** Ramin posted
 * a challenge naming My Clover; My Clover had already posted an open one of their own. Both were
 * takeable, both were listed by the API for the other player — and neither ever SAW the other, because
 * holding a challenge of your own seats you on this waiting screen and the waiting screen showed a
 * spinner. The lobby's list existed the whole time, one route away, behind a Cancel button nobody had
 * a reason to press.
 *
 * So the list comes here. **Not an auto-join**: taking a challenge can commit a stake, and a table that
 * spends a player's TRX because somebody else happened to be waiting is not a convenience. One tap,
 * with the name and the stake on it. The server withdraws this player's own challenge as part of the
 * join, in the same transaction, so there is never a moment where they are waiting in two places.
 */
function WaitingRoom({ onJoin, busy }: { onJoin: (matchId: string) => void; busy: boolean }) {
  const t = useTranslations('games')
  const [others, setOthers] = useState<LobbyChallenge[]>([])

  // Polled, because these arrive from other people and the socket here is per-MATCH — this player's
  // own match, which by definition is the one that has not started.
  useEffect(() => {
    let alive = true
    const load = () => {
      matchApi.challenges(SLUG)
        .then((view) => { if (alive) setOthers((view?.challenges ?? []).filter((c) => !c.mine)) })
        .catch(() => { /* a stale list costs one failed join with a clear message */ })
    }
    load()
    const id = setInterval(load, 8000)
    return () => { alive = false; clearInterval(id) }
  }, [busy])

  if (others.length === 0) return null

  return (
    <div className="bgx-waiting">
      <p className="bgx-waiting-head">{t('waiting.takeable')}</p>
      <ul className="bgx-waiting-list">
        {others.map((c) => {
          const who = c.challenger.displayName || c.challenger.username || t('lobby.someone')
          return (
            <li key={c.matchId} className={c.forMe ? 'for-me' : ''}>
              <Avatar src={c.challenger.avatarUrl} name={who} size={34} />
              <span className="bgx-waiting-who">
                <b>{who}</b>
                <em>
                  {c.forMe ? t('waiting.challengedYou') : c.stakeSun > 0
                    ? t('lobby.forStake', { amount: trx(c.stakeSun) })
                    : t('lobby.free')}
                </em>
              </span>
              <button className="bgx-waiting-join" disabled={busy} onClick={() => onJoin(c.matchId)}>
                {t('lobby.join')}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * The invitation, on the screen it actually belongs to. Lobby redesign Phase 5.
 *
 * 🩸 **Ramin's complaint was that he had to hunt for it** — the link used to be a small text button in
 * the dock, between an auto-roll switch and "cancel", while a board nobody could play on filled the
 * screen above it. The guided dialog could not fix that: the moment a challenge exists the parent swaps
 * the whole lobby for this table view, so the dialog never owns this screen. The link's home is here,
 * over a board that is decoration until somebody arrives.
 */
function ShareInvite({ snapshot }: { snapshot: MatchSnapshot }) {
  const t = useTranslations('games')
  /** `manual` is the clipboard having refused — see `copy`. */
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const field = useRef<HTMLInputElement>(null)

  /**
   * The origin, read the one way React sanctions reading a browser-only value.
   *
   * It is built in the browser rather than sent by the API on purpose: the origin worth sharing is the
   * one the player is looking at, and an API guessing it would be wrong behind any proxy or alternate
   * domain. But `typeof window === 'undefined' ? '' : window.location.origin` **during a render** is a
   * hydration mismatch waiting for the day this subtree gets server-rendered — the server would emit an
   * empty field and the client a full one. `useSyncExternalStore` makes that a controlled re-render
   * instead of a mismatch: the server snapshot is empty, the client snapshot is real, and the store
   * never changes during a session, so the subscribe is a no-op.
   */
  const origin = useSyncExternalStore(NEVER_CHANGES, () => window.location.origin, () => '')
  const url = origin ? `${origin}/play/backgammon?c=${snapshot.matchId}` : ''

  // A challenge with a name on it needs no link: it is already at the top of that person's lobby, and
  // nobody else could take it even holding the id. It gets the promise, not the URL.
  if (snapshot.visibility === 'direct') {
    return (
      <div className="bgx-share">
        <p className="bgx-share-note">{t('waiting.directNote')}</p>
      </div>
    )
  }
  // Quick match posts a public challenge — there is nothing to send, the queue is the invitation.
  if (snapshot.visibility !== 'link') return null

  /**
   * 🩸 **The clipboard can refuse, and it used to fail silently.**
   *
   * An insecure origin has no `navigator.clipboard` at all, Safari grants it only inside a gesture it
   * recognises, and a player can deny the permission outright. The old `catch` was empty, so the button
   * looked broken — the one outcome worse than not offering it. Now the refusal selects the URL instead
   * and says so, which is the thing the player was going to do anyway.
   */
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard here')
      await navigator.clipboard.writeText(url)
      setState('copied')
      setTimeout(() => setState('idle'), 2200)
    } catch {
      setState('manual')
      field.current?.select()
    }
  }

  const share = t('waiting.shareText')
  const targets = [
    { id: 'Telegram', icon: '/icons/telegram.png', href: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(share)}` },
    { id: 'WhatsApp', icon: '/icons/whatsapp.png', href: `https://wa.me/?text=${encodeURIComponent(`${share} ${url}`)}` },
    { id: 'X', icon: '/icons/x-twitter.png', href: `https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}&text=${encodeURIComponent(share)}` },
  ]

  return (
    <div className="bgx-share">
      <p className="bgx-share-head">{t('waiting.link')}</p>

      {/* A real field, not a paragraph: it is selectable, it does not wrap mid-uuid, and it is what the
          player falls back to when the clipboard says no. Read-only — the URL is not editable, but it
          must stay focusable, which `disabled` would take away. */}
      <input
        ref={field}
        className="bgx-share-url"
        value={url}
        readOnly
        aria-label={t('waiting.link')}
        onFocus={(e) => e.currentTarget.select()}
      />

      <button type="button" className={`bgx-share-copy ${state === 'copied' ? 'done' : ''}`} onClick={copy}>
        {state === 'copied' ? t('waiting.copied') : t('waiting.copy')}
      </button>

      {state === 'manual' && <p className="bgx-share-manual">{t('waiting.copyManual')}</p>}

      <div className="bgx-share-apps">
        {targets.map((s) => (
          <a
            key={s.id}
            className="bgx-share-app"
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('waiting.shareVia', { app: s.id })}
            title={t('waiting.shareVia', { app: s.id })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={s.icon} alt="" width={22} height={22} />
          </a>
        ))}
      </div>

      <p className="bgx-share-note">{t('waiting.linkNext')}</p>
      <p className="bgx-share-note">{t('waiting.linkNote')}</p>
    </div>
  )
}

function Banner({
  phase, snapshot, viewer, error,
}: {
  phase: ConnectionPhase
  snapshot: MatchSnapshot
  viewer: Side
  error: string
}) {
  const t = useTranslations('games')

  const show = (text: string, kind = '') => <div className={`bgx-banner ${kind}`}>{text}</div>

  if (error) return show(error, 'error')
  if (phase === 'superseded') return show(t('banner.superseded'))
  if (phase === 'reconnecting') return show(t('banner.reconnecting'))
  if (phase === 'closed' && snapshot.status === 'in_progress') return show(t('banner.disconnected'), 'error')

  // The end of the game is announced by the result card, not by a strip over the board.
  if (snapshot.over || snapshot.status === 'finished') return null

  if (snapshot.status === 'open_challenge') {
    if (snapshot.visibility === 'direct') {
      const who = snapshot.invited?.displayName || snapshot.invited?.username || ''
      return show(t('waiting.direct', { name: who }))
    }
    // A link challenge says everything it has to say in the share card over the board (Phase 5).
    // A pill repeating its heading would be the same sentence twice on one screen.
    if (snapshot.visibility === 'link') return null
    return show(t('banner.waitingChallenge'))
  }
  if (snapshot.status === 'matched') return show(t('banner.dealing'))

  const theirs = snapshot.turn !== viewer
  const away = snapshot.turn === 'a' ? !snapshot.presence.a : !snapshot.presence.b

  // Said plainly and to BOTH seats, because the alternative is a clock that looks frozen: the player
  // who dropped needs to know they have a moment, and the one waiting needs to know why the flag has
  // not fallen. It is once per match, and saying so is what stops it reading as a bug.
  const grace = snapshot.clock?.graceRemainingMs ?? 0
  if (grace > 0 && away) {
    const seconds = Math.ceil(grace / 1000)
    return show(theirs ? t('banner.graceThem', { seconds }) : t('banner.graceYou', { seconds }))
  }

  if (theirs && away) return show(t('banner.opponentAway'))
  return null
}

/**
 * Where this match's dice come from.
 *
 * The commitment is displayed BEFORE the first roll, which is the whole mechanism: a hash published up
 * front is a promise the platform cannot quietly change its mind about. The seed itself is deliberately
 * absent until the game is over — the server does not send it, and if it did, either player could
 * compute every roll still to come.
 */
function Fairness({ snapshot }: { snapshot: MatchSnapshot }) {
  const t = useTranslations('games')
  const f = snapshot.fairness
  if (!f?.commit) return null
  const done = snapshot.over || snapshot.status === 'finished'

  return (
    <section className="bgx-panel">
      <h3>{t('fair.head')}</h3>
      <p className="bgx-panel-line">
        {t('fair.commitment')}
        {/* Elided in the MIDDLE rather than truncated: the head AND tail are what a player compares
            against the value on the verify page, and a prefix alone proves nothing. */}
        <code>{f.commit.slice(0, 10)}…{f.commit.slice(-6)}</code>
      </p>
      <p className="bgx-panel-line">
        {f.beaconBlockHash
          ? t('fair.anchored', { network: f.beaconNetwork ?? 'TRON', block: f.beaconBlockNumber ?? 0 })
          : t('fair.noAnchor')}
      </p>
      <p className="bgx-panel-note">{done ? t('fair.sealedDone') : t('fair.sealed')}</p>
      {done && (
        <Link className="bgx-link" href={`/verify/game/${snapshot.matchId}`} target="_blank" rel="noopener">
          {t('fair.verify')} ↗
        </Link>
      )}
    </section>
  )
}

/**
 * Where the money is, while it is being played for.
 *
 * <b>It never claims more than the platform can prove.</b> The three states after a game ends are
 * genuinely different and the panel says which one it is in: the result is booked, the loser's stake is
 * moving, and the coin has landed. That last one is the only one that reads as "paid", and it is set
 * from a chain confirmation — not from a broadcast, which is the mistake this codebase has already paid
 * for once on the deposit path.
 *
 * The rake is stated in full rather than hidden in the payout figure. A player about to risk TRX is
 * entitled to see the house's cut as a number before they play, not to reverse-engineer it afterwards.
 */
function Pot({ snapshot, viewer }: { snapshot: MatchSnapshot; viewer: Side }) {
  const t = useTranslations('games')
  const s = snapshot.stake
  if (!s) return null

  const done = snapshot.over || snapshot.status === 'finished'
  const won = done && snapshot.winner === viewer
  const voided = snapshot.status === 'voided'

  const state = voided
    ? 'voided'
    : !done
      ? (s.held ? 'held' : 'noStake')
      : s.paid
        ? (won ? 'paidWon' : 'paidLost')
        : s.settled
          ? (won ? 'settledWon' : 'settledLost')
          : 'settling'

  return (
    <section className="bgx-panel">
      <h3>{t('pot.head')}</h3>
      <dl className="bgx-rows">
        <div><dt>{t('pot.yourStake')}</dt><dd>{trx(s.stakeSun)} TRX</dd></div>
        <div><dt>{t('pot.pot')}</dt><dd>{trx(s.potSun)} TRX</dd></div>
        <div>
          <dt>{t('pot.rake', { percent: (s.rakeBps / 100).toFixed(2) })}</dt>
          <dd>−{trx(s.rakeSun)} TRX</dd>
        </div>
        <div><dt>{t('pot.networkFee')}</dt><dd>−{trx(NETWORK_FEE_SUN)} TRX</dd></div>
        <div className="strong"><dt>{t('pot.winnerTakes')}</dt><dd>{trx(s.payoutSun - NETWORK_FEE_SUN)} TRX</dd></div>
      </dl>
      <p className="bgx-panel-line">{t(`pot.state.${state}`)}</p>
      {done && !voided && <p className="bgx-panel-note">{t('pot.loserOnly')}</p>}
    </section>
  )
}

/* ═══════════════════════ icons ═══════════════════════ */

/* Inline SVG rather than emoji. An emoji is a different picture on every operating system, sits on a
   different baseline in every font, and cannot take the colour of the thing it labels — which is why a
   UI built from them looks like a prototype however carefully the rest is drawn. */

const IconDice = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="8.5" cy="8.5" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="15.5" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="15.5" cy="8.5" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="8.5" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
  </svg>
)

/** The cube: a die drawn as a CUBE rather than a face, because what it shows is a multiplier. */
const IconCube = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="M12 2.6l8.4 4.7v9.4L12 21.4 3.6 16.7V7.3L12 2.6z" />
    <path d="M3.6 7.3L12 12l8.4-4.7M12 12v9.4" />
  </svg>
)

const IconChecker = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="4" />
  </svg>
)

const IconSound = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="M4 9v6h3.5L13 19V5L7.5 9H4z" />
    <path d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12" />
  </svg>
)

const IconTarget = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3.2" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </svg>
)

const IconUsers = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="8" r="3.4" />
    <path d="M2.8 20a6.2 6.2 0 0112.4 0" />
    <path d="M16.4 5.4a3.4 3.4 0 010 5.9M18 14.4a6.2 6.2 0 013.2 5.6" />
  </svg>
)

const IconLink = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9.6 14.4l4.8-4.8" />
    <path d="M13.2 6.9l1.5-1.5a3.6 3.6 0 015.1 5.1l-1.5 1.5" />
    <path d="M10.8 17.1l-1.5 1.5a3.6 3.6 0 01-5.1-5.1l1.5-1.5" />
  </svg>
)

/* ═══════════════════════ the lobby ═══════════════════════ */

/**
 * Everything a player can do before there is a board: find a game, take a waiting challenge, call
 * somebody out by name, or mint a link to send.
 *
 * <b>What it shows about other people is a decision, not a query.</b> The list names the challenger,
 * because "play @someone" and "rematch" cannot mean anything otherwise, and a username is already
 * public at `/u/[username]`. It shows no user ids, no balances, and no private challenges belonging to
 * anyone else — the API does not send them, so there is no branch here that could.
 */
function Lobby({
  onFind, onChallenge, onJoin, onOpenPending, onCancelPending, pending, busy, error, game,
  gameState, onRetryRegistry,
}: {
  onFind: (stakeSun: number, seed?: string) => void
  onChallenge: (
    stakeSun: number, visibility: 'link' | 'direct', username?: string, seed?: string, speed?: string,
    matchTo?: number,
  ) => void
  onJoin: (matchId: string) => void
  onOpenPending: () => void
  onCancelPending: () => void
  /** A challenge this player is holding. Shown, never auto-resumed — see the note on the resume effect. */
  pending: MatchSnapshot | null
  busy: boolean
  error: string
  game: GameRegistryEntry | null
  /** Which of the registry's three answers we have. Three different situations, three different pages. */
  gameState: 'loading' | 'ready' | 'unreachable'
  onRetryRegistry: () => void
}) {
  const t = useTranslations('games')
  /** `common` already carries or/retry/back/close — the dialog needs no words of its own for those. */
  const tc = useTranslations('common')
  const [seed, setSeed] = useState('')
  const [showSeed, setShowSeed] = useState(false)
  const [stakeSun, setStakeSun] = useState(0)
  /**
   * What we are playing for, as a MODE rather than as "is the amount zero". Lobby redesign Phase 1.
   *
   * It used to be inferred: a `Free` chip sat in the same row as 10 / 20 / 50 / 100 TRX, so the most
   * consequential choice on the page — money or not — looked like the smallest of five amounts. Now it
   * is the first decision, made by two large buttons, and the amount picker is something the staked
   * branch reveals. Phase 2 turns these two buttons into the entrance of the guided dialog; keeping the
   * state here rather than in the markup is what lets that happen without re-deciding this.
   */
  const [mode, setMode] = useState<'free' | 'stake'>('free')
  /**
   * Which step of the setup dialog is on screen, or null for "closed". Lobby redesign Phase 2.
   *
   * The whole flow is one piece of state in the page that owns the actions, rather than a dialog that
   * owns a copy of them: closing at any point simply sets this to null, and **nothing has been
   * created**, because every step that creates something is the last one before the parent takes over.
   */
  const [step, setStep] = useState<null | 'stake' | 'how' | 'friend' | 'speed' | 'quick' | 'invite'>(null)
  const [opponent, setOpponent] = useState('')
  /**
   * Which invitation the SPEED step is about to send. Lobby redesign Phase 4.
   *
   * The friend step stopped creating anything: both of its actions now choose a recipient and walk
   * forward, and the speed step is the one that fires. So this is the recipient, held for exactly one
   * step — closing the dialog still leaves nothing behind, because nothing was created.
   */
  const [inviteKind, setInviteKind] = useState<'link' | 'direct'>('link')
  /**
   * The chosen clock, as the server's preset NAME — never a number.
   *
   * ⚠️ The seconds this UI prints come from the registry (`game.speed_presets`), which is the server
   * projecting the same allow-list it resolves against. They are display only: what gets sent is
   * `name`, and the server refuses a name it does not offer. A clock chosen in the browser would be a
   * term of a staked bet chosen by one of the players, since the clock decides when a match times out.
   */
  const [speed, setSpeed] = useState('standard')
  /**
   * Points that win the match. 1 = a single game, which is what this section has always played and
   * what every match still is until someone moves this control.
   *
   * ⚠️ Same rule as the speed above, and it bites harder here: this is a NUMBER, so the server's
   * allow-list is the only thing between a hand-crafted request and a ninety-nine-point match. What
   * this control does is pick from `game.match_lengths` — the server projecting the list it enforces —
   * so the rail can never offer a length the server would refuse.
   */
  const [matchTo, setMatchTo] = useState(1)
  const [challenges, setChallenges] = useState<LobbyChallenge[] | null>(null)
  const [stats, setStats] = useState<PlayerStats | null>(null)
  /** A stake the ladder does not offer, typed by the player. Empty string = using the ladder. */
  const [custom, setCustom] = useState('')
  /** USD per TRX, for the hint under the amount. Null while loading, or if the oracle is down. */
  const [usdRate, setUsdRate] = useState<number | null>(null)

  // The dashboard's header icons are dark PNGs drawn for an ivory page; on this one they would be
  // invisible. Shared with the games hub — see `useDarkDashboard`.
  useDarkDashboard()

  // The rate is a HINT. It is fetched once, it is allowed to fail, and no decision depends on it — the
  // stake is denominated in TRX and the server re-reads it in sun.
  useEffect(() => {
    let alive = true
    matchApi.rate('TRX')
      .then((r) => { if (alive) setUsdRate(r) })
      .catch(() => { /* a missing hint costs the player nothing */ })
    return () => { alive = false }
  }, [])

  // Whether stakes are offered at all is the REGISTRY's derived flag, not a status this component
  // re-interprets — see matchApi.game. Anything but a loaded registry means free play, which is the
  // safe direction: a stake the server would refuse is worse than a stake we did not offer. What
  // changed in Phase 6 is that the page now says WHICH of the three reasons applies.
  const staking = gameState === 'ready' && !!game?.staking
  const options = staking && game ? stakeLadder(game) : []

  /**
   * What is actually staked. A typed amount wins over the ladder while it is a usable number, so the
   * two controls never disagree about what the button is about to do.
   *
   * Clamped for DISPLAY only. The server re-checks the bounds and would refuse anything outside them —
   * this just keeps the terms line from describing a stake that will be rejected.
   */
  const customSun = custom.trim() === '' ? null : Math.round((Number(custom) || 0) * 1e6)
  const pickedSun = customSun !== null && customSun > 0 ? customSun : stakeSun
  /** Free mode is zero whatever the picker below happens to remember. The mode is the authority. */
  const effectiveSun = mode === 'stake' ? pickedSun : 0
  const minSun = game?.min_stake_sun ?? 0
  const maxSun = game?.max_stake_sun ?? 0
  const outOfBounds = mode === 'stake' && customSun !== null && customSun > 0 && !!game &&
    (customSun < minSun || customSun > maxSun)

  /**
   * Switching to the staked branch with nothing chosen lands on the smallest amount rather than on
   * "0 TRX", which would be a staked match for nothing — a state the server refuses and the player did
   * not ask for.
   */
  const chooseStake = () => {
    setMode('stake')
    if (stakeSun === 0 && custom.trim() === '' && options.length > 0) setStakeSun(options[0])
  }

  /**
   * There is deliberately no "can you afford this" check on this side. Lobby redesign Phase 3.
   *
   * The server already has one — `GameEscrowService.AssertCanAffordAsync` — and it subtracts the admin
   * freeze, in-flight withdrawals, **existing game holds** and the chain's fee reserve, then refuses
   * with the exact numbers ("you have X available, this match needs Y; Z is held by a match you are
   * already in"). `/api/balance`, the only figure this component could reach, knows about **none** of
   * those four. Re-checking here would therefore be the laxer rule that service's own comment warns
   * about: it would say yes and then have the server say no, which is worse than not asking.
   *
   * So a refusal arrives through the dialog's error step, in the server's words. The same goes for a
   * missing game wallet on the current network: staking fails closed at creation, with its reason.
   */
  const stakeTermsLine = (sun: number) => {
    const terms = game && sun > 0 ? stakeTerms(sun, game.rake_bps) : null
    return terms
      ? t('lobby.terms', {
        stake: trx(sun),
        payout: trx(terms.netSun),
        rake: ((game?.rake_bps ?? 0) / 100).toFixed(2),
        fee: trx(terms.networkFeeSun),
      })
      : null
  }

  /** What the winner is actually left holding — the number the amount alone does not tell you. */
  const netOf = (sun: number) => (game ? trx(stakeTerms(sun, game.rake_bps).netSun) : trx(sun))

  /**
   * Every action that creates something moves the dialog to its own waiting step and then gets out of
   * the way: on success the PARENT swaps the whole lobby for the match, unmounting this; on failure it
   * sets `error`, which that step renders with a way back. Two outcomes, one place each.
   *
   * `quick` and `invite` are separate steps rather than one `working` because they are waiting for
   * different things — "looking for an opponent" is a lie while a link is being minted, and a spinner
   * that describes the wrong operation is worse than one with no words at all.
   */
  const fire = (kind: 'quick' | 'invite', run: () => void) => { setStep(kind); run() }
  const working = step === 'quick' || step === 'invite'

  /**
   * The clocks on offer, fastest first, exactly as the server lists them — see `SpeedPreset`. An API
   * that predates Phase 4 sends nothing, and a platform with no presets configured sends `standard`
   * alone; both mean there is nothing to choose, and the step is skipped rather than shown with one
   * option, which is a press that decides nothing.
   */
  const speeds = game?.speed_presets ?? []
  const canChooseSpeed = speeds.length > 1
  /**
   * Never send a name this platform does not offer: the remembered choice could have been retired by an
   * operator between two visits, and the server would (correctly) refuse it.
   */
  const speedName = speeds.some((s) => s.name === speed) ? speed : 'standard'

  /**
   * The match lengths on offer, ascending, exactly as the server lists them. An API that predates match
   * play sends nothing, which reads as `[1]` — a single game, and therefore nothing to choose.
   */
  const lengths = game?.match_lengths?.length ? game.match_lengths : [1]
  const canChooseLength = lengths.length > 1
  /** Never send a length this platform does not offer — an operator can shorten the ladder between visits. */
  const matchLength = lengths.includes(matchTo) ? matchTo : lengths[0]
  const lengthAt = lengths.indexOf(matchLength)
  const stepLength = (delta: number) => {
    const next = lengths[Math.min(lengths.length - 1, Math.max(0, lengthAt + delta))]
    if (next !== undefined) setMatchTo(next)
  }

  /** A translated name for the presets we ship; anything an operator adds is shown as its own name. */
  const speedLabel = (name: string) => {
    const key = SPEED_LABEL_KEYS[name]
    return key ? t(key) : name.charAt(0).toUpperCase() + name.slice(1)
  }

  /**
   * Send the invitation. The LAST press of the friend branch, whichever way it got here — so closing
   * the dialog at any earlier point still leaves nothing behind.
   */
  const sendInvite = (kind: 'link' | 'direct', chosen: string, length: number) => fire('invite', () => onChallenge(
    effectiveSun,
    kind,
    kind === 'direct' ? opponent.trim() : undefined,
    seed || undefined,
    chosen,
    length,
  ))

  /**
   * Pick who the invitation is for, then choose the terms — or skip straight past a step that has
   * nothing to decide. The settings step now holds TWO controls, so it is shown when either of them
   * has more than one option; skipping it because the speeds happen to be fixed would hide the match
   * length as well.
   */
  const inviteVia = (kind: 'link' | 'direct') => {
    setInviteKind(kind)
    if (canChooseSpeed || canChooseLength) setStep('speed')
    else sendInvite(kind, 'standard', 1)
  }

  /** "≈ $3.32" for a sun amount, or null when the oracle did not answer. */
  const usd = (sun: number): string | null =>
    usdRate === null ? null : `${((sun / 1e6) * usdRate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  // The lobby refreshes on a timer because challenges arrive from other people. Ten seconds is chosen
  // against what it costs to be wrong: a stale list means one failed join with a clear message, and the
  // socket that would push this instead is per-MATCH — there is no match yet to have one.
  useEffect(() => {
    let alive = true
    const load = () => {
      matchApi.challenges(SLUG)
        .then((view) => { if (alive) setChallenges(view?.challenges ?? []) })
        .catch(() => { if (alive) setChallenges([]) })
    }
    load()
    const id = setInterval(load, 10_000)
    return () => { alive = false; clearInterval(id) }
  }, [busy])

  useEffect(() => {
    let alive = true
    matchApi.stats(SLUG)
      .then((s) => { if (alive) setStats(s) })
      .catch(() => { /* the tally is decoration; its absence must not block play */ })
    return () => { alive = false }
  }, [])

  const canChallenge = opponent.trim().length > 0 && !busy

  return (
    <div className="lb-app">
      <div className="lb-shell">
        {/* ── the band across the top: who you are here to be, and how you have done ── */}
        <header className="lb-head">
          <div className="lb-mark" aria-hidden="true"><i className="lb-mark-ico" /></div>
          <div className="lb-head-txt">
            <h1 className="lb-title">{t('backgammon')}</h1>
            <p className="lb-lede">{staking ? t('lobby.introStaked') : t('lobby.introFree')}</p>
          </div>
          {stats && stats.played > 0 && <StatStrip stats={stats} />}
          {/* Back to the hub, not to the dashboard: the hub is where this lobby is reached from, and
              with more than one game "out of backgammon" and "out of games" stopped being the same
              door. */}
          <Link className="lb-exit" href="/play" aria-label={t('table.exit')}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 5H6v14h8M11 12h9m0 0l-3-3m3 3l-3 3" />
            </svg>
          </Link>
        </header>

        {/* Two columns from 1060px up. The rail is not filler: it holds the only thing on this page
            that is about OTHER PEOPLE, which used to sit below the fold — and an empty lobby where
            somebody was in fact waiting one scroll away is a bug this codebase has already paid for. */}
        <div className="lb-grid">
          <div className="lb-col">
            {/* The challenge they are already holding — stated, rather than silently reinstated. It
                sits above the choice because "you already asked for a free game" is context for the
                very next decision on the page. */}
            {pending && (
              <section className="lb-card lb-pending">
                <p className="lb-label">{t('lobby.pendingHead')}</p>
                <p className="lb-pending-body">
                  {pending.stakeSun > 0
                    ? t('lobby.pendingStaked', { amount: trx(pending.stakeSun) })
                    : t('lobby.pendingFree')}
                </p>
                {/* The TERMS of the challenge being held, which the card used to omit entirely — it said
                    "a free game" for a free match to fifteen points. Score and opponent are deliberately
                    absent and not an oversight: this is a challenge NOBODY HAS TAKEN, so there is no
                    opponent and not one game has been played. The only "who" that exists is the person a
                    direct invite names, and that is shown.
                    Composed from keys the lobby already ships in all 22 locales, so this adds none. */}
                {(() => {
                  const bits: string[] = []
                  if (pending.matchTo > 1) bits.push(t('lobby.lengthFirstTo', { points: pending.matchTo }))
                  if (pending.visibility === 'link') bits.push(t('lobby.byLink'))
                  if (pending.visibility === 'direct') {
                    const who = pending.invited?.displayName || pending.invited?.username
                    bits.push(who ? t('waiting.direct', { name: who }) : t('lobby.invited'))
                  }
                  return bits.length > 0 ? <p className="lb-pending-terms">{bits.join(' · ')}</p> : null
                })()}
                <div className="lb-pending-row">
                  <button className="lb-btn" onClick={onOpenPending}>{t('lobby.pendingOpen')}</button>
                  <button className="lb-linkish" onClick={onCancelPending}>{t('lobby.pendingCancel')}</button>
                </div>
                <p className="lb-note">{t('lobby.pendingNote')}</p>
              </section>
            )}

            {/* ── the first decision: money or not ── */}
            <section className="lb-card">
              <div className="lb-modes" role="group" aria-label={t('lobby.playFor')}>
                {/* Pressing it BOTH selects the mode and opens the dialog — Ramin's flow. The mode is
                    still state, so closing the dialog leaves the page in a coherent place with a CTA
                    that opens it again, rather than in a mode with nothing left to press. */}
                <button
                  type="button"
                  className={`lb-mode ${mode === 'free' ? 'on' : ''}`}
                  onClick={() => { setMode('free'); setStep('how') }}
                  aria-pressed={mode === 'free'}
                >
                  <span className="lb-mode-ic" aria-hidden="true"><IconDice /></span>
                  <span className="lb-mode-t">{t('lobby.modeFree')}</span>
                  <span className="lb-mode-s">{t('lobby.modeFreeNote')}</span>
                </button>

                {/* Absent, not disabled, when the registry says this game takes no stakes — an offer
                    the server would refuse is worse than an offer we never made. */}
                {staking && (
                  <button
                    type="button"
                    className={`lb-mode lb-mode-trx ${mode === 'stake' ? 'on' : ''}`}
                    onClick={() => { chooseStake(); setStep('stake') }}
                    aria-pressed={mode === 'stake'}
                  >
                    <span className="lb-mode-ic" aria-hidden="true">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/icons/tron.png" alt="" width={26} height={26} />
                    </span>
                    <span className="lb-mode-t">{t('lobby.modeStake')}</span>
                    <span className="lb-mode-s">{t('lobby.modeStakeNote', { min: trx(minSun), max: trx(maxSun) })}</span>
                  </button>
                )}

                {/* Whether the TRX option exists takes a moment to find out. Holding its place while we
                    do is not decoration: a second button appearing a beat later moves the one the
                    player was already reaching for. Inert and hidden from the accessibility tree —
                    it is a shape, not an option. */}
                {gameState === 'loading' && (
                  <div className="lb-mode lb-mode-skel" aria-hidden="true">
                    <span className="lb-mode-ic" />
                    <span className="lb-mode-t" />
                    <span className="lb-mode-s" />
                  </div>
                )}
              </div>

              {/* ── the two answers that are not "here are your stakes" ──
                  Both used to render as an absent button and nothing else, which reads as "this
                  platform does not do stakes" whichever one it really was. */}
              {gameState === 'unreachable' && (
                <p className="lb-warn" role="status">
                  {t('lobby.registryDown')}{' '}
                  <button type="button" className="lb-linkish" onClick={onRetryRegistry}>{tc('retry')}</button>
                </p>
              )}
              {gameState === 'ready' && !staking && (
                <p className="lb-warn" role="status">{t('lobby.stakingClosed')}</p>
              )}

              {/* The amount picker used to live here. Since Phase 3 it is the dialog's first staked
                  step, so the page holds the DECISION (money or not) and the dialog holds every detail
                  that follows from it. */}

              {/* The error is shown here only when the dialog is closed — while it is open it belongs
                  inside it, next to the button that caused it. */}
              {error && !step && <p className="lb-error">{error}</p>}

              {/* The way back in after closing the dialog. It repeats what the mode above already
                  says, on purpose: a page whose only entrance is a button you have already pressed is
                  a page you can get stuck on. */}
              <button
                className="lb-cta"
                onClick={() => setStep(mode === 'stake' ? 'stake' : 'how')}
                disabled={busy}
              >
                {effectiveSun > 0 ? t('lobby.playForStake', { amount: trx(effectiveSun) }) : t('lobby.startFree')}
              </button>
            </section>

            {/* Tucked behind a toggle on purpose. Supplying your own bytes is a real guarantee and it
                should be available; making everyone step past it before they can play would be theatre,
                since the random one they get otherwise is equally unpredictable to us. */}
            <section className="lb-card lb-quiet">
              {showSeed ? (
                <>
                  <label className="lb-label" htmlFor="lb-seed-input">{t('lobby.seedLabel')}</label>
                  <input
                    id="lb-seed-input"
                    className="lb-input lb-mono"
                    value={seed}
                    maxLength={64}
                    placeholder={t('lobby.seedPlaceholder')}
                    onChange={(e) => setSeed(e.target.value)}
                  />
                  <p className="lb-note">{t('lobby.seedNote')}</p>
                </>
              ) : (
                <button className="lb-linkish" onClick={() => setShowSeed(true)}>{t('lobby.chooseSeed')}</button>
              )}
              <Link className="lb-linkish" href="/play/backgammon/history">{t('history.link')}</Link>
            </section>
          </div>

          <aside className="lb-col lb-rail">
            <section className="lb-card lb-railcard">
              <p className="lb-label lb-railhead">
                {t('lobby.openChallenges')}
                {!!challenges?.length && <span className="lb-count">{challenges.length}</span>}
              </p>
              <ChallengeList challenges={challenges} onJoin={onJoin} busy={busy} />
            </section>

            {/* ── tournaments ──────────────────────────────────────────────────────────────────
                It belongs in the RAIL, under the open challenges, because the rail is the column
                about OTHER PEOPLE — who is waiting, and what else is being played here. The main
                column has already answered "how do I start a game"; this is the second answer.

                🩸 What this replaces: until now the only way into an eight-phase feature was a bare
                `<Link>Tournaments</Link>` in the quiet card above — hardcoded English in a 22-locale
                app, under a comment that still claimed the surface was dark and the copy would be
                rewritten "when Phase 3 gives it a bracket that actually runs". Phases 3 through 7
                all shipped and the surface has been open since 2026-07-31. Same species as the
                Phase 1 notice the tournaments list carried for four phases: a note that describes a
                phase has to be deleted by that phase. Both are gone, and the link is not duplicated
                here — one entry point, translated.

                The copy is the destination page's OWN words: the title and the first sentence are
                `tournaments.room.heading` and `.lede` verbatim in every locale. A card that
                describes tournaments differently from the page it opens is two features to a
                reader. */}
            <section className="lb-card lb-railcard lb-tourney">
              <p className="lb-label lb-railhead">
                <i className="lb-tourney-ic" aria-hidden="true" />
                {t('lobby.tournamentsTitle')}
              </p>
              <p className="lb-tourney-body">{t('lobby.tournamentsBody')}</p>
              <Link className="lb-tourney-cta" href="/play/backgammon/tournaments">
                {t('lobby.tournamentsCta')}
              </Link>
            </section>
          </aside>
        </div>

        {/* ── the guided setup ──────────────────────────────────────────────────────────────────
            Three steps and no more: how you want to play, who with, and a working state that hands
            over to the parent. Everything it can create is created by the LAST press in a branch, so
            closing at any point leaves nothing behind — which is what makes the back arrow and the ×
            equally safe. */}
        <GameDialog
          open={step !== null}
          onClose={() => setStep(null)}
          stepKey={step ?? ''}
          onBack={
            step === 'friend' ? () => setStep('how')
              : step === 'speed' ? () => setStep('friend')
                : step === 'how' && mode === 'stake' ? () => setStep('stake')
                  : undefined
          }
          title={
            step === 'stake' ? t('lobby.chooseAmount')
              : step === 'friend' ? t('lobby.playFriend')
                : step === 'speed' ? t('lobby.speedTitle')
                  : working ? t('lobby.settingUp')
                    : t('lobby.howTitle')
          }
          subtitle={effectiveSun > 0
            ? t('lobby.playForStake', { amount: trx(effectiveSun) })
            : t('lobby.modeFree')}
        >
          {/* ── the amount, as a table rather than a row of chips ──
              Every row carries what the amount does NOT say: the live ≈USD, and what the winner is
              actually left holding once the rake and the chain have taken theirs. A picker that shows
              a stake without its terms is a rake you can only read after losing. */}
          {step === 'stake' && (
            <>
              <div className="gd-stake-table" role="group" aria-label={t('lobby.chooseAmount')}>
                <div className="gd-stake-head" aria-hidden="true">
                  <span>{t('lobby.colStake')}</span>
                  <span>{t('lobby.colWin')}</span>
                </div>
                {options.map((sun) => {
                  const on = customSun === null && stakeSun === sun
                  return (
                    <button
                      key={sun}
                      type="button"
                      className={`gd-stake-row ${on ? 'on' : ''}`}
                      aria-pressed={on}
                      onClick={() => { setStakeSun(sun); setCustom('') }}
                    >
                      <span className="gd-stake-mark" aria-hidden="true">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/icons/tron.png" alt="" width={22} height={22} />
                      </span>
                      <span className="gd-stake-amt">
                        <b>{trx(sun)}</b> <em>TRX</em>
                        {usd(sun) && <i>≈ ${usd(sun)}</i>}
                      </span>
                      <span className="gd-stake-win">{netOf(sun)}</span>
                    </button>
                  )
                })}
              </div>

              <div className="gd-custom">
                <label className="gd-custom-label" htmlFor="gd-custom-stake">{t('lobby.customLabel')}</label>
                <div className="gd-row">
                  <input
                    id="gd-custom-stake"
                    className="gd-input"
                    type="number"
                    inputMode="decimal"
                    min={minSun / 1e6}
                    max={maxSun / 1e6}
                    step="0.01"
                    value={custom}
                    placeholder={`${trx(minSun)} – ${trx(maxSun)}`}
                    onChange={(e) => setCustom(e.target.value)}
                  />
                  <span className="gd-unit">TRX</span>
                </div>
                {customSun !== null && customSun > 0 && !outOfBounds && usd(customSun) && (
                  <p className="gd-note">≈ ${usd(customSun)} · {t('lobby.colWin')} {netOf(customSun)} TRX</p>
                )}
                {outOfBounds && (
                  <p className="gd-bad">{t('lobby.customRange', { min: trx(minSun), max: trx(maxSun) })}</p>
                )}
              </div>

              {stakeTermsLine(effectiveSun) && <p className="gd-terms">{stakeTermsLine(effectiveSun)}</p>}

              <button
                type="button"
                className="gd-cta"
                onClick={() => setStep('how')}
                disabled={outOfBounds || effectiveSun <= 0}
              >
                {tc('next')}
              </button>
            </>
          )}

          {step === 'how' && (
            <>
              <GameDialogChoice
                tone="primary"
                icon={<IconTarget />}
                title={t('lobby.quickGame')}
                note={effectiveSun > 0 ? t('lobby.waitNoteStake') : t('lobby.waitNote')}
                onClick={() => fire('quick', () => onFind(effectiveSun, seed || undefined))}
                disabled={busy || outOfBounds}
              />
              <GameDialogChoice
                icon={<IconUsers />}
                title={t('lobby.playFriend')}
                note={t('lobby.playFriendNote')}
                onClick={() => setStep('friend')}
                disabled={busy || outOfBounds}
              />
            </>
          )}

          {step === 'friend' && (
            <>
              {/* A link first: it is the one that needs nothing from the other person up front. The
                  "join by 8-digit code" half of the shape this borrows from is deliberately absent —
                  a link is what we already mint, and a second namespace to guess at is not free. */}
              <GameDialogChoice
                tone="primary"
                icon={<IconLink />}
                title={t('lobby.createLink')}
                note={t('lobby.inviteNote')}
                onClick={() => inviteVia('link')}
                disabled={busy || outOfBounds}
              />

              <p className="gd-or">{tc('or')}</p>

              <div className="gd-row">
                <span className="gd-at" aria-hidden="true">@</span>
                <input
                  className="gd-input"
                  value={opponent}
                  maxLength={40}
                  placeholder={t('lobby.usernamePlaceholder')}
                  aria-label={t('lobby.usernameLabel')}
                  onChange={(e) => setOpponent(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && canChallenge) inviteVia('direct') }}
                />
                <button
                  type="button"
                  className="gd-btn"
                  disabled={!canChallenge}
                  onClick={() => inviteVia('direct')}
                >
                  {canChooseSpeed ? tc('next') : t('lobby.challengeThem')}
                </button>
              </div>
              <p className="gd-note">{t('lobby.orUsername')}</p>
            </>
          )}

          {/* ── the clock, chosen by NAME ──
              The seconds printed here are the server's own — it projects the same allow-list it
              resolves against — so the invitation cannot advertise a clock the match would not be
              played on. Which matters: on a staked match, the clock decides when somebody loses. */}
          {step === 'speed' && (
            <>
              {/* Match length. A rail of the lengths the SERVER offers rather than a free slider, so the
                  control cannot express a value the server would refuse — and so shortening the ladder
                  in the admin panel shortens the rail with nothing to deploy. Hidden entirely when
                  there is only one length, which is a control that decides nothing. */}
              {canChooseLength && (
                <div className="gd-len">
                  <div className="gd-len-head">
                    <span className="gd-len-title" id="gd-len-label">{t('lobby.lengthTitle')}</span>
                    <span className="gd-len-steps">
                      <button
                        type="button"
                        className="gd-len-step"
                        onClick={() => stepLength(-1)}
                        disabled={lengthAt <= 0}
                        aria-label={t('lobby.lengthShorter')}
                      >−</button>
                      <button
                        type="button"
                        className="gd-len-step"
                        onClick={() => stepLength(1)}
                        disabled={lengthAt >= lengths.length - 1}
                        aria-label={t('lobby.lengthLonger')}
                      >+</button>
                    </span>
                  </div>

                  {/* Every stop is a real focusable button, not a range input painted to look like one:
                      the values are not evenly spaced and a slider would have to lie about that. */}
                  <div className="gd-len-rail" role="radiogroup" aria-labelledby="gd-len-label">
                    {lengths.map((n) => {
                      const on = n === matchLength
                      return (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          className={`gd-len-n ${on ? 'on' : ''}`}
                          onClick={() => setMatchTo(n)}
                        >
                          {n}
                        </button>
                      )
                    })}
                  </div>

                  <p className="gd-len-cap">
                    {matchLength === 1 ? t('lobby.lengthSingle') : t('lobby.lengthFirstTo', { points: matchLength })}
                  </p>
                </div>
              )}

              <div className="gd-speeds" role="group" aria-label={t('lobby.speedTitle')}>
                {speeds.map((s) => {
                  const on = s.name === speedName
                  return (
                    <button
                      key={s.name}
                      type="button"
                      className={`gd-speed ${on ? 'on' : ''}`}
                      aria-pressed={on}
                      onClick={() => setSpeed(s.name)}
                    >
                      <span className="gd-speed-t">
                        {speedLabel(s.name)}
                        {s.name === 'standard' && <em>{t('lobby.speedUsual')}</em>}
                      </span>
                      <span className="gd-speed-n">
                        {t('lobby.speedTerms', { perMove: s.per_move_seconds, reserve: s.reserve_seconds })}
                      </span>
                    </button>
                  )
                })}
              </div>

              <p className="gd-note">{t('lobby.speedNote')}</p>

              <button
                type="button"
                className="gd-cta"
                onClick={() => sendInvite(inviteKind, speedName, matchLength)}
                disabled={busy || outOfBounds || (inviteKind === 'direct' && !canChallenge)}
              >
                {inviteKind === 'link' ? t('lobby.createLink') : t('lobby.challengeThem')}
              </button>
            </>
          )}

          {working && (
            error
              ? (
                <>
                  <p className="gd-error">{error}</p>
                  {/* Back to the choice, not a blind repeat: whatever was refused, pressing the same
                      button again is rarely the answer, and the step it returns to is one press from
                      every alternative. */}
                  <button type="button" className="gd-btn" onClick={() => setStep('how')}>{tc('retry')}</button>
                </>
              )
              : (
                <div className="gd-working">
                  <div className="gd-spin" aria-hidden="true" />
                  <p className="gd-working-t">{step === 'quick' ? t('lobby.looking') : t('lobby.creating')}</p>
                  <p className="gd-working-n">
                    {step === 'quick'
                      ? (effectiveSun > 0 ? t('lobby.waitNoteStake') : t('lobby.waitNote'))
                      : t('lobby.inviteNote')}
                  </p>
                </div>
              )
          )}
        </GameDialog>

        {/* The same three promises the hub makes, in the same words — a player who read them one screen
            ago should not meet a paraphrase here. */}
        <section className="lb-trust">
          <div className="lb-trust-tile"><h2>{t('hub.trust1Title')}</h2><p>{t('hub.trust1Body')}</p></div>
          <div className="lb-trust-tile"><h2>{t('hub.trust2Title')}</h2><p>{t('hub.trust2Body')}</p></div>
          <div className="lb-trust-tile"><h2>{t('hub.trust3Title')}</h2><p>{t('hub.trust3Body')}</p></div>
        </section>
      </div>
    </div>
  )
}

/** The player's own tally, at a glance. Absent until they have finished a game — zeroes teach nothing. */
function StatStrip({ stats }: { stats: PlayerStats }) {
  const t = useTranslations('games')
  const rate = stats.played > 0 ? Math.round((stats.won / stats.played) * 100) : 0

  return (
    <div className="lb-stats">
      <div className="lb-stat"><span className="lb-stat-n">{stats.played}</span><span className="lb-stat-l">{t('stats.played')}</span></div>
      <div className="lb-stat"><span className="lb-stat-n">{stats.won}</span><span className="lb-stat-l">{t('stats.won')}</span></div>
      <div className="lb-stat"><span className="lb-stat-n">{rate}%</span><span className="lb-stat-l">{t('stats.winRate')}</span></div>
      {stats.stakedPlayed > 0 && (
        <div className="lb-stat">
          <span className={`lb-stat-n ${stats.netSun >= 0 ? 'up' : 'down'}`}>
            {stats.netSun >= 0 ? '+' : '−'}{trx(Math.abs(stats.netSun))}
          </span>
          <span className="lb-stat-l">{t('stats.netTrx')}</span>
        </div>
      )}
    </div>
  )
}

/** Waiting challenges, grouped by what the player can do about them. */
function ChallengeList({
  challenges, onJoin, busy,
}: {
  challenges: LobbyChallenge[] | null
  onJoin: (matchId: string) => void
  busy: boolean
}) {
  const t = useTranslations('games')

  // null = the first request has not answered yet, and it says so in words. A LINE rather than a
  // spinner, deliberately: the thing that makes a lobby look broken is a spinner that never resolves
  // into "nobody is waiting", and a sentence replaced by either the list or that sentence cannot.
  // Before Phase 6 this branch rendered nothing at all, so a heading sat over an empty box.
  if (challenges === null) return <p className="lb-empty">{t('lobby.loadingChallenges')}</p>
  if (challenges.length === 0) {
    return <p className="lb-empty">{t('lobby.nobodyWaiting')}</p>
  }

  // No card and no heading of its own since Phase 1 of the lobby redesign: it lives inside the rail,
  // which supplies both. A component that draws its own chrome cannot be placed.
  return (
    <>
      <ul className="lb-challenges">
        {challenges.map((c) => {
          const who = c.challenger.displayName || c.challenger.username || t('lobby.someone')
          return (
            <li key={c.matchId} className={`lb-ch ${c.forMe ? 'for-me' : ''} ${c.mine ? 'mine' : ''}`}>
              <Avatar src={c.challenger.avatarUrl} name={who} size={36} />
              <div className="lb-ch-who">
                <span className="lb-ch-name">{c.mine ? t('lobby.yours') : who}</span>
                <span className="lb-ch-meta">
                  {c.stakeSun > 0 ? t('lobby.forStake', { amount: trx(c.stakeSun) }) : t('lobby.free')}
                  {/* Shown to EVERYONE, not only to the owner like the two flags below: the length is a
                      term of the offer, and a stranger pressing Join is agreeing to it. A one-point
                      challenge says nothing, because that is what every row here used to mean. */}
                  {c.matchTo > 1 && ` · ${t('lobby.lengthFirstTo', { points: c.matchTo })}`}
                  {c.forMe && ` · ${t('lobby.forYou')}`}
                  {c.mine && c.visibility === 'link' && ` · ${t('lobby.byLink')}`}
                  {c.mine && c.visibility === 'direct' && ` · ${t('lobby.invited')}`}
                </span>
              </div>
              {!c.mine && (
                <button className="lb-ch-join" disabled={busy} onClick={() => onJoin(c.matchId)}>
                  {t('lobby.join')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

/* ═══════════════════════ small helpers ═══════════════════════ */

/**
 * Parse the position, falling back to the opening while the first snapshot is in flight.
 *
 * The catch is not defensive noise: `parseBoard` throws rather than guessing on anything it does not
 * fully understand, which is the right behaviour for the verifier and the wrong behaviour for a
 * render — a board that cannot be drawn must not take the page down with it. The snapshot's `problem`
 * field is what tells the player something is wrong.
 */
function parseBoardOr(canonical: string | undefined): Board {
  try { return parseBoard(canonical ?? OPENING) } catch { return parseBoard(OPENING) }
}

function formatMs(ms: number): string {
  const total = Math.ceil(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`
}

/** A translation key, not a sentence — the caller holds the `t` the locale was resolved against. */
function resultKeyFor(kind: string | null): string {
  switch (kind) {
    case 'normal': return 'result.normal'
    case 'gammon': return 'result.gammon'
    case 'backgammon': return 'result.backgammon'
    case 'resign': return 'result.resign'
    case 'timeout': return 'result.timeout'
    case 'forfeit_abandon': return 'result.forfeit'
    // A declined double (Phase 8). Its own word, because "dropped" and "resigned" are different
    // decisions even though both end a game without playing it out.
    case 'drop': return 'result.drop'
    default: return 'result.over'
  }
}

function hintKeyFor(
  snapshot: MatchSnapshot, myTurn: boolean, picked: number | null, canBearOff: boolean, viewer: Side,
): string {
  if (snapshot.over) return 'hint.over'
  if (snapshot.status === 'cancelled') return 'hint.cancelled'
  if (snapshot.status !== 'in_progress') {
    return snapshot.stake ? 'hint.stakeHeldLater' : 'hint.freeMatch'
  }
  // A double outranks every other hint, including whose turn it is — the board is frozen until it is
  // answered, so "it is their turn" would be true and useless.
  if (snapshot.cube?.offer) {
    return snapshot.cube.answerer === viewer ? 'hint.cubeAnswer' : 'hint.cubeSent'
  }
  if (!myTurn) return 'hint.theirTurn'
  if (snapshot.canRoll) return 'hint.roll'
  if (picked === BAR_POINT) return 'hint.fromBar'
  if (canBearOff) return 'hint.bearOff'
  if (picked !== null) return 'hint.moveThere'
  return 'hint.pickUp'
}
