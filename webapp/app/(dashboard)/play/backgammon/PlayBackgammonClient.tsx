'use client'

/**
 * MY CLOVER — the live backgammon table (Games Phase 3).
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
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { useTableSound } from '@/components/games/backgammon/useTableSound'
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
  type MatchMove,
  type MatchPlayer,
  type MatchSnapshot,
} from '@/lib/games/game-connection'
import { stakeLadder, stakeTerms } from '@/lib/games/registry'
import './play.css'

const SLUG = 'backgammon'

/** sun → TRX for display. Never for arithmetic that decides money — that is all integer sun, server-side. */
const trx = (sun: number) => (sun / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })

/** A board to draw while the first snapshot is in flight — never a position anyone can act on. */
const OPENING = 'pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0'

export default function PlayBackgammonClient() {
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

  // Resume whatever this player is already in. Runs once; the socket owns everything after that.
  useEffect(() => {
    let cancelled = false
    matchApi
      .active(SLUG)
      .then((found) => {
        if (cancelled || !found) return
        receivedAt.current = Date.now()
        setElapsed(0)
        setSnapshot(found)
        attach(found.matchId)
      })
      .catch((e: Error) => { if (!cancelled) setError(e.message) })
    return () => { cancelled = true }
  }, [attach])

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

  const findGame = useCallback(async (stakeSun: number, clientSeed?: string) => {
    setBusy(true)
    setError('')
    try {
      const found = await matchApi.quick(SLUG, stakeSun, clientSeed)
      if (!found) return
      receivedAt.current = Date.now()
      setElapsed(0)
      setSnapshot(found)
      attach(found.matchId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not find a game.')
    } finally {
      setBusy(false)
    }
  }, [attach])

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

  /* ── render ───────────────────────────────────────────────────────────────── */

  if (!snapshot) {
    return (
      <div className="pl-shell">
        <Lobby onFind={findGame} busy={busy} error={error} game={game} />
      </div>
    )
  }

  const opponentSide: Side = viewer === 'a' ? 'b' : 'a'
  const me = viewer === 'a' ? snapshot.playerA : snapshot.playerB
  const them = viewer === 'a' ? snapshot.playerB : snapshot.playerA
  const waiting = snapshot.status === 'open_challenge'

  return (
    <div className="pl-shell">
      <header className="pl-head">
        <div>
          <h1 className="pl-title">Backgammon</h1>
          <p className="pl-sub">
            {snapshot.stake ? `${trx(snapshot.stake.stakeSun)} TRX each` : 'Free play'}
            {' · server-authoritative clocks · '}
            {snapshot.status.replace('_', ' ')}
          </p>
        </div>
        <div className="pl-head-actions">
          <button className="pl-ghost" onClick={() => sound.setEnabled(!sound.enabled)}>
            {sound.enabled ? '🔊' : '🔇'}
          </button>
          <Link className="pl-ghost" href="/dashboard">Exit</Link>
        </div>
      </header>

      <Banner phase={phase} snapshot={snapshot} viewer={viewer} error={error} />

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
                🎲 Roll
              </button>
            )}
            {myTurn && snapshot.played.length > 0 && (
              <button className="pl-ghost" onClick={() => connection.current?.undo()}>
                ↶ Take back
              </button>
            )}
            {snapshot.status === 'in_progress' && !snapshot.over && (
              <button className="pl-danger" onClick={() => connection.current?.resign()}>
                Resign
              </button>
            )}
            {(waiting || snapshot.over || snapshot.status === 'finished') && (
              <button className="pl-ghost" onClick={leave}>
                {waiting ? 'Cancel' : 'Leave table'}
              </button>
            )}
          </div>

          <div className="pl-hint">
            {hintFor(snapshot, myTurn, picked, canBearOff)}
          </div>

          <Pot snapshot={snapshot} viewer={viewer} />
          <Fairness snapshot={snapshot} />
        </aside>
      </div>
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
  const f = snapshot.fairness
  if (!f?.commit) return null
  const done = snapshot.over || snapshot.status === 'finished'

  return (
    <div className="pl-fair">
      <p className="pl-fair-head">🔒 Provably fair</p>
      <p className="pl-fair-line">
        Dice commitment
        <code className="pl-fair-code">{f.commit.slice(0, 10)}…{f.commit.slice(-6)}</code>
      </p>
      {f.beaconBlockHash ? (
        <p className="pl-fair-line">
          Anchored to {f.beaconNetwork ?? 'TRON'} block <strong>{f.beaconBlockNumber}</strong>
        </p>
      ) : (
        <p className="pl-fair-line">No chain anchor — the beacon was unreachable when this match started.</p>
      )}
      <p className="pl-fair-note">
        {done
          ? 'The seed is now published. Recompute every roll yourself:'
          : 'The seed stays sealed until the match ends — then every roll can be recomputed from it.'}
      </p>
      {done && (
        <Link className="pl-fair-link" href={`/verify/game/${snapshot.matchId}`} target="_blank" rel="noopener">
          Verify this match ↗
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
  const s = snapshot.stake
  if (!s) return null

  const done = snapshot.over || snapshot.status === 'finished'
  const won = done && snapshot.winner === viewer
  const voided = snapshot.status === 'voided'

  return (
    <div className="pl-pot">
      <p className="pl-pot-head">💰 The pot</p>
      <dl className="pl-pot-rows">
        <div><dt>Your stake</dt><dd>{trx(s.stakeSun)} TRX</dd></div>
        <div><dt>Pot</dt><dd>{trx(s.potSun)} TRX</dd></div>
        <div><dt>Rake ({(s.rakeBps / 100).toFixed(2)}%)</dt><dd>−{trx(s.rakeSun)} TRX</dd></div>
        <div className="pl-pot-win"><dt>Winner takes</dt><dd>{trx(s.payoutSun)} TRX</dd></div>
      </dl>

      <p className="pl-pot-state">
        {voided
          ? 'This match was voided — both stakes were returned. No coin ever left your wallet.'
          : !done
            ? s.held
              ? 'Both stakes are held. Nothing has moved: the coin stays in your own wallet until the game ends.'
              : 'This match is not holding a stake.'
            : s.paid
              ? won ? 'Paid. The winnings are in your wallet.' : 'Settled. Your stake has been transferred.'
              : s.settled
                ? won
                  ? 'You won. The transfer is on its way — it lands once the chain confirms it, usually about a minute.'
                  : 'Settled. Your stake is being transferred; it leaves your wallet once the chain confirms it.'
                : 'Settling…'}
      </p>

      {done && !voided && (
        <p className="pl-pot-note">
          Only the loser&apos;s stake moves on-chain. The winner&apos;s own stake never left their wallet,
          so nothing is transferred twice and no network fee is paid to send you your own coin.
        </p>
      )}
    </div>
  )
}

/* ═══════════════════════ pieces ═══════════════════════ */

function Lobby({
  onFind, busy, error, game,
}: {
  onFind: (stakeSun: number, seed?: string) => void
  busy: boolean
  error: string
  game: GameRegistryEntry | null
}) {
  const [seed, setSeed] = useState('')
  const [showSeed, setShowSeed] = useState(false)
  const [stakeSun, setStakeSun] = useState(0)

  // Whether stakes are offered at all is the REGISTRY's derived flag, not a status this component
  // re-interprets — see matchApi.game. With no registry (a failed fetch) the answer is free play, which
  // is the safe direction: a stake the server would refuse is worse than a stake we did not offer.
  const staking = !!game?.staking
  const options = staking && game ? stakeLadder(game) : []
  const terms = game && stakeSun > 0 ? stakeTerms(stakeSun, game.rake_bps) : null

  return (
    <div className="pl-lobby">
      <div className="pl-lobby-art" aria-hidden="true">🎲</div>
      <h1 className="pl-title">Backgammon</h1>
      <p className="pl-lobby-copy">
        A live game against another player{staking ? ' — free, or for a TRX stake' : '. Free — no stake, no wallet'}.
        The clock, the dice and every move are decided on the server, and the dice are{' '}
        <strong>provably fair</strong>: you get the commitment before the first roll and can recompute
        every die yourself when the game ends.
      </p>

      {staking && (
        <div className="pl-stakes">
          <p className="pl-stakes-label">Play for</p>
          <div className="pl-stakes-row">
            <button
              className={`pl-stake ${stakeSun === 0 ? 'on' : ''}`}
              onClick={() => setStakeSun(0)}
              aria-pressed={stakeSun === 0}
            >
              Free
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
              Both players put up {trx(stakeSun)} TRX. The winner takes {trx(terms.payoutSun)} TRX after a{' '}
              {((game?.rake_bps ?? 0) / 100).toFixed(2)}% rake. Your stake is <strong>held, not moved</strong> —
              it stays in your own wallet until the game ends.
            </p>
          )}
        </div>
      )}

      {error && <p className="pl-error">{error}</p>}
      <button className="pl-primary pl-lobby-cta" onClick={() => onFind(stakeSun, seed || undefined)} disabled={busy}>
        {busy
          ? 'Looking for an opponent…'
          : stakeSun > 0 ? `Play for ${trx(stakeSun)} TRX` : 'Find a game'}
      </button>

      {/* Tucked behind a toggle on purpose. Supplying your own bytes is a real guarantee and it should
          be available; making everyone step past it before they can play would be theatre, since the
          random one they get otherwise is equally unpredictable to us. */}
      {showSeed ? (
        <div className="pl-seed">
          <label className="pl-seed-label" htmlFor="pl-seed-input">Your dice seed</label>
          <input
            id="pl-seed-input"
            className="pl-seed-input"
            value={seed}
            maxLength={64}
            placeholder="letters, digits, - or _ (4–64)"
            onChange={(e) => setSeed(e.target.value)}
          />
          <p className="pl-lobby-note">
            Mixed into every roll of this match. Leave it blank and a random one is used — the point is
            only that these bytes are not ours to choose.
          </p>
        </div>
      ) : (
        <button className="pl-linkish" onClick={() => setShowSeed(true)}>Choose my own dice seed</button>
      )}

      <p className="pl-lobby-note">
        If nobody is waiting, your challenge stays open until someone takes it
        {staking && stakeSun > 0 ? ' at the same stake' : ''}.
      </p>
    </div>
  )
}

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
        <span className={`pl-dot ${present ? 'on' : 'off'}`} title={present ? 'Connected' : 'Disconnected'} />
        <span className="pl-name">
          {player?.displayName || player?.username || (you ? 'You' : 'Waiting for an opponent…')}
        </span>
        {you && <span className="pl-you">you</span>}
        {won && <span className="pl-won">won</span>}
      </div>
      <div className="pl-seat-meta">
        <span className="pl-pip">pip {pipCount(board, side)}</span>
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
  if (error) return <div className="pl-banner error">{error}</div>
  if (phase === 'superseded') return <div className="pl-banner">You opened this table in another tab. This one is now idle.</div>
  if (phase === 'reconnecting') return <div className="pl-banner">Reconnecting… your clock is still running.</div>
  if (phase === 'closed' && snapshot.status === 'in_progress') return <div className="pl-banner error">Disconnected. Reload to return to the table.</div>

  if (snapshot.over || snapshot.status === 'finished') {
    const mine = snapshot.winner === viewer
    return (
      <div className={`pl-banner ${mine ? 'win' : ''}`}>
        {mine ? 'You won' : 'You lost'} — {describeResult(snapshot.resultKind)}
      </div>
    )
  }
  if (snapshot.status === 'open_challenge') return <div className="pl-banner">Waiting for an opponent to take your challenge…</div>
  if (snapshot.status === 'matched') return <div className="pl-banner">Opponent found. Dealing…</div>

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
        {theirs
          ? `Your opponent dropped with almost no time left — they have ${seconds}s to return. This happens once per match.`
          : `You reconnected with almost no time left. You have ${seconds}s before the flag falls — once per match.`}
      </div>
    )
  }

  if (theirs && away) return <div className="pl-banner">Your opponent is disconnected — their clock is still running.</div>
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

