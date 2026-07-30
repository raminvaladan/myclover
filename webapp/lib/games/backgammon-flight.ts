/**
 * MY CLOVER — which checker moved, derived from two positions (mobile-table Phase 3).
 *
 * ── Why this file exists, and it is not the reason the plan gave ─────────────────────────────────
 * The phone-table plan's Phase 3 was written to fix a jumpy animation. There was no animation. The live
 * table never passed `animating` to the board at all — only the admin preview did — so a checker on a
 * real match simply *teleported* from one point to the next, which is what "پرشی" was describing. All of
 * `AnimatedChecker`, `springTo`, `hitArcPoint` and `DURATION.checkerTravel` existed and ran nowhere a
 * player could see.
 *
 * So the job was to give the table a travel animation, and the first question is: **which move?**
 *
 * ── Why the moves are derived from the BOARD and not read off `played` ──────────────────────────
 * 🩸 `snapshot.played` looks like the answer and is a trap. It is the *uncommitted* part of a turn, and
 * `GameMatchService.MoveAsync` commits the turn in the same operation as its last move — so the
 * snapshot carrying the **final move of every turn** arrives with `played` already reset to `[]`. A diff
 * on `played` would animate the first move of a two-move turn and teleport the second, which is half of
 * all moves in a game.
 *
 * Two positions, on the other hand, always tell the truth. `singleMoveBetween` reads a before and an
 * after and says which single checker moved — and, crucially, says **null** the moment it is not exactly
 * one, which is what makes it safe: a reconnect, a new game, a two-move batch and a rolled die all
 * return null, and the caller's answer to null is to show the new position immediately. There is no
 * state to get out of step, because the *positions* are the state.
 *
 * ⚠️ It deliberately does not name the DIE. A move's die is not derivable from a position (bearing off
 * from the 3-point with a 5 gives a distance of 3), and nothing about drawing a travel needs it — the
 * same reason `parsePlay` in `backgammon-board.ts` returns `die: null` from the transcript's notation.
 *
 * Pure: no React, no DOM, no engine. It never decides what is legal — it reads what already happened.
 */

import {
  BAR_POINT,
  OFF_POINT,
  POINT_COUNT,
  applyMove,
  myCount,
  toAbsolute,
  toRelative,
  type Board,
  type CheckerMove,
  type Side,
} from './backgammon-board'

/** A checker crossing the board, in the MOVER's own numbering. Presentation only. */
export interface Flight {
  /**
   * 🩸 **Unique per LAUNCH, and a test over the recorded game is what proved it has to be.** The first
   * version built the id out of the move, so that an optimistic flight and the snapshot confirming it
   * would be recognised as one. But a turn can play the same move twice — `3/off 3/off` on a double —
   * and then flight two carried flight one's id. React keys the flight layer by this: same key in the
   * same slot means the component is REUSED, its effect does not re-run because the id did not change,
   * and so nothing ever fires `transitionend` or the backstop timer. The board would have sat one move
   * behind the server **forever**, which is the worst failure available to this phase. Four plies of the
   * fixture game hit it.
   *
   * Matching an optimistic flight to its confirmation is done on the MOVE instead — see `sameMove`.
   */
  id: string
  move: CheckerMove
  side: Side
  /** Started on the tap, before the server had answered. Dropped rather than landed if it is refused. */
  optimistic: boolean
}

/** Is this flight drawing that move? Identity for matching, as opposed to `id` for React. */
export const sameMove = (f: Flight, side: Side, move: CheckerMove): boolean =>
  f.side === side && f.move.from === move.from && f.move.to === move.to

export const makeFlight = (side: Side, move: CheckerMove, seq: number, optimistic = false): Flight => ({
  id: `${side}:${move.from}>${move.to}${move.hit ? '*' : ''}#${seq}`,
  move,
  side,
  optimistic,
})

/* ───────────────────────── positions ───────────────────────── */

export function boardsEqual(a: Board, b: Board): boolean {
  if (a.bar.a !== b.bar.a || a.bar.b !== b.bar.b || a.off.a !== b.off.a || a.off.b !== b.off.b) return false
  for (let p = 1; p <= POINT_COUNT; p++) if ((a.points[p] ?? 0) !== (b.points[p] ?? 0)) return false
  return true
}

/** What one side's holdings did between two positions, in that side's own numbering. */
interface SideDelta {
  lost: number[]
  gained: number[]
  bar: number
  off: number
  /** Any change bigger than one checker — a new game, a reconnect, more than one move. */
  bulk: boolean
}

