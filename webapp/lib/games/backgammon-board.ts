/**
 * MY CLOVER — backgammon position model + board geometry (Games Phase 2).
 *
 * Pure TypeScript, no React, no DOM: parsing the engine's canonical strings and turning a position
 * into coordinates. Importable from server and client alike.
 *
 * ── Relationship to the C# engine ────────────────────────────────────────────────────────────────
 * `Clover.Core.Games.Backgammon` is the ONLY authority on what a player may do. Nothing here decides
 * legality, generates moves or judges a result — it reads what the engine produced and works out
 * where to draw it. Keeping that line sharp is what lets the board be rewritten without anyone
 * wondering whether the rules moved with it.
 *
 * The one thing this file DOES share with the engine is the canonical format, and it must match byte
 * for byte, because the same strings are hashed into the transcript. `parseBoard` is therefore the
 * first piece of the Phase 4 public verifier; that phase adds the hashing, the roll derivation and
 * the legality replay on top of it. The fixtures at `backgammon-fixtures.json` are the contract both
 * languages are held to.
 */

/** Seats, matching `game_moves.side` and the engine's `Side`. */
export type Side = 'a' | 'b'

export const opponentOf = (side: Side): Side => (side === 'a' ? 'b' : 'a')

/** How a game ended, as the ENGINE decides it (the match may end other ways — timeout, resign, …). */
export type BackgammonResult = 'normal' | 'gammon' | 'backgammon'

export const POINT_COUNT = 24
export const CHECKERS_PER_SIDE = 15
/** A checker on the bar is "on point 25" — entering with die d lands on 25 - d, like any other move. */
export const BAR_POINT = 25
/** A borne-off checker has reached "point 0". */
export const OFF_POINT = 0
/** Home board is relative points 1–6, for both sides. */
export const HOME_HIGH = 6

/**
 * A position. `points` is indexed 1–24 by ABSOLUTE point and holds a signed count: positive is side
 * A's checkers, negative is side B's. Index 0 is unused so the array indexes the way the format
 * reads.
 */
export interface Board {
  points: number[]
  bar: Record<Side, number>
  off: Record<Side, number>
}

export interface GameState {
  version: number
  board: Board
  turn: Side
  ply: number
  over: boolean
  winner: Side | null
  result: BackgammonResult | null
}

/* ───────────────────────── coordinates ───────────────────────── */

/**
 * A side's own point numbering → the absolute numbering the board array uses. Side A's relative `p`
 * IS absolute `p`; side B's is `25 - p`. This one line is the entire relationship between the two
 * coordinate systems, mirroring `BoardState.ToAbsolute` in the engine — and it is its own inverse.
 */
export const toAbsolute = (relativePoint: number, side: Side): number =>
  side === 'a' ? relativePoint : POINT_COUNT + 1 - relativePoint

export const toRelative = toAbsolute

/** How many of `side`'s checkers are on their own point `relativePoint`. */
export function myCount(board: Board, relativePoint: number, side: Side): number {
  const v = board.points[toAbsolute(relativePoint, side)] ?? 0
  return side === 'a' ? Math.max(v, 0) : Math.max(-v, 0)
}

/** How many of the opponent's checkers are on `side`'s point `relativePoint`. */
export function theirCount(board: Board, relativePoint: number, side: Side): number {
  const v = board.points[toAbsolute(relativePoint, side)] ?? 0
  return side === 'a' ? Math.max(-v, 0) : Math.max(v, 0)
}

/** Who owns an absolute point, and how many checkers sit on it. */
export function occupantAt(board: Board, absolutePoint: number): { side: Side | null; count: number } {
  const v = board.points[absolutePoint] ?? 0
  if (v === 0) return { side: null, count: 0 }
  return v > 0 ? { side: 'a', count: v } : { side: 'b', count: -v }
}

/** Total pips a side must still travel. Display only — the engine owns the authoritative one. */
export function pipCount(board: Board, side: Side): number {
  let pips = board.bar[side] * BAR_POINT
  for (let p = 1; p <= POINT_COUNT; p++) pips += myCount(board, p, side) * p
  return pips
}

