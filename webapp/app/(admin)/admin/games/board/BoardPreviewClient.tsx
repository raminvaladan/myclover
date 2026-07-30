'use client'

/**
 * MY CLOVER — backgammon table review harness (Games Phase 2).
 *
 * Drives the board from the ENGINE's own canonical fixtures rather than from hand-written mock data.
 * That choice is the whole value of this page: every position here was produced by
 * `Clover.Core.Games.Backgammon` and is covered by the C# suite, so anything that looks wrong on
 * screen is a rendering bug and never a made-up position the real game would never reach. Stepping
 * the recorded 70-ply game also re-applies each move through the TypeScript board model and checks
 * the 15-checker invariant, so a drift between the two languages surfaces here rather than in Phase 4
 * when a player is asking why their match will not verify.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { useTableSound } from '@/components/games/backgammon/useTableSound'
import fixtures from '@/lib/games/backgammon-fixtures.json'
import { makeFlight, type Flight } from '@/lib/games/backgammon-flight'
import {
  BAR_POINT,
  POINT_COUNT,
  applyMove,
  occupantAt,
  parseBoard,
  parsePlay,
  pipCount,
  toAbsolute,
  validateBoard,
  type Board,
  type CheckerMove,
  type Side,
} from '@/lib/games/backgammon-board'
import { DURATION } from '@/lib/games/backgammon-motion'

type Viewport = 'desktop' | 'tablet' | 'phone'

interface FixturePosition { name: string; playable: boolean; board: string; turn: string; ply: number; stateHash: string }
interface FixturePly { ply: number; side: string; dice: [number, number]; play: string; boardAfter: string; stateHashAfter: string }

const POSITIONS = fixtures.positions as FixturePosition[]
const PLIES = fixtures.game.plies as unknown as FixturePly[]

const VIEWPORT_WIDTH: Record<Viewport, number> = { desktop: 980, tablet: 720, phone: 380 }

export default function BoardPreviewClient() {
  const [mode, setMode] = useState<'position' | 'game'>('game')
  const [positionName, setPositionName] = useState(POSITIONS[0]?.name ?? '')
  const [viewer, setViewer] = useState<Side>('a')
  const [viewport, setViewport] = useState<Viewport>('desktop')
  const sound = useTableSound()

  /* ── stepping the recorded game ───────────────────────────────────────── */

  const [plyIndex, setPlyIndex] = useState(0)          // 0 = before any move
  const [board, setBoard] = useState<Board>(() => parseBoard(fixtures.game.start.split('|turn=')[0].replace(/^v\d+\|/, '')))
  const [queue, setQueue] = useState<CheckerMove[]>([])
  const [playing, setPlaying] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const currentPly: FixturePly | null = plyIndex > 0 ? PLIES[plyIndex - 1] ?? null : null
  const nextPly: FixturePly | null = PLIES[plyIndex] ?? null

  // What is in flight is not a separate fact — it is the head of the queue. Deriving it removes a
  // second copy of the same truth (and the effect that used to keep the two in step, which could
  // render one frame with an empty board mid-turn).
  const flights = useMemo<Flight[]>(
    // The seq only has to be unique per launch — within a ply the queue shrinks, and plyIndex moves
    // between them. A reused key would make the second identical move of a turn never animate.
    () => (queue.length > 0 && nextPly ? [makeFlight(nextPly.side as Side, queue[0], plyIndex * 8 + queue.length)] : []),
    [queue, nextPly, plyIndex],
  )

  // Likewise: "playing" only means anything while there is something left to play and nothing has
  // gone wrong. Deriving it means the auto-play loop never has to switch itself off from inside an
  // effect — it simply stops being true.
  const canAdvance = !!nextPly && !problem
  const isPlaying = playing && canAdvance

  /** Rewind to a ply by replaying from the start — cheap, and it exercises the model every time. */
  const gotoPly = useCallback((target: number) => {
    let b = parseBoard(fixtures.game.start.split('|turn=')[0].replace(/^v\d+\|/, ''))
    for (let i = 0; i < target; i++) {
      const p = PLIES[i]
      const moves = parsePlay(p.play)
      for (const m of moves) b = applyMove(b, m, p.side as Side)
    }
    setBoard(b)
    setPlyIndex(target)
    setQueue([])
    setProblem(validateBoard(b))
  }, [])

  /** Start the next recorded turn: queue its moves so they play in sequence, not all at once. */
  const stepForward = useCallback(() => {
    if (!nextPly || queue.length > 0) return
    const moves = parsePlay(nextPly.play)
    if (moves.length === 0) {
      // A pass is a real ply — advance without moving anything.
      setPlyIndex((i) => i + 1)
      return
    }
    setQueue(moves)
  }, [nextPly, queue.length])

  const onFlightEnd = useCallback(() => {
    if (queue.length === 0 || !nextPly) return
    const moved = applyMove(board, queue[0], nextPly.side as Side)
    setBoard(moved)
    const rest = queue.slice(1)
    setQueue(rest)

    if (rest.length === 0) {
      // The turn is complete: the model must now agree with what the engine recorded, byte for byte.
      const expected = nextPly.boardAfter
      const actual = boardCanonicalOf(moved)
      setProblem(actual === expected ? validateBoard(moved) : `model drift at ply ${nextPly.ply}: got ${actual}`)
      setPlyIndex((i) => i + 1)
    }
  }, [nextPly, board, queue])

  // Auto-play walks the whole game. It schedules the next turn only while there IS one and nothing
  // has disagreed; at the end or on a mismatch `isPlaying` is simply false and nothing is scheduled.
  useEffect(() => {
    if (!isPlaying || queue.length > 0) return
    const id = setTimeout(stepForward, DURATION.moveStagger + 220)
    return () => clearTimeout(id)
  }, [isPlaying, queue.length, stepForward])

  /* ── static fixture positions ─────────────────────────────────────────── */

  const positionBoard = useMemo(() => {
    const f = POSITIONS.find((p) => p.name === positionName)
    return f ? parseBoard(f.board) : null
  }, [positionName])

  const shown = mode === 'game' ? board : positionBoard
  const shownTurn: Side | null = mode === 'game' ? ((nextPly?.side ?? currentPly?.side ?? 'a') as Side) : 'a'
  const shownDice = mode === 'game' && nextPly ? { values: nextPly.dice } : null

  /* ── the landing preview ──────────────────────────────────────────────────
   *
   * Games mobile Phase 1 added a ghost checker showing where a held checker will come to rest, and
   * this harness could not show it: it never passed `legalTargets`, `selectedPoint` or
   * `bearOffTarget`, so the one instrument the plan names as the phase's verification had no way to
   * put a target on the board. Pick a point and it lights the six squares a die could reach from it.
   *
   * ⚠️ **This does NOT consult legality, and it does not need to.** `legalTargets` is documented as
   * purely presentational — the board never decides what is legal, the C# engine does, and the server
   * re-decides on arrival regardless. So the honest thing for a rendering harness is the set of
   * squares a die could reach, which is what a real target set is drawn from, on positions that still
   * come only from the engine's own fixtures. What is being tested here is whether the hint can be
   * SEEN, and that question is about occupancy, not about rules.
   *
   * The fixtures cover the whole acceptance list between them: `opening` has empty points and stacks
   * of 2, 3 and 5; `bar-and-blots` has two blots, checkers on the bar and a part-filled tray;
   * `bear-off-race` has ten already borne off; `backgammon-finish` has a fourteen-high stack.
   */
  const [pick, setPick] = useState<number | null>(null)

  const previewTargets = useMemo(() => {
    if (pick === null) return []
    const from = pick === BAR_POINT ? BAR_POINT : pick
    return [1, 2, 3, 4, 5, 6]
      .map((die) => from - die)
      .filter((to) => to >= 1 && to <= POINT_COUNT)
  }, [pick])

  // Bearing off is only ever a question inside the home board, so the tray lights for a pick there —
  // which is also the only way to see the tray ghost land on top of slabs that are already in it.
  const previewBearOff = pick !== null && pick !== BAR_POINT && pick <= 6

  const onPreviewPointClick = useCallback((p: number) => {
    setPlaying(false)
    setPick((current) => (current === p ? null : p))
  }, [])
  const onPreviewBarClick = useCallback(() => {
    setPlaying(false)
    setPick((current) => (current === BAR_POINT ? null : BAR_POINT))
  }, [])
  const onPreviewTrayClick = useCallback(() => setPick(null), [])

  return (
    <div style={{ padding: '24px 28px', maxWidth: 1500 }}>
      <header style={{ marginBottom: 18 }}>
        <h1 style={{ fontSize: 22, fontWeight: 800, margin: 0 }}>Backgammon — table preview</h1>
        <p style={{ margin: '6px 0 0', color: 'var(--text-secondary)', fontSize: 13, maxWidth: 760 }}>
          Games Phase 2. Every position below came out of the C# engine&rsquo;s canonical fixtures, so what
          you are looking at is only ever a real, reachable board. Stepping the recorded game re-applies each
          move through the TypeScript model and compares the result to what the engine wrote — a mismatch is
          reported rather than drawn.
        </p>
      </header>

      <div style={{ display: 'flex', gap: 22, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ width: VIEWPORT_WIDTH[viewport], maxWidth: '100%', transition: 'width 220ms ease' }}>
          {shown ? (
            <BackgammonBoard
              board={shown}
              viewer={viewer}
              turn={shownTurn}
              dice={shownDice}
              flights={flights}
              legalTargets={previewTargets}
              selectedPoint={pick}
              bearOffTarget={previewBearOff}
              onPointClick={onPreviewPointClick}
              onBarClick={onPreviewBarClick}
              onTrayClick={onPreviewTrayClick}
              onFlightEnd={onFlightEnd}
              // Handed straight over rather than wrapped in an arrow: `sound.play` is already stable,
              // and it now takes the cue's PLACE as a second argument — an arrow that forgets to
              // forward it would silently make this preview mono while the real table is not.
              onCue={sound.play}
              rotated={viewport === 'phone'}
            />
          ) : (
            <p>No position selected.</p>
          )}

          <div style={{ display: 'flex', gap: 14, marginTop: 10, fontSize: 12, color: 'var(--text-secondary)' }}>
            {shown && (
              <>
                <span>pip A <strong>{pipCount(shown, 'a')}</strong></span>
                <span>pip B <strong>{pipCount(shown, 'b')}</strong></span>
                <span>off A <strong>{shown.off.a}</strong></span>
                <span>off B <strong>{shown.off.b}</strong></span>
                <span>bar A <strong>{shown.bar.a}</strong></span>
                <span>bar B <strong>{shown.bar.b}</strong></span>
              </>
            )}
          </div>
        </div>

        <aside style={{ flex: '1 1 320px', minWidth: 300, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Panel title="Source">
            <Row>
              <Toggle active={mode === 'game'} onClick={() => setMode('game')}>Recorded game</Toggle>
              <Toggle active={mode === 'position'} onClick={() => setMode('position')}>Fixture position</Toggle>
            </Row>
            {mode === 'position' && (
              <select
                value={positionName}
                onChange={(e) => setPositionName(e.target.value)}
                style={selectStyle}
              >
                {POSITIONS.map((p) => (
                  <option key={p.name} value={p.name}>{p.name}{p.playable ? '' : ' (serialization edge)'}</option>
                ))}
              </select>
            )}
          </Panel>

          {mode === 'game' && (
            <Panel title={`Game — ply ${plyIndex} of ${PLIES.length}`}>
              <Row>
                <Button onClick={() => { setPlaying(false); gotoPly(Math.max(0, plyIndex - 1)) }} disabled={plyIndex === 0}>◀ Back</Button>
                <Button onClick={() => { setPlaying(false); stepForward() }} disabled={!canAdvance || queue.length > 0}>Step ▶</Button>
                <Button onClick={() => setPlaying((p) => !p)} disabled={!canAdvance}>{isPlaying ? '❚❚ Pause' : '▶ Play'}</Button>
                <Button onClick={() => { setPlaying(false); gotoPly(0) }}>⟲ Reset</Button>
              </Row>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 10, lineHeight: 1.7 }}>
                {nextPly ? (
                  <>
                    next: <strong>{nextPly.side}</strong> rolls <strong>{nextPly.dice.join('-')}</strong> and plays{' '}
                    <code style={codeStyle}>{nextPly.play}</code>
                  </>
                ) : (
                  <>
                    finished — <strong>{fixtures.game.winner}</strong> wins a <strong>{fixtures.game.result}</strong>
                  </>
                )}
              </div>
              {problem && (
                <p style={{ marginTop: 10, fontSize: 12, color: 'var(--error)', fontWeight: 700 }}>
                  ⚠ {problem}
                </p>
              )}
              {!problem && plyIndex > 0 && (
                <p style={{ marginTop: 10, fontSize: 12, color: 'var(--success)' }}>
                  ✓ model matches the engine through ply {plyIndex}
                </p>
              )}
            </Panel>
          )}

          <Panel title="Landing preview">
            <p style={{ fontSize: 11.5, color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.6 }}>
              Tap a point (or the bar) on the board to pick it up. The six squares a die could reach are
              lit, so the ghost checker can be checked against whatever happens to be sitting on them.
              Not a legality check — the board never decides that.
            </p>
            <Row>
              <Button onClick={() => setPick(null)} disabled={pick === null}>Clear pick</Button>
            </Row>
            {pick === null || !shown ? (
              <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 10 }}>Nothing picked up.</p>
            ) : (
              <div style={{ fontSize: 12, marginTop: 10, lineHeight: 1.8 }}>
                <div>
                  holding <strong>{pick === BAR_POINT ? 'the bar' : `point ${pick}`}</strong>
                  {previewBearOff && <> · tray lit</>}
                </div>
                {/* What is UNDER each ghost, which is the whole question this phase is about: the hint
                    used to disappear the moment this column was anything but zero. */}
                {previewTargets.map((to) => {
                  const occ = occupantAt(shown, toAbsolute(to, viewer))
                  const mine = occ.side === viewer ? occ.count : 0
                  const theirs = occ.side && occ.side !== viewer ? occ.count : 0
                  return (
                    <div key={to} style={{ color: 'var(--text-secondary)' }}>
                      → {to}: {theirs === 1
                        ? <strong style={{ color: 'var(--error)' }}>enemy blot — hit</strong>
                        : theirs > 0
                          ? `${theirs} theirs (blocked in a real game)`
                          : mine === 0
                            ? 'empty'
                            : `${mine} yours — ghost in slot ${Math.min(mine, 4) + 1}`}
                    </div>
                  )
                })}
              </div>
            )}
          </Panel>

          <Panel title="View">
            <Row>
              <Toggle active={viewer === 'a'} onClick={() => setViewer('a')}>Seat A</Toggle>
              <Toggle active={viewer === 'b'} onClick={() => setViewer('b')}>Seat B</Toggle>
            </Row>
            <Row>
              {(['desktop', 'tablet', 'phone'] as Viewport[]).map((v) => (
                <Toggle key={v} active={viewport === v} onClick={() => setViewport(v)}>{v}</Toggle>
              ))}
            </Row>
            <Row>
              <Toggle active={sound.enabled} onClick={() => sound.setEnabled(!sound.enabled)}>
                {sound.enabled ? '🔊 Sound on' : '🔇 Sound off'}
              </Toggle>
            </Row>
            <p style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 8, lineHeight: 1.6 }}>
              Switching seats re-renders from that player&rsquo;s side of the table — their home board is always
              bottom-right, so nobody reads the board upside-down. Motion follows the OS
              &ldquo;reduce motion&rdquo; setting; turn it on to check the still fallback.
            </p>
          </Panel>

          <Panel title="Canonical">
            <code style={{ ...codeStyle, display: 'block', wordBreak: 'break-all', lineHeight: 1.6 }}>
              {shown ? boardCanonicalOf(shown) : '—'}
            </code>
          </Panel>
        </aside>
      </div>
    </div>
  )
}

