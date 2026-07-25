/**
 * MY CLOVER — the backgammon rules, in TypeScript (Games Phase 4).
 *
 * A faithful port of `Clover.Core.Games.Backgammon.{BackgammonRules,BackgammonGame}`. It exists for
 * exactly one reason: the public verify page has to replay a finished match in a stranger's browser
 * and decide, without asking us, whether every move in it was legal. A verifier that phoned home for
 * that answer would be verifying nothing.
 *
 * ── The contract ────────────────────────────────────────────────────────────────────────────────
 * This file and the C# engine must agree on TWO things, byte for byte:
 *   • which plays are legal for a position and a roll, and
 *   • the canonical string a game state hashes to.
 * `backgammon-fixtures.json` is where both are pinned — the C# suite asserts against it and
 * `npm run games:verify-check` runs this code against the same file. Neither side gets its own
 * golden values, because two implementations agreeing is only meaningful if they were checked
 * against the same bytes.
 *
 * ⚠️ The single subtlety worth stating: a move's canonical notation does NOT include the die
 * (`4/off` is `4/off` whether it was borne off with a 5 or a 6). The engine de-duplicates and
 * compares plays by that notation, so this port must too — mirroring it exactly matters more than
 * whether it is the nicer design, because a verifier that is stricter than the engine calls honest
 * games tampered.
 */

import {
  BAR_POINT,
  HOME_HIGH,
  OFF_POINT,
  POINT_COUNT,
  applyMove,
  boardCanonical,
  cloneBoard,
  myCount,
  theirCount,
  toAbsolute,
  type Board,
  type CheckerMove,
  type Side,
} from './backgammon-board.ts'

export type { Board, CheckerMove, Side }

/** Ceiling on the sequence search — mirrors `BackgammonRules.MaxSequences`. */
export const MAX_SEQUENCES = 20_000

export type BackgammonResult = 'normal' | 'gammon' | 'backgammon'

export interface GameState {
  board: Board
  turn: Side
  ply: number
  over: boolean
  winner: Side | null
  result: BackgammonResult | null
}

const opponentOf = (side: Side): Side => (side === 'a' ? 'b' : 'a')

/* ───────────────────────── board predicates (BoardState.cs) ───────────────────────── */

export const isBlocked = (board: Board, relativePoint: number, side: Side): boolean =>
  theirCount(board, relativePoint, side) >= 2

export function allHome(board: Board, side: Side): boolean {
  if (board.bar[side] > 0) return false
  for (let p = HOME_HIGH + 1; p <= POINT_COUNT; p++) if (myCount(board, p, side) > 0) return false
  return true
}

export function highestOccupied(board: Board, side: Side): number {
  for (let p = POINT_COUNT; p >= 1; p--) if (myCount(board, p, side) > 0) return p
  return 0
}

const off = (board: Board, side: Side): number => board.off[side]

/* ───────────────────────── notation ───────────────────────── */

/**
 * `13/7`, `bar/22`, `6/off`, `8/5*`. The die is deliberately absent — see the header. This string is
 * what the transcript stores and what the engine compares plays by.
 */
export function moveCanonical(move: CheckerMove): string {
  const from = move.from === BAR_POINT ? 'bar' : String(move.from)
  const to = move.to === OFF_POINT ? 'off' : String(move.to)
  return move.hit ? `${from}/${to}*` : `${from}/${to}`
}

/** Space-separated moves, or `pass` when the roll had nothing playable. */
export const playCanonical = (moves: CheckerMove[]): string =>
  moves.length === 0 ? 'pass' : moves.map(moveCanonical).join(' ')

/* ───────────────────────── move generation (BackgammonRules.cs) ───────────────────────── */

/**
 * Every legal move of ONE checker with ONE die, from this exact position. This is where the
 * rulebook's clauses live; everything below is composition.
 */
