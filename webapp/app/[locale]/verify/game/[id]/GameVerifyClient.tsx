'use client'

/**
 * MY CLOVER — the public match verifier, as a page (Games Phase 4).
 *
 * Fetches the published record of a finished match and runs `lib/games/backgammon-verify.ts`
 * **entirely in this browser**. Nothing on this page asks our server whether the match was fair; it
 * is handed the inputs and recomputes the outputs, and it will say so loudly if they disagree.
 *
 * That is the difference between a verification page and a receipt. A receipt is the platform saying
 * "trust us, we checked". This recomputes every roll from the published seeds, replays every move
 * through a port of the same rules engine, and re-derives every position hash — and the reader can
 * read the code that did it.
 */

import { useEffect, useState } from 'react'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { parseBoard, type Side } from '@/lib/games/backgammon-board'
import { explorerBlockUrl, toNetworkCode } from '@/lib/network'
import { verifyMatch, type Check, type VerifyPayload, type VerifyReport } from '@/lib/games/backgammon-verify'
import './verify-game.css'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

type Phase = 'loading' | 'done' | 'notFound' | 'error'

interface Loaded { phase: Phase; payload: VerifyPayload | null; report: VerifyReport | null }

/**
 * Fetch the published record and re-check it. A module-level function, not a hook: the verification
 * is a pure input→output computation with no React in it, which is also what lets the same code path
 * be exercised by `npm run games:verify-check` outside a browser.
 */
async function load(id: string): Promise<Loaded> {
  try {
    const res = await fetch(`${API}/api/v1/games/matches/${id}/verify`, { cache: 'no-store' })
    // 404 covers both "no such match" and "still being played" — the server does not serve the seed of
    // a live game, which is the point rather than an omission.
    if (res.status === 404) return { phase: 'notFound', payload: null, report: null }
    if (!res.ok) return { phase: 'error', payload: null, report: null }

    const payload = (await res.json()) as VerifyPayload
    return { phase: 'done', payload, report: await verifyMatch(payload) }
  } catch {
    return { phase: 'error', payload: null, report: null }
  }
}