export function emptyBoard(): Board {
  return { points: new Array(POINT_COUNT + 1).fill(0), bar: { a: 0, b: 0 }, off: { a: 0, b: 0 } }
}

export function cloneBoard(board: Board): Board {
  return { points: [...board.points], bar: { ...board.bar }, off: { ...board.off } }
}

/* ───────────────────────── canonical parsing ───────────────────────── */

/**
 * Parse the engine's board canonical:
 *   `pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0`
 *
 * Throws on anything it does not fully understand. A verifier that guesses at a malformed transcript
 * is worse than one that refuses it: silently repairing the input is how you end up reporting a
 * corrupted game as verified.
 */
export function parseBoard(canonical: string): Board {
  if (!canonical?.trim()) throw new Error('Empty board canonical.')
  const board = emptyBoard()

  for (const field of canonical.split('|')) {
    const eq = field.indexOf('=')
    if (eq < 0) throw new Error(`Malformed field '${field}'.`)
    const key = field.slice(0, eq)
    const value = field.slice(eq + 1)

    switch (key) {
      case 'pts': {
        if (value.length === 0) break
        for (const entry of value.split(',')) {
          const colon = entry.indexOf(':')
          if (colon < 0) throw new Error(`Malformed point '${entry}'.`)
          const abs = Number(entry.slice(0, colon))
          const count = Number(entry.slice(colon + 1))
          if (!Number.isInteger(abs) || abs < 1 || abs > POINT_COUNT) throw new Error(`Point ${abs} out of range.`)
          if (!Number.isInteger(count)) throw new Error(`Non-integer count in '${entry}'.`)
          board.points[abs] = count
        }
        break
      }
      case 'barA': board.bar.a = intField(value, key); break
      case 'barB': board.bar.b = intField(value, key); break
      case 'offA': board.off.a = intField(value, key); break
      case 'offB': board.off.b = intField(value, key); break
      default: throw new Error(`Unknown field '${key}'.`)
    }
  }
  return board
}

function intField(value: string, key: string): number {
  const n = Number(value)
  if (!Number.isInteger(n)) throw new Error(`Field '${key}' is not an integer: '${value}'.`)
  return n
}

/** Serialize back to the canonical form. Round-tripping is asserted by the fixture tests. */
export function boardCanonical(board: Board): string {
  const pts: string[] = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const v = board.points[p]
    if (v) pts.push(`${p}:${v}`)
  }
  return `pts=${pts.join(',')}|barA=${board.bar.a}|barB=${board.bar.b}|offA=${board.off.a}|offB=${board.off.b}`
}

/**
 * Parse the full game canonical:
 *   `v1|<board>|turn=a|ply=0|over=0` — plus `|winner=a|result=gammon` once it is finished.
 */
export function parseGame(canonical: string): GameState {
  const parts = canonical.split('|')
  if (parts.length < 2 || !/^v\d+$/.test(parts[0])) throw new Error('Missing canonical version prefix.')
  const version = Number(parts[0].slice(1))

  // The board occupies the fields up to `turn=`; everything after is game state. Splitting on the
  // first `turn=` rather than a fixed index keeps this working if the board ever grows a field.
  const turnIndex = parts.findIndex((p) => p.startsWith('turn='))
  if (turnIndex < 0) throw new Error('Missing turn field.')

  const board = parseBoard(parts.slice(1, turnIndex).join('|'))
  const tail = new Map<string, string>()
  for (const field of parts.slice(turnIndex)) {
    const eq = field.indexOf('=')
    if (eq < 0) throw new Error(`Malformed field '${field}'.`)
    tail.set(field.slice(0, eq), field.slice(eq + 1))
  }

  const turn = asSide(tail.get('turn'))
  const over = tail.get('over') === '1'
  const winnerRaw = tail.get('winner')
  const resultRaw = tail.get('result')

  return {
    version,
    board,
    turn,
    ply: Number(tail.get('ply') ?? 0),
    over,
    winner: winnerRaw ? asSide(winnerRaw) : null,
    result: resultRaw ? asResult(resultRaw) : null,
  }
}

function asSide(token: string | undefined): Side {
  if (token === 'a' || token === 'b') return token
  throw new Error(`Unknown side token '${token}'.`)
}