function sideDelta(before: Board, after: Board, side: Side): SideDelta {
  const lost: number[] = []
  const gained: number[] = []
  let bulk = false
  for (let p = 1; p <= POINT_COUNT; p++) {
    const d = myCount(after, p, side) - myCount(before, p, side)
    if (d === 0) continue
    if (d === -1) lost.push(p)
    else if (d === 1) gained.push(p)
    else bulk = true
  }
  return { lost, gained, bar: after.bar[side] - before.bar[side], off: after.off[side] - before.off[side], bulk }
}

/**
 * The single checker that moved between two positions, or null when it was not exactly one.
 *
 * Null covers every case a travel must not be invented for: nothing changed (a roll, a clock tick), a
 * whole turn arrived at once, a new game was dealt, a reconnect resynced. The caller shows the new
 * position immediately in all of them, which is why this can afford to be strict.
 *
 * 🔑 **The mover is derived, not passed in.** `snapshot.turn` is the wrong answer for the last move of a
 * turn — the commit has already flipped it — and the position knows anyway: whoever lost a checker from
 * a point or from the bar moved. That also makes the hit case unambiguous, because the checker sent to
 * the bar "moves" to 25, and 25 is not a destination any move can name.
 */
export function singleMoveBetween(
  before: Board,
  after: Board,
): { move: CheckerMove; side: Side } | null {
  for (const side of ['a', 'b'] as const) {
    const mine = sideDelta(before, after, side)
    if (mine.bulk) continue

    // Where it left: one point, or the bar. Never both.
    let from: number | null = null
    if (mine.lost.length === 1 && mine.bar === 0) from = mine.lost[0]
    else if (mine.lost.length === 0 && mine.bar === -1) from = BAR_POINT
    if (from === null) continue

    // Where it landed: one point, or the tray. Never both.
    let to: number | null = null
    if (mine.gained.length === 1 && mine.off === 0) to = mine.gained[0]
    else if (mine.gained.length === 0 && mine.off === 1) to = OFF_POINT
    if (to === null) continue

    const other: Side = side === 'a' ? 'b' : 'a'
    const theirs = sideDelta(before, after, other)
    if (theirs.bulk || theirs.off !== 0 || theirs.gained.length !== 0) continue

    const untouched = theirs.lost.length === 0 && theirs.bar === 0
    // A hit is the one thing that may also have happened: exactly one of theirs left exactly the point
    // this move landed on, and exactly one of theirs appeared on the bar. Compared in ABSOLUTE points,
    // because the two sides number the same physical square differently — the mirror-image mistake this
    // codebase has already paid for once, in the engine's first draft.
    const hit =
      theirs.lost.length === 1 &&
      theirs.bar === 1 &&
      to !== OFF_POINT &&
      toAbsolute(theirs.lost[0], other) === toAbsolute(to, side)

    if (!untouched && !hit) continue

    return { move: { from, to, hit, die: null }, side }
  }
  return null
}

/* ───────────────────────── the stage ───────────────────────── */

/**
 * Everything about what the board is showing, in one value.
 *
 * 🩸 **One state, and a pure transition over it, because the first version was an effect and ESLint was
 * right to refuse it.** Advancing the drawn position from inside a `useEffect` is a cascading render by
 * construction — and this repo has already paid once for trusting `next build` over `eslint`, which does
 * not lint at all. Every path that can change what is on screen (a snapshot, a landing, a tap, a
 * refusal) is an *event*, so each one is a `setStage(advance(…))` in an event handler and the rule
 * disappears along with the effect.
 *
 * Being one value also makes the transitions atomic: there is no render in which the flight has been
 * removed but the position it was carrying has not arrived, which is the frame a flicker lives in.
 */
export interface Stage {
  /** The server's position — the authority. */
  target: Board
  /** The position on screen. Behind `target` by at most the moves currently in the air. */
  drawn: Board
  flights: readonly Flight[]
  /** Flights whose travel has finished. A landed flight still waits for the server to agree. */
  landed: readonly string[]
  /** Launch counter, so every flight gets a React key no earlier flight can have held. */
  seq: number
}

export const newStage = (board: Board): Stage =>
  ({ target: board, drawn: board, flights: [], landed: [], seq: 0 })

