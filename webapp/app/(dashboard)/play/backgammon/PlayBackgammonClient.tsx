'use client'

/**
 * MY CLOVER — the live backgammon table (Games Phase 3; lobby, rematch and history added in Phase 9).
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
 * The board itself stays a pure presenter (Phase 2). It takes a position and some callbacks; it holds
 * no game. Everything below is the layer that turns a socket into those props.
 *
 * ── Phase 9: the lobby, and why the copy moved ───────────────────────────────────────────────────
 * Every string here now comes from the `games` namespace in all 22 locales. Phases 2–8 shipped inline
 * English by explicit agreement, on the grounds that copy was still moving; it stopped moving here, so
 * this is where that debt is paid. Nothing about the game changed with it — a translated hint is still
 * the same hint.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { useTableSound } from '@/components/games/backgammon/useTableSound'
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
  GameConnection,
  matchApi,
  type ConnectionPhase,
  type GameRegistryEntry,
  type LobbyChallenge,
  type MatchMove,
  type MatchPlayer,
  type MatchSnapshot,
  type PlayerStats,
} from '@/lib/games/game-connection'
import { stakeLadder, stakeTerms } from '@/lib/games/registry'
import './play.css'

const SLUG = 'backgammon'

/** sun → TRX for display. Never for arithmetic that decides money — that is all integer sun, server-side. */
const trx = (sun: number) => (sun / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })

/** A board to draw while the first snapshot is in flight — never a position anyone can act on. */
const OPENING = 'pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0'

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

  const connection = useRef<GameConnection | null>(null)
  const sound = useTableSound()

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

  /* ── the socket ───────────────────────────────────────────────────────────── */

  const attach = useCallback((matchId: string) => {
    connection.current?.stop()
    const conn = new GameConnection(matchId, {
      onState: (next) => {
        receivedAt.current = Date.now()
        setElapsed(0)
        setSnapshot(next)
        // Anything the server just decided invalidates what was picked up: the turn may have passed,
        // the dice may have been spent, the move may have been refused. Clearing it here means there is
        // exactly one place a stale selection can survive, and it does not.
        setSelected(null)
        // A fresh snapshot supersedes whatever went wrong last time. The server does NOT broadcast on a
        // refused action, so a rejection message stays on screen until something actually changes.
        setError(next.problem ?? '')
      },
      onPhase: setPhase,
      onError: setError,
    })
    connection.current = conn
    void conn.start()
  }, [])

  /** One place a match becomes THE match, so no caller can attach a socket and forget the clock. */
  const enter = useCallback((found: MatchSnapshot) => {
    receivedAt.current = Date.now()
    setElapsed(0)
    setSnapshot(found)
    attach(found.matchId)
  }, [attach])

  // My user id, for working out which seat I am in. Cheap and local — Supabase reads it from the
  // session already in memory.
  useEffect(() => {
    let cancelled = false
    createClient().auth.getUser().then(({ data }) => {
      if (!cancelled) setUserId(data.user?.id ?? null)
    })
    return () => { cancelled = true }
  }, [])

  // The registry, for the stake options. A failure here is not fatal: `game` stays null, the lobby
  // offers free play only, and the server would have refused a stake anyway.
  useEffect(() => {
    let cancelled = false
    matchApi.game(SLUG)
      .then((found) => { if (!cancelled) setGame(found) })
      .catch(() => { /* free play still works */ })
    return () => { cancelled = true }
  }, [])

  /**
   * Resume whatever this player is already in — or take the challenge in `?c=`, which is what a shared
   * link is (Phase 9).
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

        const resume = active && (
          !invite ||
          active.matchId === invite ||
          active.status !== 'open_challenge'
        )
        if (resume) { enter(active!); return }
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

  // A phone in portrait gets the board turned a quarter turn (Phase 2): upright, the checkers land at
  // about 22px, which is under a thumb. The page decides, so the board stays a pure presenter.
  useEffect(() => {
    const media = window.matchMedia('(max-width: 720px) and (orientation: portrait)')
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

  // Everything below is DERIVED from the snapshot on every render, with no useMemo anywhere. That is a
  // choice, not an oversight: the whole derivation is parsing thirty-odd integers and filtering a list
  // that is never longer than a handful of moves, on a component that repaints five times a second at
  // its busiest. Hand-written memo dependencies here would cost more in "which of these is stale?" than
  // they could ever save, and the compiler memoizes what is worth memoizing anyway.

  // Which seat is mine, worked out on the CLIENT by comparing user ids. Deliberate: the snapshot is one
  // payload broadcast to both players, which is what stops the two boards from ever disagreeing about
  // what happened. A per-viewer `side` field would make it two payloads to save this comparison.
  const viewer: Side = snapshot && userId && snapshot.playerB?.id === userId ? 'b' : 'a'
  const board: Board = parseBoardOr(snapshot?.board)

  const myTurn = !!snapshot && snapshot.turn === viewer && snapshot.status === 'in_progress' && !snapshot.over
  const legal: MatchMove[] = myTurn && snapshot ? snapshot.legalMoves : []

  /** Origins the player may pick up right now. On the bar, that is the only one — the rules say so. */
  const origins = new Set(legal.map((m) => m.from))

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
  const targets = picked === null
    ? []
    : legal.filter((m) => m.from === picked && m.to !== OFF_POINT).map((m) => m.to)

  const canBearOff = picked !== null && legal.some((m) => m.from === picked && m.to === OFF_POINT)

  /* ── acting ───────────────────────────────────────────────────────────────── */

  async function play(from: number, to: number) {
    const move = legal.find((m) => m.from === from && m.to === to)
    if (!move) return
    setError('')
    await connection.current?.move(from, to, move.die)
    sound.play(move.hit ? 'hit' : to === OFF_POINT ? 'bearOff' : 'checker')
  }

  function onPointClick(point: number) {
    if (!myTurn) return
    setError('')

    // A legal destination for what is already picked up? Play it. Checked BEFORE treating the tap as a
    // new pick-up, because a point can be both — moving 8/5 when the 5-point is also a legal origin.
    if (picked !== null && legal.some((m) => m.from === picked && m.to === point)) {
      void play(picked, point)
      return
    }

    // Tapping the picked-up checker again puts it down — unless it is on the bar, where there is
    // nothing else to pick up and putting it down would only strand the player.
    if (picked === point) { setSelected(forcedFromBar ? BAR_POINT : null); return }

    if (origins.has(point)) setSelected(point)
  }

  function onTrayClick() {
    if (!myTurn || picked === null || !canBearOff) return
    void play(picked, OFF_POINT)
  }

  function onBarClick() {
    if (myTurn && origins.has(BAR_POINT)) setSelected(BAR_POINT)
  }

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

  const openChallenge = useCallback(
    (stakeSun: number, visibility: 'link' | 'direct', username?: string, clientSeed?: string) =>
      start(() => matchApi.challenge(SLUG, stakeSun, visibility, username, clientSeed)),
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
    setPhase('closed')
  }, [snapshot])

  /**
   * Rematch: challenge the same person again, at the same stake, DIRECTLY.
   *
   * Directed rather than a fresh public challenge on purpose — "rematch" names an opponent, and a public
   * challenge would be taken by whoever pressed play first, which is not what either player just asked
   * for. The opponent finds it waiting at the top of their lobby.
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
      <div className="pl-shell">
        <Lobby
          onFind={findGame}
          onChallenge={openChallenge}
          onJoin={joinChallenge}
          busy={busy}
          error={error}
          game={game}
        />
      </div>
    )
  }

  const opponentSide: Side = viewer === 'a' ? 'b' : 'a'
  const me = viewer === 'a' ? snapshot.playerA : snapshot.playerB
  const them = viewer === 'a' ? snapshot.playerB : snapshot.playerA
  const waiting = snapshot.status === 'open_challenge'
  const ended = snapshot.over || snapshot.status === 'finished'

  return (
    <div className="pl-shell">
      <header className="pl-head">
        <div>
          <h1 className="pl-title">{t('backgammon')}</h1>
          <p className="pl-sub">
            {snapshot.stake ? t('table.eachStake', { amount: trx(snapshot.stake.stakeSun) }) : t('table.freePlay')}
            {' · '}{t('table.serverClocks')}{' · '}
            {t(`status.${snapshot.status}`)}
          </p>
        </div>
        <div className="pl-head-actions">
          <button
            className="pl-ghost"
            onClick={() => sound.setEnabled(!sound.enabled)}
            aria-label={sound.enabled ? t('table.soundOff') : t('table.soundOn')}
          >
            {sound.enabled ? '🔊' : '🔇'}
          </button>
          <Link className="pl-ghost" href="/dashboard">{t('table.exit')}</Link>
        </div>
      </header>

      <Banner phase={phase} snapshot={snapshot} viewer={viewer} error={error} />

      {waiting && <WaitingFor snapshot={snapshot} />}

      <div className="pl-table">
        <div className="pl-board-col">
          <Seat
            player={them}
            side={opponentSide}
            snapshot={snapshot}
            elapsed={elapsed}
            you={false}
            board={board}
          />

          <BackgammonBoard
            board={board}
            viewer={viewer}
            turn={snapshot.turn}
            dice={snapshot.dice ? { values: snapshot.dice, spent: snapshot.diceSpent } : null}
            legalTargets={targets}
            selectedPoint={picked}
            bearOffTarget={canBearOff}
            onPointClick={onPointClick}
            onBarClick={onBarClick}
            onTrayClick={onTrayClick}
            onCue={(cue) => sound.play(cue)}
            rotated={rotated}
          />

          <Seat
            player={me}
            side={viewer}
            snapshot={snapshot}
            elapsed={elapsed}
            you
            board={board}
          />
        </div>

        <aside className="pl-side">
          <div className="pl-actions">
            {snapshot.canRoll && myTurn && (
              <button className="pl-primary" onClick={() => connection.current?.roll()}>
                🎲 {t('table.roll')}
              </button>
            )}
            {myTurn && snapshot.played.length > 0 && (
              <button className="pl-ghost" onClick={() => connection.current?.undo()}>
                ↶ {t('table.takeBack')}
              </button>
            )}
            {snapshot.status === 'in_progress' && !snapshot.over && (
              <button className="pl-danger" onClick={() => connection.current?.resign()}>
                {t('table.resign')}
              </button>
            )}
            {ended && them?.username && (
              <button className="pl-primary" onClick={rematch} disabled={busy}>
                ↻ {t('table.rematch')}
              </button>
            )}
            {(waiting || ended) && (
              <button className="pl-ghost" onClick={leave}>
                {waiting ? t('table.cancel') : t('table.leave')}
              </button>
            )}
          </div>

          <div className="pl-hint">
            {t(hintKeyFor(snapshot, myTurn, picked, canBearOff))}
          </div>

          <Pot snapshot={snapshot} viewer={viewer} />
          <Fairness snapshot={snapshot} />

          <Link className="pl-linkish pl-side-link" href="/play/backgammon/history">
            {t('history.link')}
          </Link>
        </aside>
      </div>
    </div>
  )
}

/**
 * What a still-open challenge is waiting FOR (Games Phase 9).
 *
 * Three genuinely different states hide behind one `open_challenge` status, and a player who posted a
 * share link needs the link, not a spinner. `visibility` is what tells them apart.
 */
