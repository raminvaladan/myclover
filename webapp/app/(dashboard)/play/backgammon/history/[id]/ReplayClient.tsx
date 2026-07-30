'use client'

/**
 * MY CLOVER — match details: what happened, move by move, on the board it happened on.
 *
 * ── Why this is not the verify page ─────────────────────────────────────────────────────────────
 * /verify/game/[id] answers "was this fair?" and is built like an audit: checks, published inputs, a
 * verdict banner. This answers "what happened?" — the same transcript, presented as a game to read.
 * Different question, different page. They share the one thing that must not be duplicated: the
 * verifier.
 *
 * ── Why it still runs the verifier ──────────────────────────────────────────────────────────────
 * `verifyMatch` is the only thing in the browser that turns a transcript into positions: it replays
 * every ply through the ported rules engine, which is exactly the work a review needs. A second,
 * "lighter" replay would be a second implementation of the rules — one that could disagree with the
 * board the players actually saw, which is the one thing a review must never do.
 *
 * ── The honest version of "match analysis" ──────────────────────────────────────────────────────
 * The screen this is modelled on shows a performance rating, an error count, a blunder count, and for
 * every ply the moves the player COULD have made with each one's win probability. Every one of those
 * numbers comes from a bot evaluating positions. **There is no such bot here**, so none of those
 * numbers appear — an invented "Novice (40.00)" would be the single most dishonest pixel on a site
 * whose whole argument is that you can recompute what it tells you.
 *
 * What replaces them is the thing that model cannot do. Every roll in this match was DERIVED, and the
 * derivation is checkable: expand a roll and it shows the exact message that was HMAC'd, recomputes
 * the dice from the published seeds in this browser, and says whether the result matches what was
 * recorded. That is a stronger claim about a game than a bot's opinion of it, and it is ours.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import Avatar from '@/components/ui/Avatar'
import {
  OFF_POINT,
  parseBoard,
  parsePlay,
  pipCount,
  type CheckerMove,
  type Side,
} from '@/lib/games/backgammon-board'
import {
  deriveRoll,
  rollMessage,
  verifyMatch,
  type ReplayStep,
  type VerifyPayload,
  type VerifyReport,
} from '@/lib/games/backgammon-verify'
import './replay.css'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
const EMPTY = 'pts=|barA=0|barB=0|offA=0|offB=0'

/** Milliseconds per ply on autoplay. Slow enough to follow a hit, fast enough to sit through. */
const TEMPO = 1100

type Phase = 'loading' | 'ready' | 'notFound' | 'error'

const EMPTY_STEPS: ReplayStep[] = []

/** The list can be narrowed to the plies worth finding again. All four are FACTS, not judgements. */
type Filter = 'all' | 'hits' | 'doubles' | 'bearoff'