/**
 * Walk `drawn` toward `target`, one animated move at a time.
 *
 * The whole rule is: **if the gap is exactly one move, fly it; otherwise show the truth.** Everything
 * this has to survive falls out of that — a reconnect, a new game and a whole turn arriving at once are
 * all "not one move", so they are shown immediately; a bare roll and a clock tick change no position at
 * all, so they do nothing; and a lag can never accumulate, because it is never allowed to exceed the
 * one move being animated.
 *
 * It LOOPS rather than taking a single step, because a landing has to be able to uncover the next move
 * of the same turn — otherwise nothing would trigger the second flight and the board would sit one move
 * short until the next snapshot happened along.
 */
export function advance(stage: Stage): Stage {
  let cur = stage
  // Eight is a guard, not an expectation: a turn is at most four moves. If this ever failed to converge
  // the honest answer is the server's position, not a loop.
  for (let step = 0; step < 8; step++) {
    const head = cur.flights[0]

    if (head && cur.landed.includes(head.id)) {
      /**
       * 🔑 **A landed bet PARKS; a landed fact RETIRES.** An optimistic flight whose move the server has
       * not accounted for yet stays where it landed — writing it into `drawn` would put the board ahead
       * of the server, and the very next step would read the gap backwards and fly the checker home. The
       * test for "not accounted for" is simply that the server's position still matches what is on
       * screen. The moment it does not, the move has been confirmed (or something else happened, and the
       * steps below show the truth either way).
       */
      if (head.optimistic && boardsEqual(cur.drawn, cur.target)) return cur

      cur = {
        ...cur,
        drawn: applyMove(cur.drawn, head.move, head.side),
        flights: cur.flights.slice(1),
        landed: cur.landed.filter((x) => x !== head.id),
      }
      continue
    }

    /**
     * 🩸 **Something is still travelling, so nothing else may move — and this early return is what keeps
     * fast play animated.** A second move usually arrives while the first is still in the air (a round
     * trip is ~200ms, a travel is 260ms), which makes the gap two moves wide. Snapping on that would
     * mean the faster the game, the less of it you see. Waiting here instead lets the first flight land,
     * retire, and uncover the second — which is the stagger the plan asked to keep, produced by the
     * network rather than by a timer.
     */
    if (head) return cur

    // The air is clear: close the gap.
    if (boardsEqual(cur.drawn, cur.target)) return cur
    const single = singleMoveBetween(cur.drawn, cur.target)
    if (!single) return { ...cur, drawn: cur.target, flights: [], landed: [] }
    return { ...cur, flights: [makeFlight(single.side, single.move, cur.seq + 1)], seq: cur.seq + 1 }
  }
  return { ...cur, drawn: cur.target, flights: [], landed: [] }
}

/** A new position from the server. */
export const withTarget = (stage: Stage, target: Board): Stage => advance({ ...stage, target })

/** One flight's travel has finished. */
export const withLanded = (stage: Stage, id: string): Stage =>
  advance({ ...stage, landed: stage.landed.includes(id) ? stage.landed : [...stage.landed, id] })

/**
 * A flight started on the tap, before the server has answered — the optimistic half of Phase 3.
 *
 * Same id = same move, so the flight a tap starts and the flight its confirming snapshot would have
 * started are one flight. Without that they would be two, and the checker would travel twice.
 */
export const withOptimistic = (stage: Stage, side: Side, move: CheckerMove): Stage => {
  if (stage.flights.some((f) => sameMove(f, side, move))) return stage
  return {
    ...stage,
    flights: [...stage.flights, makeFlight(side, move, stage.seq + 1, true)],
    seq: stage.seq + 1,
  }
}

/**
 * The server refused something. Any bet that had not been confirmed loses.
 *
 * 🚨 **This is the entire rollback path, and there is no position in it.** An optimistic flight is drawn
 * over a board the server has not moved, so dropping it leaves the checker exactly where it always was.
 * The board never disagreed with the transcript for a frame — there is nothing to undo, only something
 * to stop drawing. Flights derived from a snapshot are kept: those describe moves that already happened,
 * and an unrelated error must not erase one.
 */
export const withRefusal = (stage: Stage): Stage => {
  const kept = stage.flights.filter((f) => !f.optimistic)
  if (kept.length === stage.flights.length) return stage
  const keptIds = new Set(kept.map((f) => f.id))
  return advance({ ...stage, flights: kept, landed: stage.landed.filter((id) => keptIds.has(id)) })
}

/** Re-exported so callers converting a derived move do not have to reach for two modules. */
export { toRelative }