function WaitingFor({ snapshot }: { snapshot: MatchSnapshot }) {
  const t = useTranslations('games')
  const [copied, setCopied] = useState(false)

  if (snapshot.visibility === 'direct') {
    const who = snapshot.invited?.displayName || snapshot.invited?.username
    return (
      <div className="pl-waiting">
        <p className="pl-waiting-head">⏳ {t('waiting.direct', { name: who ?? '' })}</p>
        <p className="pl-waiting-note">{t('waiting.directNote')}</p>
      </div>
    )
  }

  if (snapshot.visibility !== 'link') return null

  // Built in the browser rather than sent by the API: the origin a player should share is the one they
  // are looking at, and an API that guessed it would be wrong behind any proxy or alternate domain.
  const url = typeof window === 'undefined'
    ? ''
    : `${window.location.origin}/play/backgammon?c=${snapshot.matchId}`

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard permission refused, or an insecure origin. The input below is selectable, so there
      // is still a way to copy it — silently doing nothing is fine here.
    }
  }

  return (
    <div className="pl-waiting">
      <p className="pl-waiting-head">🔗 {t('waiting.link')}</p>
      <div className="pl-share">
        <input className="pl-share-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <button className="pl-primary pl-share-copy" onClick={copy}>
          {copied ? t('waiting.copied') : t('waiting.copy')}
        </button>
      </div>
      <p className="pl-waiting-note">{t('waiting.linkNote')}</p>
    </div>
  )
}