function asResult(token: string): BackgammonResult {
  if (token === 'normal' || token === 'gammon' || token === 'backgammon') return token
  throw new Error(`Unknown result token '${token}'.`)
}

/* ───────────────────────── moves ───────────────────────── */

/**
 * One checker move, in the MOVER's coordinates. `from` is 1–24 or {@link BAR_POINT}; `to` is 1–24 or
 * {@link OFF_POINT}.
 *
 * The die is NOT derivable from `from - to`: bearing off from the 3-point with a 5 gives a distance
 * of 3 and a die of 5. The canonical notation does not record it either, so a move parsed from a
 * transcript carries `die: null` and the animation uses the distance — which is all it needs. Code
 * that needs the real die reads the `game_moves` row, where the engine wrote it.
 */
export interface CheckerMove {
  from: number
  to: number
  hit: boolean
  die: number | null
}

/**
 * Parse a turn's notation: `13/7`, `bar/22*`, `6/off`, or several separated by spaces. `pass` — a
 * roll with no legal move — parses to an empty list, which is a real outcome and not an error.
 */
export function parsePlay(notation: string): CheckerMove[] {
  const trimmed = notation.trim()
  if (trimmed === '' || trimmed === 'pass') return []

  return trimmed.split(/\s+/).map((token) => {
    const hit = token.endsWith('*')
    const body = hit ? token.slice(0, -1) : token
    const slash = body.indexOf('/')
    if (slash < 0) throw new Error(`Malformed move '${token}'.`)

    const fromRaw = body.slice(0, slash)
    const toRaw = body.slice(slash + 1)
    const from = fromRaw === 'bar' ? BAR_POINT : Number(fromRaw)
    const to = toRaw === 'off' ? OFF_POINT : Number(toRaw)

    if (!Number.isInteger(from) || from < 1 || from > BAR_POINT) throw new Error(`Bad origin in '${token}'.`)
    if (!Number.isInteger(to) || to < 0 || to > POINT_COUNT) throw new Error(`Bad destination in '${token}'.`)

    return { from, to, hit, die: null }
  })
}

/**
 * Apply one move to a board, returning a new board. This mirrors the engine's `ApplyInPlace` and
 * exists so the UI can animate a turn move-by-move; it assumes the move is legal, because it only
 * ever replays moves the engine already accepted.
 *
 * ⚠️ The destination is resolved to an ABSOLUTE point ONCE and used for both checkers. This is the
 * one operation where both sides' coordinate frames name the same physical point, and using the
 * mover's number to remove the opponent's blot clears the mirror-image point instead — deleting a
 * checker and growing a phantom elsewhere. That exact bug shipped in the C# engine's first draft and
 * was caught by its fuzz harness; the same shape is available here, so it is spelled out.
 */
export function applyMove(board: Board, move: CheckerMove, side: Side): Board {
  const next = cloneBoard(board)

  if (move.from === BAR_POINT) next.bar[side] = Math.max(0, next.bar[side] - 1)
  else addAt(next, toAbsolute(move.from, side), -1, side)

  if (move.to === OFF_POINT) {
    next.off[side] += 1
    return next
  }

  const abs = toAbsolute(move.to, side)
  const opponent = opponentOf(side)
  const blots = side === 'a' ? Math.max(-next.points[abs], 0) : Math.max(next.points[abs], 0)
  if (blots === 1) {
    addAt(next, abs, -1, opponent)
    next.bar[opponent] += 1
  }
  addAt(next, abs, 1, side)
  return next
}

function addAt(board: Board, absolutePoint: number, delta: number, side: Side): void {
  board.points[absolutePoint] += side === 'a' ? delta : -delta
}

/** Apply a whole turn in order. */
export function applyPlay(board: Board, moves: CheckerMove[], side: Side): Board {
  return moves.reduce((b, m) => applyMove(b, m, side), board)
}

/**
 * The invariant the engine's fuzz harness checks every ply, available here so the preview harness can
 * assert the TypeScript model stayed in step with the C# one while stepping a game. Returns null when
 * the position is sound, or the reason it is not.
 */