export function singleMovesWithDie(board: Board, side: Side, die: number): CheckerMove[] {
  const out: CheckerMove[] = []

  // The bar comes first, and alone: with a checker on it nothing else may move. Entering with die d
  // lands on point 25-d — the same p-d arithmetic as any other move.
  if (board.bar[side] > 0) {
    const entry = BAR_POINT - die
    if (!isBlocked(board, entry, side)) {
      out.push({ from: BAR_POINT, to: entry, die, hit: theirCount(board, entry, side) === 1 })
    }
    return out
  }

  const home = allHome(board, side)
  const highest = home ? highestOccupied(board, side) : 0

  for (let from = 1; from <= POINT_COUNT; from++) {
    if (myCount(board, from, side) === 0) continue
    const to = from - die

    if (to >= 1) {
      if (!isBlocked(board, to, side)) {
        out.push({ from, to, die, hit: theirCount(board, to, side) === 1 })
      }
      continue
    }

    // ── bearing off ──
    if (!home) continue
    if (to === OFF_POINT) {
      // Exact: the die equals the point number.
      out.push({ from, to: OFF_POINT, die, hit: false })
    } else if (from === highest) {
      // Overshoot: legal only from the highest occupied point — with a checker further back you must
      // move that one instead.
      out.push({ from, to: OFF_POINT, die, hit: false })
    }
  }
  return out
}

/** The dice available to spend: two normally, four on a double. */
function diceCounts(dice: [number, number]): Map<number, number> {
  const counts = new Map<number, number>()
  const pips = dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [dice[0], dice[1]]
  for (const d of pips) counts.set(d, (counts.get(d) ?? 0) + 1)
  return counts
}

/**
 * Depth-first over every ordering of the dice, recording only the LEAVES — positions from which no
 * further move is possible. A sequence that could be extended is by definition not maximal.
 */
function search(
  board: Board,
  side: Side,
  remaining: Map<number, number>,
  current: CheckerMove[],
  results: CheckerMove[][],
  seen: Set<string>,
): void {
  if (results.length >= MAX_SEQUENCES) return

  let extended = false
  // Die VALUES in a fixed order so the output is deterministic across runs — a Map's iteration order
  // is not a contract we should lean on, and this output is hashed downstream.
  for (const die of [...remaining.keys()].sort((a, b) => a - b)) {
    if ((remaining.get(die) ?? 0) <= 0) continue

    const moves = singleMovesWithDie(board, side, die)
    if (moves.length === 0) continue

    extended = true
    remaining.set(die, remaining.get(die)! - 1)
    for (const move of moves) {
      current.push(move)
      search(applyMove(cloneBoard(board), move, side), side, remaining, current, results, seen)
      current.pop()
      if (results.length >= MAX_SEQUENCES) {
        remaining.set(die, remaining.get(die)! + 1)
        return
      }
    }
    remaining.set(die, remaining.get(die)! + 1)
  }

  if (!extended && current.length > 0) {
    // De-duplicate identical sequences reached by different die orderings. Order is preserved in the
    // key, because two orderings that hit different blots really are different plays.
    const key = current.map(moveCanonical).join(' ')
    if (!seen.has(key)) {
      seen.add(key)
      results.push([...current])
    }
  }
}

/**
 * Every legal complete play for this roll. Always non-empty: when nothing can be moved the single
 * result is the empty play — "you lose your turn" is an outcome of the rules, not an absence of one.
 */
export function legalPlays(board: Board, side: Side, dice: [number, number]): CheckerMove[][] {
  if (!isValidRoll(dice)) throw new Error(`Dice must be 1–6, got ${dice[0]},${dice[1]}.`)

  const sequences: CheckerMove[][] = []
  search(board, side, diceCounts(dice), [], sequences, new Set())
  if (sequences.length === 0) return [[]]

  // Filter 1 — "use as many dice as you can". Anything shorter is illegal, not merely unwise.
  const maxUsed = Math.max(...sequences.map((s) => s.length))
  let best = sequences.filter((s) => s.length === maxUsed)

  // Filter 2 — "if only one number can be played, play the larger". Only for a non-double roll that
  // yields exactly one move; on a double there is nothing to choose between.
  if (maxUsed === 1 && dice[0] !== dice[1]) {
    const high = Math.max(dice[0], dice[1])
    const withHigh = best.filter((s) => s[0].die === high)
    if (withHigh.length > 0) best = withHigh
  }
  return best
}

/**
 * The moves available RIGHT NOW, given what has already been played this turn. `turnStartBoard` is
 * the position as it was when the dice were rolled, not the current one — the maximal-usage rule is a
 * property of the turn.
 */
export function legalNextMoves(
  turnStartBoard: Board,
  side: Side,
  dice: [number, number],
  played: CheckerMove[],
): CheckerMove[] {
  const next: CheckerMove[] = []
  const seen = new Set<string>()

  for (const play of legalPlays(turnStartBoard, side, dice)) {
    if (play.length <= played.length) continue
    let matches = true
    for (let i = 0; i < played.length; i++) {
      if (moveCanonical(play[i]) !== moveCanonical(played[i])) { matches = false; break }
    }
    if (!matches) continue

    const candidate = play[played.length]
    const key = moveCanonical(candidate)
    if (!seen.has(key)) { seen.add(key); next.push(candidate) }
  }
  return next
}