/** Local re-serializer, so the harness compares against the fixture without importing the writer twice. */
function boardCanonicalOf(board: Board): string {
  const pts: string[] = []
  for (let p = 1; p <= 24; p++) if (board.points[p]) pts.push(`${p}:${board.points[p]}`)
  return `pts=${pts.join(',')}|barA=${board.bar.a}|barB=${board.bar.b}|offA=${board.off.a}|offB=${board.off.b}`
}

/* ── small local chrome (the admin panel has no shared control kit for this) ── */

const codeStyle: React.CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 11,
  background: 'var(--bg-input)',
  padding: '2px 6px',
  borderRadius: 4,
}

const selectStyle: React.CSSProperties = {
  width: '100%',
  marginTop: 10,
  padding: '8px 10px',
  borderRadius: 8,
  border: '1px solid var(--border)',
  background: 'var(--bg-card)',
  fontSize: 13,
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
      <h2 style={{ fontSize: 12, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--text-secondary)', margin: '0 0 10px' }}>
        {title}
      </h2>
      {children}
    </section>
  )
}

const Row = ({ children }: { children: React.ReactNode }) => (
  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>{children}</div>
)

function Toggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '7px 12px',
        borderRadius: 8,
        fontSize: 12.5,
        fontWeight: 700,
        cursor: 'pointer',
        border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
        background: active ? 'var(--accent)' : 'var(--bg-card)',
        color: active ? '#fff' : 'var(--text-primary)',
      }}
    >
      {children}
    </button>
  )
}

function Button({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: '7px 12px',
        borderRadius: 8,
        fontSize: 12.5,
        fontWeight: 700,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        border: '1px solid var(--border)',
        background: 'var(--bg-card)',
        color: 'var(--text-primary)',
      }}
    >
      {children}
    </button>
  )
}