export function validateBoard(board: Board): string | null {
  for (const side of ['a', 'b'] as const) {
    let inPlay = board.bar[side]
    for (let p = 1; p <= POINT_COUNT; p++) inPlay += myCount(board, p, side)
    const total = inPlay + board.off[side]
    if (total !== CHECKERS_PER_SIDE) return `side ${side} has ${total} checkers, expected ${CHECKERS_PER_SIDE}`
    if (board.bar[side] < 0 || board.off[side] < 0) return `side ${side} has a negative bar/off count`
  }
  return null
}

/* ───────────────────────── board geometry ───────────────────────── */

/**
 * The SVG canvas. Authored once and scaled — there is no separate mobile board, because two boards
 * means two boards to keep beautiful.
 */
export const BOARD = {
  width: 1120,
  height: 800,
  frame: 24,
  /**
   * The strip inside the frame, above the top points and below the bottom ones, that carries the point
   * numbers. Numbers cannot sit at the triangle's base — the first checker is drawn there — so the
   * board reserves room for them instead of overlapping them.
   */
  labelBand: 22,
  /** Half-width of the centre bar. */
  barWidth: 56,
  trayWidth: 72,
  pointWidth: 78,
  pointHeight: 306,
  /**
   * 29, and it is derived rather than chosen: a full stack of five must FIT the point without any two
   * checkers touching, which is `5·step ≤ pointHeight` with a real gap in `step`. At radius 32 five
   * checkers needed 320px of a 300px point, so the old geometry compressed the spacing to cope — and
   * compressed spacing IS overlapping checkers. Sizing the checker to the point instead of patching
   * the spacing is what removes the overlap at the source.
   */
  checkerRadius: 29,
  /** Centre-to-centre spacing in a stack: a diameter plus a visible 3px of felt. */
  checkerStep: 61,
  /**
   * How many checkers of a stack are DRAWN. Beyond this the top one carries a count badge instead of
   * the column growing — which is how a physical board is read too: you count the column, and a
   * fifteen-high tower is a number, not a picture.
   */
  stackAtFullSize: 5,
} as const

/** Playfield bounds, i.e. inside the frame, below the label band and left of the trays. */
export const PLAYFIELD = {
  left: BOARD.frame,
  right: BOARD.width - BOARD.frame - BOARD.trayWidth - 8,
  top: BOARD.frame + BOARD.labelBand,
  bottom: BOARD.height - BOARD.frame - BOARD.labelBand,
} as const

export const BAR_CENTRE = (PLAYFIELD.left + PLAYFIELD.right) / 2
export const BAR_LEFT = BAR_CENTRE - BOARD.barWidth / 2
export const BAR_RIGHT = BAR_CENTRE + BOARD.barWidth / 2

export interface PointGeometry {
  /** The viewer-relative point number this geometry belongs to. */
  point: number
  /** Left edge of the point's column. */
  x: number
  /** Centre-x of the column — where checkers stack. */
  cx: number
  /** y of the triangle's BASE (the frame edge it grows from). */
  baseY: number
  /** y of the triangle's tip. */
  tipY: number
  /** Top half of the board? Checkers stack downward from the base when true. */
  isTop: boolean
}

/**
 * Where a point sits, from the VIEWER's seat.
 *
 * The standard arrangement, and the reason both seats get their own render: the viewer's home board
 * is bottom-right (their points 1–6, with 1 at the far right), 7–12 run leftward along the bottom,
 * 13–18 left-to-right along the top, and 19–24 finish top-right. A player is never asked to read the
 * board upside-down, which is what happens if you render one absolute layout and let the second
 * player cope.
 */