export default function ReplayClient({ id }: { id: string }) {
  const t = useTranslations('games')

  const [phase, setPhase] = useState<Phase>('loading')
  const [payload, setPayload] = useState<VerifyPayload | null>(null)
  const [report, setReport] = useState<VerifyReport | null>(null)
  const [step, setStep] = useState(0)
  const [seat, setSeat] = useState<Side>('a')
  const [playing, setPlaying] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [openPly, setOpenPly] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`${API}/api/v1/games/matches/${id}/verify`, { cache: 'no-store' })
        if (cancelled) return
        // 404 is both "no such match" and "still being played" — a live match is deliberately not
        // published, because its seed would let either player compute every roll still to come.
        if (res.status === 404) { setPhase('notFound'); return }
        if (!res.ok) { setPhase('error'); return }

        const body = (await res.json()) as VerifyPayload
        const checked = await verifyMatch(body)
        if (cancelled) return
        setPayload(body)
        setReport(checked)
        setPhase('ready')
      } catch {
        if (!cancelled) setPhase('error')
      }
    })()
    return () => { cancelled = true }
  }, [id])

  // A stable reference: `?? []` is a NEW array every render, and three memos below depend on it.
  const steps = useMemo(() => report?.replay ?? EMPTY_STEPS, [report])
  const last = Math.max(0, steps.length - 1)
  const atEnd = step >= last

  /**
   * Autoplay: one timer per ply, cancelled by the effect's own cleanup.
   *
   * `atEnd` stops it by making the effect a no-op rather than by flipping `playing` from inside —
   * setting state in an effect body is a cascading render, and it also means the end of the game is
   * stored in two places that can disagree. The end is `step >= last`; nothing else remembers it.
   */
  useEffect(() => {
    if (!playing || atEnd) return
    const timer = setTimeout(() => setStep((s) => Math.min(last, s + 1)), TEMPO)
    return () => clearTimeout(timer)
  }, [playing, step, last, atEnd])

  const go = useCallback((next: number) => {
    setPlaying(false)
    setStep(Math.max(0, Math.min(last, next)))
  }, [last])

  // Pressing play at the end watches it again, rather than being a disabled button on the one screen
  // where "again" is the obvious thing to want. It does not loop on its own — that would be a
  // carousel, and the reader came here for one game.
  const toggle = useCallback(() => {
    if (atEnd) { setStep(0); setPlaying(true); return }
    setPlaying((p) => !p)
  }, [atEnd])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(step + 1)
      else if (e.key === 'ArrowLeft') go(step - 1)
      else if (e.key === ' ') { e.preventDefault(); toggle() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, step, toggle])

  /* ── the tallies, all of them counted from the transcript ────────────────── */

  const tally = useMemo(() => summarise(steps), [steps])

  const rows = useMemo(() => buildRows(steps), [steps])
  const shown = useMemo(() => rows.filter((r) => matches(r, filter)), [rows, filter])
  const counts = useMemo(() => ({
    all: rows.length,
    hits: rows.filter((r) => matches(r, 'hits')).length,
    doubles: rows.filter((r) => matches(r, 'doubles')).length,
    bearoff: rows.filter((r) => matches(r, 'bearoff')).length,
  }), [rows])

  if (phase === 'loading') {
    return <Shell><p className="md-muted">{t('replay.loading')}</p></Shell>
  }
  if (phase === 'notFound') {
    return (
      <Shell>
        <h1 className="md-title">{t('replay.notFound')}</h1>
        <p className="md-muted">{t('replay.notFoundBody')}</p>
        <Link className="md-btn" href="/play/backgammon/history">{t('replay.back')}</Link>
      </Shell>
    )
  }
  if (phase === 'error' || !payload || !report) {
    return (
      <Shell>
        <h1 className="md-title">{t('replay.error')}</h1>
        <Link className="md-btn" href="/play/backgammon/history">{t('replay.back')}</Link>
      </Shell>
    )
  }

  const current: ReplayStep | undefined = steps[Math.min(step, last)]
  const nameA = payload.players.a?.displayName || payload.players.a?.username || t('replay.playerA')
  const nameB = payload.players.b?.displayName || payload.players.b?.username || t('replay.playerB')
  const board = current?.board ?? parseBoard(EMPTY)

  // The arrows describe the ply currently on screen, and only when that ply was a move.
  const arrows = current && (current.kind === 'move') && current.play && current.side !== 'system'
    ? { moves: safeParse(current.play), side: current.side }
    : null

  return (
    <div className="md-app">
      <aside className="md-panel">
        <header className="md-head">
          <Link className="md-back" href="/play/backgammon/history" aria-label={t('replay.back')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </Link>
          <h1 className="md-title">{t('details.title')}</h1>
          <button
            className="md-auto"
            onClick={toggle}
            aria-label={playing && !atEnd ? t('replay.pause') : t('replay.play')}
          >
            {playing && !atEnd
              ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="6" width="3.4" height="12" rx="1" /><rect x="13.6" y="6" width="3.4" height="12" rx="1" /></svg>
              : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>}
          </button>
        </header>

        <div className="md-versus">
          <Seatling
            name={nameA} avatar={payload.players.a?.avatarUrl}
            colour="light" winner={payload.winner === 'a'}
          />
          <Seatling
            name={nameB} avatar={payload.players.b?.avatarUrl}
            colour="dark" winner={payload.winner === 'b'} flip
          />
        </div>

        {/* ── what the platform actually recorded ── */}
        <h2 className="md-h2">{t('details.stats')}</h2>
        <dl className="md-stats">
          <Stat label={t('details.outcome')} a={payload.winner === 'a' ? t('details.won') : '—'} b={payload.winner === 'b' ? t('details.won') : '—'} />
          <Stat label={t('details.hitsMade')} a={tally.hits.a} b={tally.hits.b} />
          <Stat label={t('details.doubles')} a={tally.doubles.a} b={tally.doubles.b} />
          <Stat label={t('details.borneOff')} a={tally.off.a} b={tally.off.b} />
          <Stat label={t('details.pipsLeft')} a={tally.pips.a} b={tally.pips.b} />
        </dl>

        <dl className="md-facts">
          <div><dt>{t('details.plies')}</dt><dd>{tally.plies}</dd></div>
          <div><dt>{t('details.duration')}</dt><dd>{duration(payload.startedAt, payload.finishedAt) ?? '—'}</dd></div>
          <div><dt>{t('details.ended')}</dt><dd>{t(resultKeyFor(payload.resultKind))}</dd></div>
          <div><dt>{t('details.stake')}</dt><dd>{payload.stakeSun > 0 ? `${(payload.stakeSun / 1e6).toLocaleString()} TRX` : t('lobby.free')}</dd></div>
        </dl>

        {/* ── the part a bot cannot do ── */}
        <Verdict report={report} />

        {/* ── the plies ── */}
        <div className="md-moves-head">
          <h2 className="md-h2">{t('details.moves')}</h2>
          <button className="md-seat" onClick={() => setSeat(seat === 'a' ? 'b' : 'a')}>
            {t('replay.seat', { name: seat === 'a' ? nameA : nameB })}
          </button>
        </div>

        <div className="md-filters" role="tablist">
          {(['all', 'hits', 'doubles', 'bearoff'] as Filter[]).map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              className={`md-chip ${filter === f ? 'on' : ''} ${f}`}
              onClick={() => setFilter(f)}
            >
              {t(`details.filter.${f}`)} ({counts[f]})
            </button>
          ))}
        </div>

        {shown.length === 0 ? (
          <p className="md-muted md-empty">{t('details.noneMatch')}</p>
        ) : (
          <ol className="md-list">
            {shown.map((r) => (
              <MoveRow
                key={r.index}
                row={r}
                open={openPly === r.index}
                current={r.index === Math.min(step, last)}
                nameA={nameA}
                nameB={nameB}
                payload={payload}
                onJump={() => go(r.index)}
                onToggle={() => setOpenPly(openPly === r.index ? null : r.index)}
              />
            ))}
          </ol>
        )}
      </aside>

      <main className="md-stage">
        <div className="md-board-box">
          {!report.ok && <p className="md-warn">⚠ {t('replay.doesNotCheckOut')}</p>}
          {/* 🩸 **This board is NEVER rotated, and that is the opposite of the live table on purpose.**
              It used to copy the table's quarter-turn rule, and copying it was the bug. Rotation wins
              there because the board IS the screen and you TAP the checkers — the 44 pt argument. Here
              the board sits in a slot above the details panel which is always WIDER THAN TALL, and a
              rotated board in a wide box is height-bound: it can only be 0.71 × the box height across,
              so it shrank itself while leaving most of the box empty on either side.

              Measured off the rendered board's own DOM (`circle[r=29]`), at 390 wide:
                • Safari, 664 dvh — rotated 179×250 px, checker ⌀ **12.96**, filling **48%** of the box
                  with **191 px** of it empty sideways; upright 350×250, checker ⌀ **18.15 (+40%)**,
                  **95%** filled, 20 px empty. This is the case in Ramin's screenshot.
                • installed, 844 dvh — rotated 248×347, checker 17.99; upright 370×264, checker 19.16
                  (+7%), and the 122 px of empty side space goes to zero.
              The one thing that gets smaller is the point number at the installed size (7.2 → 6.4 px),
              because `.bgm-rotated .bgm-point-num` is 19 px against 17 upright. Worth it: nobody taps
              this board, so the 44 pt argument that decided the live table does not apply here at all.

              ⚠️ The rule, if this layout ever changes: **upright is the bigger board whenever the BOX
              is wider than it is tall.** It is the box's shape that decides, not the phone's — and the
              measured box ratio here runs from 1.04 (430×932 installed) to 2.56 (390 with the bars),
              so it is never close. */}
          <BackgammonBoard
            board={board}
            viewer={seat}
            turn={current?.turn ?? null}
            dice={current?.dice ? { values: current.dice } : null}
            arrows={arrows}
          />
        </div>

        <div className="md-transport">
          <button className="md-tbtn" onClick={() => go(0)} disabled={step === 0} aria-label={t('replay.restart')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L9 12l9 6zM7 6v12" /></svg>
          </button>
          <button className="md-tbtn" onClick={() => go(step - 1)} disabled={step === 0} aria-label={t('replay.prev')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <input
            className="md-scrub"
            type="range"
            min={0}
            max={last}
            value={Math.min(step, last)}
            onChange={(e) => go(Number(e.currentTarget.value))}
            aria-label={t('replay.scrub')}
          />
          <span className="md-step">{Math.min(step, last)} / {last}</span>
          <button className="md-tbtn" onClick={() => go(step + 1)} disabled={step >= last} aria-label={t('replay.next')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>

        <p className="md-caption">
          {captionFor(current, nameA, nameB, t)}
          {current?.problem && <span className="md-problem"> ⚠ {current.problem}</span>}
        </p>
      </main>
    </div>
  )
}

/* ═══════════════════════ the verdict ═══════════════════════ */

/**
 * The four independent claims the verifier checked, in the reader's own browser.
 *
 * Kept as four lines rather than one green tick on purpose: a page that collapses them is asking to
 * be trusted rather than proving anything, and one of them — the chain anchor — is genuinely weaker
 * on some matches and says so.
 */
function Verdict({ report }: { report: VerifyReport }) {
  const t = useTranslations('games')
  return (
    <section className={`md-verdict ${report.ok ? 'ok' : 'bad'}`}>
      <h2 className="md-h2">{t('details.verified')}</h2>
      <p className="md-verdict-lead">
        {report.ok ? t('details.verifiedYes') : t('details.verifiedNo')}
      </p>
      <ul className="md-checks">
        {report.checks.map((c) => (
          <li key={c.key} className={c.status}>
            <span className="md-check-mark" aria-hidden="true">
              {c.status === 'pass' ? '✓' : c.status === 'fail' ? '✕' : 'i'}
            </span>
            <span>
              <b>{c.label}</b>
              <em>{c.detail}</em>
            </span>
          </li>
        ))}
      </ul>
      <p className="md-verdict-foot">
        {t('details.checkedCounts', { rolls: report.rollsChecked, moves: report.movesChecked })}
      </p>
    </section>
  )
}

/* ═══════════════════════ one ply in the list ═══════════════════════ */

interface Row {
  /** Index into the replay array, so jumping is exact. */
  index: number
  ply: number
  side: Side
  dice: [number, number] | null
  play: string | null
  kind: ReplayStep['kind']
  hit: boolean
  bearOff: boolean
  double: boolean
  /**
   * Which roll of the fairness stream produced this turn's dice — counted over ROLL plies only.
   * The transcript's own ply numbers include moves and system entries, so using them as the key would
   * ask the verifier for the wrong roll and report an honest match as tampered.
   */
  rollIndex: number | null
}

function MoveRow({
  row, open, current, nameA, nameB, payload, onJump, onToggle,
}: {
  row: Row
  open: boolean
  current: boolean
  nameA: string
  nameB: string
  payload: VerifyPayload
  onJump: () => void
  onToggle: () => void
}) {
  const t = useTranslations('games')
  const tokens = row.play ? row.play.trim().split(/\s+/) : []

  return (
    <li className={`md-row ${current ? 'current' : ''} ${open ? 'open' : ''}`}>
      <div className="md-row-main">
        <span className="md-ply">{row.ply}</span>
        <span className={`md-side ${row.side === 'a' ? 'light' : 'dark'}`} title={row.side === 'a' ? nameA : nameB} />
        {row.dice && (
          <span className="md-dice">
            <MiniDie value={row.dice[0]} light={row.side === 'a'} />
            <MiniDie value={row.dice[1]} light={row.side === 'a'} />
          </span>
        )}
        <span className="md-play">
          {tokens.length > 0
            ? tokens.map((tok, i) => (
                <code key={i} className={tok.endsWith('*') ? 'hit' : tok.endsWith('off') ? 'off' : ''}>{tok}</code>
              ))
            : <code className="pass">{t(`details.kind.${row.kind}`)}</code>}
        </span>
        <button className="md-jump" onClick={onJump} aria-label={t('details.jump')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
        </button>
        <button className={`md-expand ${open ? 'on' : ''}`} onClick={onToggle} aria-expanded={open} aria-label={t('details.howRolled')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      </div>
      {open && <RollProof row={row} payload={payload} />}
    </li>
  )
}

/**
 * Where this roll came from — recomputed here, now, from the published inputs.
 *
 * This is the panel that replaces the bot's "possible moves, ranked". It cannot tell a reader whether
 * a move was good. It can tell them the dice were not chosen, which is the question a stake makes
 * worth asking, and it answers it with arithmetic they can redo themselves rather than with a badge.
 */
function RollProof({ row, payload }: { row: Row; payload: VerifyPayload }) {
  const t = useTranslations('games')
  const [state, setState] = useState<{ dice: [number, number]; message: string } | null>(null)
  const [broke, setBroke] = useState(false)

  const f = payload.fairness
  const rollIndex = row.rollIndex
  /**
   * Whether a proof is possible at all is a fact about the payload, not a thing that happens — so it
   * is derived here rather than pushed into state by an effect. An effect that sets state in its own
   * body renders once with the wrong answer and again with the right one, and gives the value a
   * second place to live.
   */
  const impossible = !f.serverSeed || rollIndex === null

  useEffect(() => {
    let cancelled = false
    // Narrowed here rather than relying on `impossible`: TypeScript cannot see through a derived
    // boolean, and casting the nulls away would be lying to it about the one input that matters.
    if (!f.serverSeed || rollIndex === null) return
    const inputs = {
      matchId: payload.matchId,
      serverSeed: f.serverSeed,
      clientSeedA: f.clientSeedA ?? '',
      clientSeedB: f.clientSeedB ?? '',
      beaconBlockHash: f.beaconBlockHash,
    }
    deriveRoll(inputs, rollIndex)
      .then((dice) => {
        if (!cancelled) setState({ dice, message: rollMessage(inputs, rollIndex, 0) })
      })
      .catch(() => { if (!cancelled) setBroke(true) })
    return () => { cancelled = true }
  }, [f, payload.matchId, rollIndex, impossible])

  if (impossible || broke) return <p className="md-proof md-muted">{t('details.noProof')}</p>
  if (!state) return <p className="md-proof md-muted">{t('details.recomputing')}</p>

  const agrees = !!row.dice && state.dice[0] === row.dice[0] && state.dice[1] === row.dice[1]

  return (
    <div className="md-proof">
      <p className="md-proof-head">{t('details.howRolled')}</p>
      <code className="md-proof-msg">{state.message}</code>
      <p className={`md-proof-line ${agrees ? 'ok' : 'bad'}`}>
        <span className="md-proof-mark">{agrees ? '✓' : '✕'}</span>
        {t('details.recomputed', { dice: state.dice.join('–') })}
        {' · '}
        {agrees ? t('details.matchesRecord') : t('details.differsFromRecord')}
      </p>
    </div>
  )
}

function MiniDie({ value, light }: { value: number; light: boolean }) {
  const cells = PIPS[value] ?? []
  return (
    <span className={`md-die ${light ? 'light' : 'dark'}`} aria-label={String(value)}>
      {cells.map((cell) => (
        <i key={cell} style={{ gridRow: Math.floor(cell / 3) + 1, gridColumn: (cell % 3) + 1 }} />
      ))}
    </span>
  )
}

const PIPS: Record<number, number[]> = {
  1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8],
}

function Seatling({
  name, avatar, colour, winner, flip = false,
}: {
  name: string
  avatar?: string | null
  colour: 'light' | 'dark'
  winner: boolean
  flip?: boolean
}) {
  const t = useTranslations('games')
  return (
    <div className={`md-seatling ${flip ? 'flip' : ''}`}>
      <div className="md-seatling-face">
        <Avatar src={avatar} name={name} size={44} />
        {winner && <span className="md-crown">{t('result.winnerTag')}</span>}
      </div>
      <span className="md-seatling-who">
        <b>{name}</b>
        <span className={`md-swatch ${colour}`}>
          <i aria-hidden="true" />
          {colour === 'light' ? t('table.colourLight') : t('table.colourDark')}
        </span>
      </span>
    </div>
  )
}

function Stat({ label, a, b }: { label: string; a: React.ReactNode; b: React.ReactNode }) {
  return (
    <div className="md-stat">
      <dd className="a">{a}</dd>
      <dt>{label}</dt>
      <dd className="b">{b}</dd>
    </div>
  )
}

const Shell = ({ children }: { children: React.ReactNode }) => (
  <div className="md-app md-app-plain"><main className="md-plain">{children}</main></div>
)

/* ═══════════════════════ deriving the list and the tallies ═══════════════════════ */

/** A move's notation, parsed defensively — a transcript that will not parse must not blank the page. */
function safeParse(play: string): CheckerMove[] {
  try { return parsePlay(play) } catch { return [] }
}

/**
 * One row per ply that a reader would look for, with the facts that make a filter possible.
 *
 * `rollIndex` counts ROLL plies, which is what the fairness stream is indexed by — the transcript's
 * own ply numbers include moves and system entries and would be the wrong key entirely.
 */
function buildRows(steps: ReplayStep[]): Row[] {
  const out: Row[] = []
  let rollIndex = -1

  steps.forEach((s, index) => {
    if (s.side === 'system') return
    if (s.kind === 'roll') rollIndex += 1
    if (s.kind === 'roll') return // the roll is folded into the move row that follows it

    const moves = s.play ? safeParse(s.play) : []
    out.push({
      index,
      ply: s.ply,
      side: s.side,
      dice: s.dice,
      play: s.play,
      kind: s.kind,
      hit: moves.some((m) => m.hit),
      bearOff: moves.some((m) => m.to === OFF_POINT),
      double: !!s.dice && s.dice[0] === s.dice[1],
      rollIndex: rollIndex >= 0 ? rollIndex : null,
    })
  })

  return out
}

function matches(row: Row, filter: Filter): boolean {
  switch (filter) {
    case 'hits': return row.hit
    case 'doubles': return row.double
    case 'bearoff': return row.bearOff
    default: return true
  }
}

/** Everything the summary shows, counted from the transcript rather than asserted. */
function summarise(steps: ReplayStep[]) {
  const hits = { a: 0, b: 0 }
  const doubles = { a: 0, b: 0 }
  let plies = 0

  for (const s of steps) {
    if (s.side === 'system') continue
    if (s.kind === 'roll' && s.dice && s.dice[0] === s.dice[1]) doubles[s.side] += 1
    if (s.kind === 'move') {
      plies += 1
      if (s.play) for (const m of safeParse(s.play)) if (m.hit) hits[s.side] += 1
    }
  }

  const final = steps[steps.length - 1]?.board
  return {
    hits,
    doubles,
    plies,
    off: { a: final?.off.a ?? 0, b: final?.off.b ?? 0 },
    pips: { a: final ? pipCount(final, 'a') : 0, b: final ? pipCount(final, 'b') : 0 },
  }
}

function duration(startedAt: string | null, finishedAt: string | null): string | null {
  if (!startedAt || !finishedAt) return null
  const ms = Date.parse(finishedAt) - Date.parse(startedAt)
  if (!Number.isFinite(ms) || ms <= 0) return null
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? `${m}m ${s}s` : `${s}s`
}

function captionFor(
  step: ReplayStep | undefined,
  nameA: string,
  nameB: string,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (!step) return ''
  const who = step.side === 'a' ? nameA : step.side === 'b' ? nameB : ''
  switch (step.kind) {
    case 'system': return t('replay.opening')
    case 'roll': return t('replay.plyRoll', { ply: step.ply, who, dice: step.dice?.join('–') ?? '' })
    case 'move':
    case 'pass': return t('replay.plyMove', { ply: step.ply, who, play: step.play ?? '' })
    case 'resign':
    case 'timeout': return t(`replay.ply_${step.kind}`, { who })
    default: return ''
  }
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