export default function GameVerifyClient({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading', payload: null, report: null })
  const [attempt, setAttempt] = useState(0)
  const [step, setStep] = useState(0)
  const [seat, setSeat] = useState<Side>('a')

  // Retry is a bump of `attempt`, which re-runs this effect — rather than an imperative re-fetch that
  // would need its own in-flight handling. `cancelled` keeps a slow first attempt from overwriting a
  // faster second one.
  useEffect(() => {
    let cancelled = false
    load(id).then((next) => {
      if (cancelled) return
      setLoaded(next)
      setStep(0)
    })
    return () => { cancelled = true }
  }, [id, attempt])

  const { phase, payload, report } = loaded

  if (phase === 'loading') return <Shell><p className="vg-muted">Recomputing this match in your browser…</p></Shell>
  if (phase === 'notFound') {
    return (
      <Shell>
        <h1 className="vg-title">Nothing to verify</h1>
        <p className="vg-muted">
          No finished match has this id. A match that is still being played is deliberately not
          published — its dice seed would let either player compute every roll still to come.
        </p>
      </Shell>
    )
  }
  if (phase === 'error' || !payload || !report) {
    return (
      <Shell>
        <h1 className="vg-title">Could not load the record</h1>
        <button
          className="vg-btn"
          onClick={() => { setLoaded({ phase: 'loading', payload: null, report: null }); setAttempt((n) => n + 1) }}
        >
          Try again
        </button>
      </Shell>
    )
  }

  const f = payload.fairness
  const steps = report.replay
  const current = steps[Math.min(step, steps.length - 1)]
  const nameA = payload.players.a?.displayName || payload.players.a?.username || 'Player A'
  const nameB = payload.players.b?.displayName || payload.players.b?.username || 'Player B'
  const winnerName = payload.winner === 'a' ? nameA : payload.winner === 'b' ? nameB : null

  return (
    <Shell>
      <div className={`vg-verdict ${report.ok ? 'ok' : 'bad'}`}>
        <div className="vg-verdict-mark" aria-hidden="true">{report.ok ? '✓' : '✕'}</div>
        <div>
          <h1 className="vg-title">{report.ok ? 'This match checks out' : 'This match does NOT check out'}</h1>
          <p className="vg-muted">
            {report.ok
              ? <>Recomputed here, in your browser, from the published record — {report.rollsChecked} rolls re-derived and {report.movesChecked} turns replayed against the rules of backgammon.</>
              : <>Something in the published record does not reconcile. The failing check is listed below.</>}
          </p>
        </div>
      </div>

      <section className="vg-players">
        <span><strong>{nameA}</strong> vs <strong>{nameB}</strong></span>
        {winnerName && <span className="vg-won">{winnerName} won{payload.resultKind ? ` · ${payload.resultKind}` : ''}</span>}
        {payload.stakeSun === 0 && <span className="vg-chip">free play</span>}
      </section>

      {/* Match play: the games this match was made of, recomputed here rather than read off the
          record. Absent on a single-game match, which is what every match played before match play
          existed is — so nothing new appears on any of those pages. */}
      {report.games.length > 0 && (
        <section className="vg-panel">
          <h2 className="vg-h2">
            The match, game by game — {report.scoreA}–{report.scoreB} of {report.matchTo}
          </h2>
          <p className="vg-muted vg-tight">
            Each line below was scored from the final position of that game, not from what the record
            claims it was worth. A gammon is 2 points and a backgammon 3; the running total is what
            decided the match.
          </p>
          <ol className="vg-games">
            {report.games.map((g) => (
              <li key={g.index} className="vg-game">
                <span className="vg-game-n">Game {g.index + 1}</span>
                <span className="vg-game-w">
                  {(g.winner === 'a' ? nameA : nameB)} · {g.result}
                  {g.cube > 1 && <> · cube {g.cube}</>}
                </span>
                <span className="vg-game-p">
                  +{g.points}
                  {!g.fromBoard && (
                    <em title="Conceded — the position was still playable, so the transcript's word is taken">
                      {' '}conceded
                    </em>
                  )}
                </span>
                <span className="vg-game-s">{g.scoreA}–{g.scoreB}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="vg-checks">
        {report.checks.map((c) => <CheckRow key={c.key} check={c} />)}
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">The published inputs</h2>
        <p className="vg-muted vg-tight">
          Every value below was fixed before the dice it produced. Copy them into any HMAC-SHA-256
          implementation and you will get the same numbers this page did.
        </p>
        <Field label="Commitment — published before the first roll" value={f.commit} />
        <Field label="Server seed — revealed only now the match is over" value={f.serverSeed} />
        <Field label={`${nameA}'s seed`} value={f.clientSeedA} />
        <Field label={`${nameB}'s seed`} value={f.clientSeedB} />
        <Field
          label={f.beaconBlockHash ? `TRON block ${f.beaconBlockNumber} (${f.beaconNetwork ?? 'tron'})` : 'Chain anchor'}
          value={f.beaconBlockHash ?? 'none — this match ran unanchored'}
          // The one field on this page whose value lives somewhere else. Everything above is arithmetic
          // the reader can redo right here; the block hash is a claim about the WORLD, and the only way
          // to check a claim about the world is to go and look at it. Printing it as text and leaving
          // the reader to paste it into a search box is the difference between a proof and an assertion,
          // because nobody does that. Same helper the lottery's beacon link already uses.
          href={f.beaconBlockHash && f.beaconBlockNumber
            ? explorerBlockUrl(f.beaconBlockNumber, toNetworkCode(f.beaconNetwork))
            : null}
          hrefLabel="view on TronScan"
        />
        <p className="vg-muted vg-tight">
          Roll <em>i</em> is <code>HMAC-SHA256(serverSeed, &quot;bgm-roll|v{f.version}|matchId|blockHash|seedA|seedB|i|counter&quot;)</code>,
          taking the first bytes below 252 and reducing them mod 6. Bytes at or above 252 are
          discarded, not reduced — 256 is not a multiple of 6, and a die that is only <em>nearly</em>
          uniform is not what &ldquo;provably fair&rdquo; should mean.
        </p>
      </section>

      <section className="vg-panel">
        <div className="vg-replay-head">
          <h2 className="vg-h2">Replay</h2>
          <div className="vg-replay-controls">
            <button className="vg-btn" onClick={() => setSeat(seat === 'a' ? 'b' : 'a')}>Seat {seat.toUpperCase()}</button>
            <button className="vg-btn" onClick={() => setStep(0)} disabled={step === 0}>⟲</button>
            <button className="vg-btn" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}>◀</button>
            <span className="vg-step">{Math.min(step, steps.length - 1)} / {steps.length - 1}</span>
            <button className="vg-btn" onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))} disabled={step >= steps.length - 1}>▶</button>
          </div>
        </div>

        <BackgammonBoard
          board={current?.board ?? parseBoard('pts=|barA=0|barB=0|offA=0|offB=0')}
          viewer={seat}
          turn={current?.turn ?? null}
          dice={current?.dice ? { values: current.dice } : null}
        />

        <p className="vg-muted vg-tight">
          {current?.kind === 'roll' && <>Ply {current.ply}: <strong>{current.side}</strong> rolled <strong>{current.dice?.join('-')}</strong> — re-derived here, not read from the record.</>}
          {(current?.kind === 'move' || current?.kind === 'pass') && <>Ply {current.ply}: <strong>{current.side}</strong> played <code>{current.play}</code>, checked as legal for {current.dice?.join('-')}.</>}
          {current?.kind === 'system' && <>The opening position. {payload.transcript[0]?.move?.first === 'b' ? 'B' : 'A'} was drawn to start.</>}
          {(current?.kind === 'resign' || current?.kind === 'timeout') && <>Ply {current.ply}: the match ended by <strong>{current.kind}</strong> — a match fact, not a board one.</>}
          {/* The cube (Phase 8). It moves no checkers, so the board below is unchanged — what changes
              is what this game is WORTH. Points, never money: the pot is flat and settles once. */}
          {current?.kind === 'double' && <>Ply {current.ply}: <strong>{current.side}</strong> offered a double — the game is worth twice as much if it is taken.</>}
          {current?.kind === 'take' && <>Ply {current.ply}: <strong>{current.side}</strong> took the double, and the cube became theirs to turn next.</>}
          {current?.kind === 'drop' && <>Ply {current.ply}: <strong>{current.side}</strong> declined, so the game ended at the value it had <em>before</em> the double.</>}
          {current?.problem && <span className="vg-problem"> ⚠ {current.problem}</span>}
        </p>
      </section>

      <p className="vg-foot">
        The checker that produced this page is <code>lib/games/backgammon-verify.ts</code>, and the
        rules it replays with are a port of the same engine the server used — both held to one shared
        fixture file so they cannot drift apart. Nothing here was taken on our word.
      </p>
    </Shell>
  )
}

/* ═══════════════════════ pieces ═══════════════════════ */

const Shell = ({ children }: { children: React.ReactNode }) => (
  <main className="vg-shell">{children}</main>
)

function CheckRow({ check }: { check: Check }) {
  return (
    <div className={`vg-check ${check.status}`}>
      <span className="vg-check-mark" aria-hidden="true">
        {check.status === 'pass' ? '✓' : check.status === 'fail' ? '✕' : 'i'}
      </span>
      <div>
        <p className="vg-check-label">{check.label}</p>
        <p className="vg-muted vg-tight">{check.detail}</p>
      </div>
    </div>
  )
}

function Field({
  label, value, href = null, hrefLabel = '',
}: {
  label: string
  value: string | null
  /** An external page where this value can be checked against the world. */
  href?: string | null
  hrefLabel?: string
}) {
  const [copied, setCopied] = useState(false)
  if (!value) return null
  return (
    <div className="vg-field">
      <div className="vg-field-head">
        <span className="vg-field-label">{label}</span>
        {href && (
          <a className="vg-field-link" href={href} target="_blank" rel="noopener noreferrer">
            {hrefLabel} ↗
          </a>
        )}
        <button
          className="vg-copy"
          onClick={() => navigator.clipboard?.writeText(value).then(
            () => { setCopied(true); setTimeout(() => setCopied(false), 1400) },
            () => {},
          )}
        >
          {copied ? 'copied' : 'copy'}
        </button>
      </div>
      <p className="vg-field-value">{value}</p>
    </div>
  )
}