/**
 * Where this match's dice come from, shown while it is being played.
 *
 * The commitment is displayed BEFORE the first roll, which is the whole mechanism: a hash published
 * up front is a promise the platform cannot quietly change its mind about. The seed itself is
 * deliberately absent until the game is over — the server does not send it, and if it did, either
 * player could compute every roll still to come.
 */
function Fairness({ snapshot }: { snapshot: MatchSnapshot }) {
  const t = useTranslations('games')
  const f = snapshot.fairness
  if (!f?.commit) return null
  const done = snapshot.over || snapshot.status === 'finished'

  return (
    <div className="pl-fair">
      <p className="pl-fair-head">🔒 {t('fair.head')}</p>
      <p className="pl-fair-line">
        {t('fair.commitment')}
        <code className="pl-fair-code">{f.commit.slice(0, 10)}…{f.commit.slice(-6)}</code>
      </p>
      {f.beaconBlockHash ? (
        <p className="pl-fair-line">
          {t('fair.anchored', { network: f.beaconNetwork ?? 'TRON', block: f.beaconBlockNumber ?? 0 })}
        </p>
      ) : (
        <p className="pl-fair-line">{t('fair.noAnchor')}</p>
      )}
      <p className="pl-fair-note">{done ? t('fair.sealedDone') : t('fair.sealed')}</p>
      {done && (
        <Link className="pl-fair-link" href={`/verify/game/${snapshot.matchId}`} target="_blank" rel="noopener">
          {t('fair.verify')} ↗
        </Link>
      )}
    </div>
  )
}

/**
 * Where the money is, while it is being played for (Games Phase 5).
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
    <div className="pl-pot">
      <p className="pl-pot-head">💰 {t('pot.head')}</p>
      <dl className="pl-pot-rows">
        <div><dt>{t('pot.yourStake')}</dt><dd>{trx(s.stakeSun)} TRX</dd></div>
        <div><dt>{t('pot.pot')}</dt><dd>{trx(s.potSun)} TRX</dd></div>
        <div>
          <dt>{t('pot.rake', { percent: (s.rakeBps / 100).toFixed(2) })}</dt>
          <dd>−{trx(s.rakeSun)} TRX</dd>
        </div>
        <div className="pl-pot-win"><dt>{t('pot.winnerTakes')}</dt><dd>{trx(s.payoutSun)} TRX</dd></div>
      </dl>

      <p className="pl-pot-state">{t(`pot.state.${state}`)}</p>

      {done && !voided && <p className="pl-pot-note">{t('pot.loserOnly')}</p>}
    </div>
  )
}

/* ═══════════════════════ the lobby ═══════════════════════ */

/**
 * Everything a player can do before there is a board: find a game, take a waiting challenge, call
 * somebody out by name, or mint a link to send. Games Phase 9 turned this from a single button into
 * the page a player actually lands on.
 *
 * <b>What it shows about other people is a decision, not a query.</b> The list names the challenger,
 * because "play @someone" and "rematch" cannot mean anything otherwise, and a username is already
 * public at `/u/[username]`. It shows no user ids, no balances, and no private challenges belonging to
 * anyone else — the API does not send them, so there is no branch here that could.
 */