export function pointGeometry(relativePoint: number): PointGeometry {
  if (relativePoint < 1 || relativePoint > POINT_COUNT) throw new Error(`Point ${relativePoint} out of range.`)

  const isTop = relativePoint >= 13
  let x: number

  if (relativePoint <= 6) {
    // bottom-right quadrant — point 1 is the rightmost column
    x = BAR_RIGHT + (6 - relativePoint) * BOARD.pointWidth
  } else if (relativePoint <= 12) {
    // bottom-left quadrant — point 7 sits against the bar, 12 at the far left
    x = PLAYFIELD.left + (12 - relativePoint) * BOARD.pointWidth
  } else if (relativePoint <= 18) {
    // top-left quadrant — point 13 at the far left, 18 against the bar
    x = PLAYFIELD.left + (relativePoint - 13) * BOARD.pointWidth
  } else {
    // top-right quadrant — point 19 against the bar, 24 at the far right
    x = BAR_RIGHT + (relativePoint - 19) * BOARD.pointWidth
  }

  const baseY = isTop ? PLAYFIELD.top : PLAYFIELD.bottom
  const tipY = isTop ? PLAYFIELD.top + BOARD.pointHeight : PLAYFIELD.bottom - BOARD.pointHeight

  return { point: relativePoint, x, cx: x + BOARD.pointWidth / 2, baseY, tipY, isTop }
}

/** How many of a stack of `count` are actually drawn. The rest are reported by the badge. */
export const visibleInStack = (count: number): number => Math.min(count, BOARD.stackAtFullSize)

/**
 * Centre of the nth checker (0-based, from the base outward) on a point.
 *
 * The spacing is CONSTANT — it does not depend on how many checkers are on the point. That is the
 * whole fix for stacks that used to read as a smear: the previous version derived the spacing from
 * the count so that any number would fit inside the triangle, which meant a six-high point drew its
 * checkers overlapping and a fifteen-high one drew them nearly on top of each other. A board where
 * the gap between two checkers means "how full is this point" is a board you have to decode.
 *
 * Instead the column stops at {@link BOARD.stackAtFullSize} and the top checker states the count.
 * `index` is clamped so a caller asking for the 9th checker of a 9-stack gets the position of the
 * top VISIBLE one — which is what an animation leaving that point should fly from.
 */
export function checkerCentre(geometry: PointGeometry, index: number, count: number): { cx: number; cy: number } {
  const capped = Math.min(index, BOARD.stackAtFullSize - 1, Math.max(0, count - 1))
  const offset = BOARD.checkerRadius + Math.max(0, capped) * BOARD.checkerStep
  return { cx: geometry.cx, cy: geometry.isTop ? geometry.baseY + offset : geometry.baseY - offset }
}

/**
 * Where a checker sits while on the bar. The viewer's own bar checkers stack toward their side.
 *
 * Tighter than a point (the bar is a channel, not a column) and capped at three, for the same reason:
 * a legible three-and-a-badge beats an illegible fifteen.
 */
export const BAR_STACK_VISIBLE = 3

export function barCheckerCentre(index: number, count: number, isViewer: boolean): { cx: number; cy: number } {
  const capped = Math.min(index, BAR_STACK_VISIBLE - 1, Math.max(0, count - 1))
  const step = BOARD.checkerRadius * 1.7
  const start = BOARD.height / 2 + (isViewer ? 1 : -1) * (BOARD.checkerRadius + 16)
  return { cx: BAR_CENTRE, cy: start + (isViewer ? 1 : -1) * Math.max(0, capped) * step }
}

/**
 * The tray well for a seat: the viewer's is the lower one.
 *
 * The two wells sit between the same bounds as the points and leave the same clear band between them,
 * so the rail beside the board reads as one column with the playfield rather than as a strip that
 * happens to be next to it. That band is where the pip counts go.
 */
export const TRAY_GAP = 96

export function trayRect(isViewer: boolean): { x: number; y: number; width: number; height: number } {
  const x = BOARD.width - BOARD.frame - BOARD.trayWidth
  const height = (PLAYFIELD.bottom - PLAYFIELD.top - TRAY_GAP) / 2
  return { x, y: isViewer ? PLAYFIELD.bottom - height : PLAYFIELD.top, width: BOARD.trayWidth, height }
}

/** Where a borne-off checker's slab sits in the tray (they lie flat, stacked). */
export function trayCheckerY(index: number, isViewer: boolean): number {
  const rect = trayRect(isViewer)
  const slab = 15
  const inset = 10
  return isViewer
    ? rect.y + rect.height - inset - slab - index * slab
    : rect.y + inset + index * slab
}