/**
 * Is this exact sequence of moves a legal complete play for the roll? The question the verify page
 * asks of every recorded ply — and, on the server, the only thing that decides whether a move is
 * written at all.
 */
export function isLegalPlay(board: Board, side: Side, dice: [number, number], play: CheckerMove[]): boolean {
  const wanted = playCanonical(play)
  return legalPlays(board, side, dice).some((p) => playCanonical(p) === wanted)
}

export const isValidRoll = (dice: [number, number]): boolean =>
  Number.isInteger(dice[0]) && Number.isInteger(dice[1]) &&
  dice[0] >= 1 && dice[0] <= 6 && dice[1] >= 1 && dice[1] <= 6

/* ───────────────────────── the game (BackgammonGame.cs) ───────────────────────── */

/** Version marker of the canonical stream. Must equal `BackgammonGame.CanonicalVersion`. */
export const CANONICAL_VERSION = 1

/**
 * Decide whether the position is a finished game and, if so, how badly — the distinction is about
 * what the LOSER managed. Port of `BackgammonGame.Evaluate`.
 */
export function evaluate(board: Board): { over: boolean; winner: Side | null; result: BackgammonResult | null } {
  for (const side of ['a', 'b'] as const) {
    if (off(board, side) < 15) continue

    const loser = opponentOf(side)
    if (off(board, loser) > 0) return { over: true, winner: side, result: 'normal' }

    let trapped = board.bar[loser] > 0
    if (!trapped) {
      // The winner's home board IS the loser's far quadrant — points 19–24 in the loser's own
      // numbering. Stating it relatively holds for both sides without a mirrored second branch.
      for (let p = POINT_COUNT - HOME_HIGH + 1; p <= POINT_COUNT; p++) {
        if (myCount(board, p, loser) > 0) { trapped = true; break }
      }
    }
    return { over: true, winner: side, result: trapped ? 'backgammon' : 'gammon' }
  }
  return { over: false, winner: null, result: null }
}

/** Build a game state from a position, re-deriving the ending the way the engine does. */
export function gameFrom(board: Board, turn: Side, ply = 0): GameState {
  const { over, winner, result } = evaluate(board)
  return { board, turn, ply, over, winner, result }
}

/** The standard opening position with `first` on roll. */
export function newGame(first: Side): GameState {
  const board: Board = { points: new Array(POINT_COUNT + 1).fill(0), bar: { a: 0, b: 0 }, off: { a: 0, b: 0 } }
  for (const side of ['a', 'b'] as const) {
    for (const [point, count] of [[24, 2], [13, 5], [8, 3], [6, 5]] as const) {
      board.points[toAbsolute(point, side)] = side === 'a' ? count : -count
    }
  }
  return gameFrom(board, first, 0)
}

/**
 * The exact byte string this state hashes to, and the value written to `game_moves.state_hash_after`:
 * `v1|<board>|turn=a|ply=3|over=0`, plus `|winner=a|result=gammon` once finished.
 * Must equal `BackgammonGame.Canonical()` character for character.
 */
export function gameCanonical(game: GameState): string {
  let s = `v${CANONICAL_VERSION}|${boardCanonical(game.board)}|turn=${game.turn}|ply=${game.ply}|over=${game.over ? '1' : '0'}`
  if (game.over) s += `|winner=${game.winner}|result=${game.result}`
  return s
}

/**
 * Apply a complete turn and hand the dice over. Rejects an illegal play rather than repairing it —
 * on a verifier, "repair" means calling a tampered transcript honest.
 */
export function play(game: GameState, dice: [number, number], moves: CheckerMove[]): GameState {
  if (game.over) throw new Error('The game is over.')
  if (!isLegalPlay(game.board, game.turn, dice, moves)) {
    throw new Error(`Illegal play '${playCanonical(moves)}' for dice ${dice[0]},${dice[1]}.`)
  }

  let board = cloneBoard(game.board)
  for (const move of moves) board = applyMove(board, move, game.turn)

  const { over, winner, result } = evaluate(board)
  // When the play ends the game the turn is NOT passed — `turn` keeps naming the side that just won,
  // which is what a replay wants to show and what the canonical records.
  return { board, turn: over ? game.turn : opponentOf(game.turn), ply: game.ply + 1, over, winner, result }
}