function Lobby({
  onFind, onChallenge, onJoin, busy, error, game,
}: {
  onFind: (stakeSun: number, seed?: string) => void
  onChallenge: (stakeSun: number, visibility: 'link' | 'direct', username?: string, seed?: string) => void
  onJoin: (matchId: string) => void
  busy: boolean
  error: string
  game: GameRegistryEntry | null
}) {
  const t = useTranslations('games')
  const [seed, setSeed] = useState('')
  const [showSeed, setShowSeed] = useState(false)
  const [stakeSun, setStakeSun] = useState(0)
  const [opponent, setOpponent] = useState('')
  const [challenges, setChallenges] = useState<LobbyChallenge[] | null>(null)
  const [stats, setStats] = useState<PlayerStats | null>(null)

  // Whether stakes are offered at all is the REGISTRY's derived flag, not a status this component
  // re-interprets — see matchApi.game. With no registry (a failed fetch) the answer is free play, which
  // is the safe direction: a stake the server would refuse is worse than a stake we did not offer.
  const staking = !!game?.staking
  const options = staking && game ? stakeLadder(game) : []
  const terms = game && stakeSun > 0 ? stakeTerms(stakeSun, game.rake_bps) : null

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
    <div className="pl-lobby">
      <div className="pl-lobby-art" aria-hidden="true">🎲</div>
      <h1 className="pl-title">{t('backgammon')}</h1>
      <p className="pl-lobby-copy">
        {staking ? t('lobby.introStaked') : t('lobby.introFree')}
      </p>

      {stats && stats.played > 0 && <StatStrip stats={stats} />}

      {staking && (
        <div className="pl-stakes">
          <p className="pl-stakes-label">{t('lobby.playFor')}</p>
          <div className="pl-stakes-row">
            <button
              className={`pl-stake ${stakeSun === 0 ? 'on' : ''}`}
              onClick={() => setStakeSun(0)}
              aria-pressed={stakeSun === 0}
            >
              {t('lobby.freeOption')}
            </button>
            {options.map((sun) => (
              <button
                key={sun}
                className={`pl-stake ${stakeSun === sun ? 'on' : ''}`}
                onClick={() => setStakeSun(sun)}
                aria-pressed={stakeSun === sun}
              >
                {trx(sun)} TRX
              </button>
            ))}
          </div>
          {terms && (
            <p className="pl-lobby-note">
              {t('lobby.terms', {
                stake: trx(stakeSun),
                payout: trx(terms.payoutSun),
                rake: ((game?.rake_bps ?? 0) / 100).toFixed(2),
              })}
            </p>
          )}
        </div>
      )}

      {error && <p className="pl-error">{error}</p>}

      <button className="pl-primary pl-lobby-cta" onClick={() => onFind(stakeSun, seed || undefined)} disabled={busy}>
        {busy
          ? t('lobby.looking')
          : stakeSun > 0 ? t('lobby.playForStake', { amount: trx(stakeSun) }) : t('lobby.findGame')}
      </button>

      <ChallengeList challenges={challenges} onJoin={onJoin} busy={busy} />

      {/* ── invite somebody in particular ── */}
      <div className="pl-invite">
        <p className="pl-invite-head">{t('lobby.inviteHead')}</p>
        <div className="pl-invite-row">
          <span className="pl-invite-at" aria-hidden="true">@</span>
          <input
            className="pl-invite-input"
            value={opponent}
            maxLength={40}
            placeholder={t('lobby.usernamePlaceholder')}
            onChange={(e) => setOpponent(e.target.value)}
            aria-label={t('lobby.usernameLabel')}
          />
          <button
            className="pl-ghost"
            disabled={!canChallenge}
            onClick={() => onChallenge(stakeSun, 'direct', opponent.trim(), seed || undefined)}
          >
            {t('lobby.challengeThem')}
          </button>
        </div>
        <button
          className="pl-linkish"
          disabled={busy}
          onClick={() => onChallenge(stakeSun, 'link', undefined, seed || undefined)}
        >
          {t('lobby.makeLink')}
        </button>
        <p className="pl-lobby-note">{t('lobby.inviteNote')}</p>
      </div>

      {/* Tucked behind a toggle on purpose. Supplying your own bytes is a real guarantee and it should
          be available; making everyone step past it before they can play would be theatre, since the
          random one they get otherwise is equally unpredictable to us. */}
      {showSeed ? (
        <div className="pl-seed">
          <label className="pl-seed-label" htmlFor="pl-seed-input">{t('lobby.seedLabel')}</label>
          <input
            id="pl-seed-input"
            className="pl-seed-input"
            value={seed}
            maxLength={64}
            placeholder={t('lobby.seedPlaceholder')}
            onChange={(e) => setSeed(e.target.value)}
          />
          <p className="pl-lobby-note">{t('lobby.seedNote')}</p>
        </div>
      ) : (
        <button className="pl-linkish" onClick={() => setShowSeed(true)}>{t('lobby.chooseSeed')}</button>
      )}

      <p className="pl-lobby-note">
        {staking && stakeSun > 0 ? t('lobby.waitNoteStake') : t('lobby.waitNote')}
      </p>

      <Link className="pl-linkish" href="/play/backgammon/history">{t('history.link')}</Link>
    </div>
  )
}