function describeResult(kind: string | null): string {
  switch (kind) {
    case 'normal': return 'a single game'
    case 'gammon': return 'a gammon'
    case 'backgammon': return 'a backgammon'
    case 'resign': return 'by resignation'
    case 'timeout': return 'on time'
    default: return 'game over'
  }
}

function hintFor(snapshot: MatchSnapshot, myTurn: boolean, picked: number | null, canBearOff: boolean): string {
  if (snapshot.over) return 'Every roll and move was recorded — open the verify page to recompute the whole game yourself.'
  if (snapshot.status === 'cancelled') return 'This match was cancelled before it was dealt. Nothing was staked.'
  if (snapshot.status !== 'in_progress') {
    return snapshot.stake
      ? 'Your stake is held once both players are at the table — never before.'
      : 'This is a free match. No stake, no wallet.'
  }
  if (!myTurn) return 'Your opponent is thinking.'
  if (snapshot.canRoll) return 'Roll the dice to start your turn.'
  if (picked === BAR_POINT) return 'You must enter from the bar before anything else can move.'
  if (canBearOff) return 'Tap your tray to bear this checker off.'
  if (picked !== null) return 'Tap a highlighted point to move there, or tap the checker again to put it down.'
  return 'Tap one of your checkers to pick it up.'
}