/** The player's own tally, at a glance. Absent until they have finished a game — zeroes teach nothing. */
function StatStrip({ stats }: { stats: PlayerStats }) {
  const t = useTranslations('games')
  const rate = stats.played > 0 ? Math.round((stats.won / stats.played) * 100) : 0

  return (
    <div className="pl-statstrip">
      <div className="pl-stat"><span className="pl-stat-n">{stats.played}</span><span className="pl-stat-l">{t('stats.played')}</span></div>
      <div className="pl-stat"><span className="pl-stat-n">{stats.won}</span><span className="pl-stat-l">{t('stats.won')}</span></div>
      <div className="pl-stat"><span className="pl-stat-n">{rate}%</span><span className="pl-stat-l">{t('stats.winRate')}</span></div>
      {stats.stakedPlayed > 0 && (
        <div className="pl-stat">
          <span className={`pl-stat-n ${stats.netSun >= 0 ? 'up' : 'down'}`}>
            {stats.netSun >= 0 ? '+' : '−'}{trx(Math.abs(stats.netSun))}
          </span>
          <span className="pl-stat-l">{t('stats.netTrx')}</span>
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

  // null = the first request has not answered yet. An empty list is a real answer and says so; a
  // spinner that never resolves into "nobody is waiting" is how a working lobby looks broken.
  if (challenges === null) return null
  if (challenges.length === 0) {
    return <p className="pl-lobby-note pl-empty">{t('lobby.nobodyWaiting')}</p>
  }

  return (
    <div className="pl-challenges">
      <p className="pl-challenges-head">{t('lobby.waitingHead', { count: challenges.length })}</p>
      <ul className="pl-challenge-list">
        {challenges.map((c) => {
          const who = c.challenger.displayName || c.challenger.username || t('lobby.someone')
          return (
            <li key={c.matchId} className={`pl-challenge ${c.forMe ? 'for-me' : ''} ${c.mine ? 'mine' : ''}`}>
              <Avatar src={c.challenger.avatarUrl} name={who} size={34} />
              <div className="pl-challenge-who">
                <span className="pl-challenge-name">{c.mine ? t('lobby.yours') : who}</span>
                <span className="pl-challenge-meta">
                  {c.stakeSun > 0 ? t('lobby.forStake', { amount: trx(c.stakeSun) }) : t('lobby.free')}
                  {c.forMe && ` · ${t('lobby.forYou')}`}
                  {c.mine && c.visibility === 'link' && ` · ${t('lobby.byLink')}`}
                  {c.mine && c.visibility === 'direct' && ` · ${t('lobby.invited')}`}
                </span>
              </div>
              {!c.mine && (
                <button className="pl-primary pl-challenge-join" disabled={busy} onClick={() => onJoin(c.matchId)}>
                  {t('lobby.join')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/* ═══════════════════════ pieces ═══════════════════════ */

/**
 * A player's card: who they are, whether they are connected, their clock and their pip count.
 *
 * The clock is COMPUTED here from the last snapshot plus how long ago it arrived — the same arithmetic
 * the server does, so the number on screen and the number that will decide the game agree. It is never
 * counted down independently, because a browser tab that was asleep for a minute would come back
 * believing a minute of thinking had happened.
 */
function Seat({
  player, side, snapshot, elapsed, you, board,
}: {
  player: MatchPlayer | null
  side: Side
  snapshot: MatchSnapshot
  elapsed: number
  you: boolean
  board: Board
}) {
  const t = useTranslations('games')
  const onRoll = snapshot.turn === side && snapshot.status === 'in_progress' && !snapshot.over
  const clock = snapshot.clock
  const live = snapshot.status === 'in_progress' && !snapshot.over

  const perMove = clock ? Math.max(0, clock.perMoveRemainingMs - (onRoll && live ? elapsed : 0)) : null
  const bankBase = clock ? (side === 'a' ? clock.reserveMsA : clock.reserveMsB) : 0
  const overspend = clock && onRoll && live ? Math.max(0, elapsed - clock.perMoveRemainingMs) : 0
  const reserve = clock ? Math.max(0, bankBase - overspend) : null

  const urgent = onRoll && live && perMove !== null && perMove <= 0 && (reserve ?? 0) < 15_000
  const present = side === 'a' ? snapshot.presence.a : snapshot.presence.b
  const won = snapshot.over && snapshot.winner === side

  return (
    <div className={`pl-seat ${onRoll ? 'pl-seat-active' : ''}`}>
      <div className="pl-seat-who">
        <span
          className={`pl-dot ${present ? 'on' : 'off'}`}
          title={present ? t('table.connected') : t('table.disconnected')}
        />
        <span className="pl-name">
          {player?.displayName || player?.username || (you ? t('table.you') : t('table.waitingOpponent'))}
        </span>
        {you && <span className="pl-you">{t('table.youTag')}</span>}
        {won && <span className="pl-won">{t('table.wonTag')}</span>}
      </div>
      <div className="pl-seat-meta">
        <span className="pl-pip">{t('table.pip', { count: pipCount(board, side) })}</span>
        {clock && (
          <span className={`pl-clock ${urgent ? 'bgm-clock-urgent' : ''} ${onRoll && live ? 'live' : ''}`}>
            {perMove !== null && perMove > 0
              ? formatMs(perMove)
              : <><span className="pl-clock-flag">+</span>{formatMs(reserve ?? 0)}</>}
          </span>
        )}
      </div>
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

  if (error) return <div className="pl-banner error">{error}</div>
  if (phase === 'superseded') return <div className="pl-banner">{t('banner.superseded')}</div>
  if (phase === 'reconnecting') return <div className="pl-banner">{t('banner.reconnecting')}</div>
  if (phase === 'closed' && snapshot.status === 'in_progress') {
    return <div className="pl-banner error">{t('banner.disconnected')}</div>
  }

  if (snapshot.over || snapshot.status === 'finished') {
    const mine = snapshot.winner === viewer
    return (
      <div className={`pl-banner ${mine ? 'win' : ''}`}>
        {mine ? t('banner.youWon') : t('banner.youLost')} — {t(resultKeyFor(snapshot.resultKind))}
      </div>
    )
  }
  if (snapshot.status === 'open_challenge') return <div className="pl-banner">{t('banner.waitingChallenge')}</div>
  if (snapshot.status === 'matched') return <div className="pl-banner">{t('banner.dealing')}</div>

  const theirs = snapshot.turn !== viewer
  const away = snapshot.turn === 'a' ? !snapshot.presence.a : !snapshot.presence.b

  // Games Phase 6. Said plainly and to BOTH seats, because the alternative is a clock that looks
  // frozen: the player who dropped needs to know they have a moment, and the one waiting needs to know
  // why the flag has not fallen. It is once per match, and saying so is what stops it reading as a bug.
  const grace = snapshot.clock?.graceRemainingMs ?? 0
  if (grace > 0 && away) {
    const seconds = Math.ceil(grace / 1000)
    return (
      <div className="pl-banner">
        {theirs ? t('banner.graceThem', { seconds }) : t('banner.graceYou', { seconds })}
      </div>
    )
  }

  if (theirs && away) return <div className="pl-banner">{t('banner.opponentAway')}</div>
  return null
}

/* ═══════════════════════ small helpers ═══════════════════════ */

/**
 * Parse the position, falling back to the opening while the first snapshot is in flight.
 *
 * The catch is not defensive noise: `parseBoard` throws rather than guessing on anything it does not
 * fully understand, which is the right behaviour for the Phase 4 verifier and the wrong behaviour for
 * a render — a board that cannot be drawn must not take the page down with it. The snapshot's
 * `problem` field is what tells the player something is wrong.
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
    default: return 'result.over'
  }
}

function hintKeyFor(snapshot: MatchSnapshot, myTurn: boolean, picked: number | null, canBearOff: boolean): string {
  if (snapshot.over) return 'hint.over'
  if (snapshot.status === 'cancelled') return 'hint.cancelled'
  if (snapshot.status !== 'in_progress') {
    return snapshot.stake ? 'hint.stakeHeldLater' : 'hint.freeMatch'
  }
  if (!myTurn) return 'hint.theirTurn'
  if (snapshot.canRoll) return 'hint.roll'
  if (picked === BAR_POINT) return 'hint.fromBar'
  if (canBearOff) return 'hint.bearOff'
  if (picked !== null) return 'hint.moveThere'
  return 'hint.pickUp'
}
