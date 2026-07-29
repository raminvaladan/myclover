/**
 * MY CLOVER — the public backgammon match verifier (Games Phase 4).
 *
 * Takes the published record of a finished match and decides, in the reader's own browser, whether
 * the platform played it straight. Nothing here asks the server for a verdict; it is handed the
 * inputs and recomputes the outputs.
 *
 * Runs in the browser and in Node — both expose Web Crypto at `globalThis.crypto.subtle` — so
 * `npm run games:verify-check` exercises this exact file rather than a copy of it.
 *
 * ── What "verified" actually means here ─────────────────────────────────────────────────────────
 * Four independent claims, each checkable and each worth stating separately, because a page that
 * collapses them into one green tick is asking to be trusted rather than proving anything:
 *
 *   1. THE COMMITMENT HELD. The revealed seed hashes to the commitment published before the first
 *      roll. Without this the other three prove nothing at all.
 *   2. EVERY ROLL WAS DERIVED, not chosen. Each recorded roll recomputes from the seed, both
 *      players' seeds, the chain block and the roll's index.
 *   3. EVERY MOVE WAS LEGAL. Replayed through a TypeScript port of the same rules engine the server
 *      used — `backgammon-rules.ts`, held to the same fixtures.
 *   4. THE POSITION NEVER JUMPED. Each ply's recorded state hash matches the position reached by
 *      replaying the plies before it, so no board state was edited between moves.
 *
 * ⚠️ And one honest non-claim: a match whose `beaconBlockHash` is null ran WITHOUT the chain anchor.
 * The commitment still binds the server to a seed chosen before either client seed was known, but
 * the "could not have shopped for a seed" argument is weaker. That is reported, never hidden.
 */

import {
  applyPlay,
  parseBoard,
  parsePlay,
  type Board,
  type CheckerMove,
  type Side,
} from './backgammon-board.ts'
import {
  gameCanonical,
  gameFrom,
  isLegalPlay,
  newGame,
  playCanonical,
  type BackgammonResult,
  type GameState,
} from './backgammon-rules.ts'

/** Must equal `BackgammonFairness.Version`. A match recorded under another version is not our business. */
export const FAIRNESS_VERSION = 1

/**
 * What a game is worth in match play — 1, 2 or 3, before the cube. Must equal
 * `BackgammonMatchScore.PointsFor`. A conceded game is a normal loss; there is no separate
 * arithmetic for it.
 */
export const pointsFor = (result: BackgammonResult | 'resign'): number =>
  result === 'gammon' ? 2 : result === 'backgammon' ? 3 : 1

/** Bytes at or above this are DISCARDED — see `BackgammonFairness.RejectAtOrAbove`. */
const REJECT_AT_OR_ABOVE = 252

/* ───────────────────────── the published record ───────────────────────── */

export interface VerifyFairness {
  version: number | null
  commit: string | null
  clientSeedA: string | null
  clientSeedB: string | null
  beaconNetwork: string | null
  beaconBlockNumber: number | null
  beaconBlockHash: string | null
  rollIndex: number
  serverSeed: string | null
}

export interface VerifyPly {
  ply: number
  side: 'a' | 'b' | 'system'
  /** `double`/`take`/`drop` are the cube's three actions, added by match play Phase 8. ⚠️ `pass` is an
   *  unplayable ROLL and always was — a declined double is `drop`. */
  kind: 'roll' | 'move' | 'pass' | 'resign' | 'timeout' | 'system' | 'double' | 'take' | 'drop'
  dice: [number, number] | null
  move: Record<string, unknown>
  stateHashAfter: string | null
  serverTs: string
}

export interface VerifyPayload {
  matchId: string
  gameSlug: string
  status: string
  resultKind: string | null
  winner: 'a' | 'b' | null
  stakeSun: number
  network: string | null
  startedAt: string | null
  finishedAt: string | null
  players: { a: VerifyPlayer | null; b: VerifyPlayer | null }
  fairness: VerifyFairness
  transcript: VerifyPly[]
  /**
   * Match play. Optional because every match recorded before it existed has none of them, and those
   * records must keep verifying exactly as they did — absent reads as a single game.
   */
  matchTo?: number | null
  scoreA?: number | null
  scoreB?: number | null
}

export interface VerifyPlayer {
  username: string | null
  displayName: string | null
  avatarUrl: string | null
}

/* ───────────────────────── the report ───────────────────────── */

export type CheckStatus = 'pass' | 'fail' | 'note'

export interface Check {
  key: string
  label: string
  status: CheckStatus
  detail: string
}

/** One replayable position, so the page can step the game on the real board. */
export interface ReplayStep {
  ply: number
  side: 'a' | 'b' | 'system'
  kind: VerifyPly['kind']
  dice: [number, number] | null
  play: string | null
  board: Board
  turn: Side
  /** Set when this ply failed a check, so the board can stop exactly where the story breaks. */
  problem: string | null
}

/**
 * One game inside a match, as the replay reconstructed it. Match play, Phase 6.
 *
 * `fromBoard` is the honest part: a game played out is proven by its final position and its points are
 * recomputed here. A game CONCEDED cannot be — the board was still playable — so the transcript's word
 * is taken, and this says which of the two happened rather than presenting them as equally verified.
 */
export interface GameSummary {
  index: number
  winner: Side
  result: BackgammonResult | 'resign'
  cube: number
  points: number
  scoreA: number
  scoreB: number
  fromBoard: boolean
}

export interface VerifyReport {
  ok: boolean
  anchored: boolean
  checks: Check[]
  replay: ReplayStep[]
  rollsChecked: number
  movesChecked: number
  /** Every completed game inside the match, in order. Empty on a single-game match. */
  games: GameSummary[]
  /** The score this replay RECOMPUTED — never the one the record claims. */
  scoreA: number
  scoreB: number
  matchTo: number
}

/* ───────────────────────── crypto primitives ───────────────────────── */

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

/** `BufferSource` under TS 5.7+ typed-array generics wants a plain ArrayBuffer view. */
const bufferSource = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** SHA-256 of the UTF-8 bytes, lowercase hex. == `BackgammonFairness.Sha256Hex`. */
export async function sha256Hex(input: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bufferSource(utf8(input)))))
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw', bufferSource(keyBytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bufferSource(utf8(message))))
}

/* ───────────────────────── the derivation ───────────────────────── */

export interface RollInputs {
  matchId: string
  serverSeed: string
  clientSeedA: string
  clientSeedB: string
  beaconBlockHash: string | null
}

/**
 * The exact message HMAC'd for one block of the roll stream. == `BackgammonFairness.RollMessage`.
 *
 * ⚠️ An unanchored match carries an EMPTY block hash, never a dropped field. Getting that wrong
 * changes the separator count and makes every unanchored match look tampered.
 */
export function rollMessage(inputs: RollInputs, rollIndex: number, counter: number): string {
  return [
    'bgm-roll',
    `v${FAIRNESS_VERSION}`,
    inputs.matchId.toLowerCase(),
    (inputs.beaconBlockHash ?? '').toLowerCase(),
    inputs.clientSeedA,
    inputs.clientSeedB,
    String(rollIndex),
    String(counter),
  ].join('|')
}

/**
 * The two dice for one roll. == `BackgammonFairness.Roll`.
 *
 * Bytes at or above 252 are discarded rather than reduced: 256 is not a multiple of 6, so `byte % 6`
 * alone would make the low faces very slightly likelier. Tiny, unnoticeable, and therefore exactly
 * the sort of thing a checkable scheme has to remove rather than argue about.
 */
export async function deriveRoll(inputs: RollInputs, rollIndex: number): Promise<[number, number]> {
  const key = utf8(inputs.serverSeed)
  const dice: number[] = []
  let counter = 0

  while (dice.length < 2) {
    const block = await hmacSha256(key, rollMessage(inputs, rollIndex, counter))
    for (const b of block) {
      if (b >= REJECT_AT_OR_ABOVE) continue
      dice.push((b % 6) + 1)
      if (dice.length === 2) break
    }
    counter++
  }
  return [dice[0], dice[1]]
}

/** The commitment published before the first roll. == `BackgammonFairness.Commit`. */
export const commitOf = (serverSeed: string): Promise<string> => sha256Hex(serverSeed)

/* ───────────────────────── the whole match ───────────────────────── */

/**
 * Re-check a finished match end to end.
 *
 * <p>Never throws on bad data: a malformed transcript is a FAILED verification, which is a result,
 * not an error. A verifier that crashes on the input it was built to distrust tells the reader
 * nothing.</p>
 */
export async function verifyMatch(payload: VerifyPayload): Promise<VerifyReport> {
  const checks: Check[] = []
  const replay: ReplayStep[] = []
  const f = payload.fairness
  const anchored = !!f.beaconBlockHash
  let rollsChecked = 0
  let movesChecked = 0

  const add = (key: string, label: string, status: CheckStatus, detail: string) =>
    checks.push({ key, label, status, detail })

  // Match play. A record with no `matchTo` is a single game — which is every match played before this
  // existed, and those must keep verifying byte for byte as they did.
  const matchTo = payload.matchTo ?? 1
  const games: GameSummary[] = []
  let scoreA = 0
  let scoreB = 0
  const bail = (): VerifyReport =>
    ({ ok: false, anchored, checks, replay, rollsChecked, movesChecked, games, scoreA, scoreB, matchTo })

  /* 1 — is this even a scheme we know how to check? */
  if (f.version !== FAIRNESS_VERSION) {
    add('version', 'Fairness scheme', 'fail',
      f.version === null
        ? 'This match was played before verifiable dice existed, so there is nothing to recompute.'
        : `Recorded under scheme v${f.version}; this page only knows v${FAIRNESS_VERSION}.`)
    return bail()
  }

  /* 2 — the commitment. Everything after this depends on it. */
  if (!f.serverSeed || !f.commit) {
    add('commit', 'Dice commitment', 'fail', 'The seed or its commitment is missing from the published record.')
    return bail()
  }
  const recomputedCommit = await commitOf(f.serverSeed)
  const commitHolds = recomputedCommit === f.commit.trim().toLowerCase()
  add('commit', 'Dice commitment', commitHolds ? 'pass' : 'fail',
    commitHolds
      ? 'SHA-256 of the revealed seed equals the commitment that was published before the first roll — the server was bound to this seed from the start.'
      : `The revealed seed hashes to ${recomputedCommit}, which is not the published commitment ${f.commit}.`)

  /* 3 — the chain anchor, reported honestly either way. */
  add('anchor', 'Chain anchor', anchored ? 'pass' : 'note',
    anchored
      ? `Block ${f.beaconBlockNumber} on ${f.beaconNetwork ?? 'TRON'} (${f.beaconBlockHash}). Its height was fixed when the seed was committed and its hash did not exist yet, so the seed could not have been chosen to suit the outcome.`
      : 'This match ran WITHOUT a chain anchor — the beacon was unreachable when play began. The commitment still binds the server to one seed, but the stronger "could not have shopped for a seed" argument does not apply here.')

  const inputs: RollInputs = {
    matchId: payload.matchId,
    serverSeed: f.serverSeed,
    clientSeedA: f.clientSeedA ?? '',
    clientSeedB: f.clientSeedB ?? '',
    beaconBlockHash: f.beaconBlockHash,
  }

  /* 4 — walk the transcript. */
  const plies = [...payload.transcript].sort((x, y) => x.ply - y.ply)
  if (plies.length === 0 || plies[0].kind !== 'system') {
    add('transcript', 'Transcript', 'fail', 'The record does not start with the opening entry.')
    return bail()
  }

  const first = (plies[0].move?.first as Side | undefined) ?? 'a'
  let game: GameState = newGame(first)
  replay.push({ ply: 0, side: 'system', kind: 'system', dice: null, play: null, board: game.board, turn: game.turn, problem: null })

  let expectedRollIndex = 0
  let pendingDice: [number, number] | null = null
  let rollFailure: string | null = null
  let moveFailure: string | null = null
  let hashFailure: string | null = null
  let gameFailure: string | null = null

  /**
   * The doubling cube, recomputed from the transcript's own `double`/`take`/`drop` plies. Match play,
   * Phase 8, and it must stay in step with `BackgammonReplay.Rebuild` in C# — the two replayers are
   * held to the same rules on purpose.
   *
   * `value` is what the game in flight is worth, `owner` is who may turn it next (null = centred),
   * `offer` is a double awaiting an answer. Structure is what is checked: an answer must follow an
   * offer, from the side that was offered, and the value doubles only on a TAKE. Whether the double
   * was legal at that moment — whose turn, the Crawford game — is not re-litigated, because the
   * transcript does not carry enough to re-derive it and a verifier that guesses is worse than one
   * that states what it checked.
   */
  let cube: { value: number; owner: Side | null; offer: Side | null } = { value: 1, owner: null, offer: null }
  let cubeFailure: string | null = null
  let cubeActions = 0

  /** The hash the transcript claims for a ply, against the position we actually reached. */
  const checkHash = async (ply: VerifyPly, state: GameState): Promise<string | null> => {
    if (!ply.stateHashAfter) return null
    const actual = await sha256Hex(gameCanonical(state))
    if (actual === ply.stateHashAfter) return null
    return `ply ${ply.ply}: recorded ${ply.stateHashAfter.slice(0, 12)}…, replay gives ${actual.slice(0, 12)}…`
  }

  hashFailure ??= await checkHash(plies[0], game)

  for (const ply of plies.slice(1)) {
    let problem: string | null = null

    if (ply.kind === 'roll') {
      const index = typeof ply.move?.rollIndex === 'number' ? (ply.move.rollIndex as number) : expectedRollIndex
      if (index !== expectedRollIndex) {
        rollFailure ??= `ply ${ply.ply}: roll index ${index}, expected ${expectedRollIndex} — a roll was skipped or replayed.`
        problem = rollFailure
      }
      const derived = await deriveRoll(inputs, index)
      const recorded = ply.dice
      if (!recorded || recorded[0] !== derived[0] || recorded[1] !== derived[1]) {
        rollFailure ??= `ply ${ply.ply}: recorded ${recorded?.join('-') ?? 'nothing'}, derivation gives ${derived.join('-')}.`
        problem = rollFailure
      }
      rollsChecked++
      expectedRollIndex = index + 1
      pendingDice = recorded ?? derived
      hashFailure ??= await checkHash(ply, game)
      replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice: recorded, play: null, board: game.board, turn: game.turn, problem })
      continue
    }

    if (ply.kind === 'move' || ply.kind === 'pass') {
      const dice = (ply.dice ?? pendingDice) as [number, number] | null
      const notation = typeof ply.move?.play === 'string' ? (ply.move.play as string) : 'pass'
      let moves: CheckerMove[] = []
      try {
        moves = parsePlay(notation)
      } catch {
        moveFailure ??= `ply ${ply.ply}: unreadable move notation '${notation}'.`
        problem = moveFailure
      }

      if (!dice) {
        moveFailure ??= `ply ${ply.ply}: a play with no roll before it.`
        problem = moveFailure
      } else if (!problem) {
        if (!isLegalPlay(game.board, game.turn, dice, moves)) {
          moveFailure ??= `ply ${ply.ply}: '${playCanonical(moves)}' is not a legal play for ${dice.join('-')}.`
          problem = moveFailure
        } else {
          // Applied through the same path the engine used, so the position advances identically.
          const board = applyPlay(game.board, moves, game.turn)
          game = { ...gameFrom(board, game.turn, game.ply + 1) }
          if (!game.over) game = { ...game, turn: game.turn === 'a' ? 'b' : 'a' }
          movesChecked++
        }
      }

      pendingDice = null
      hashFailure ??= await checkHash(ply, game)
      replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice, play: notation, board: game.board, turn: game.turn, problem })
      continue
    }

    // ── the cube: offer, accept, decline (Phase 8) ──
    if (ply.kind === 'double' || ply.kind === 'take' || ply.kind === 'drop') {
      const actor = ply.side === 'a' || ply.side === 'b' ? ply.side : null
      if (!actor) {
        cubeFailure ??= `ply ${ply.ply}: a cube action with no seat to attribute it to.`
      } else if (ply.kind === 'double') {
        if (cube.offer) {
          cubeFailure ??= `ply ${ply.ply}: a double while one was already on the table.`
        } else if (cube.owner && cube.owner !== actor) {
          cubeFailure ??= `ply ${ply.ply}: ${actor} doubled a cube owned by ${cube.owner}.`
        } else if (cube.value >= 64) {
          cubeFailure ??= `ply ${ply.ply}: a double past 64, which the cube has no face for.`
        } else {
          cube = { ...cube, offer: actor }
        }
      } else if (!cube.offer) {
        cubeFailure ??= `ply ${ply.ply}: a ${ply.kind} with no double to answer.`
      } else if (cube.offer === actor) {
        cubeFailure ??= `ply ${ply.ply}: ${actor} answered their own double.`
      } else if (ply.kind === 'take') {
        // Value doubles, ownership passes to the taker — that transfer is the cube's whole point.
        cube = { value: cube.value * 2, owner: actor, offer: null }
      } else {
        // Dropped: the game ends at the value BEFORE the double, so the value does not move. The
        // `game_end` that follows carries that same number and is checked against it below.
        cube = { ...cube, offer: null }
      }
      if (ply.kind === 'double' && !cubeFailure) cubeActions++

      problem = cubeFailure
      hashFailure ??= await checkHash(ply, game)
      replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice: null, play: null, board: game.board, turn: game.turn, problem })
      continue
    }

    // ── match play: the two system plies that mark a game boundary ──
    //
    // ⚠️ `expectedRollIndex` is deliberately NOT reset by either of them. One commitment covers the
    // whole match, so the dice stream runs straight through the boundary; resetting it here is the
    // mistake that would make every honest multi-game match look tampered.
    if (ply.kind === 'system' && ply.move?.event === 'game_end') {
      const claimedWinner = ply.move?.winner as Side | undefined
      const claimedKind = ply.move?.resultKind as string | undefined

      // 🩸 The multiplier the record CLAIMS, against the one its own cube plies produce. This is the
      // one field in the payload that multiplies every other number in it, so believing it on sight
      // would make a doubled score asserted rather than verified. A game nobody doubled claims 1 and
      // the recomputed cube is 1, which is why every transcript recorded before Phase 8 still passes.
      const claimedCube = typeof ply.move?.cube === 'number' ? (ply.move.cube as number) : 1
      if (claimedCube !== cube.value) {
        cubeFailure ??= `ply ${ply.ply}: the record says game ${games.length} was played at a cube of ${claimedCube}, but the doubles recorded before it make it ${cube.value}.`
        problem = cubeFailure
      }
      const cubeUsed = cube.value

      // Recomputed from the BOARD wherever the board can answer. A conceded game cannot be — the
      // position was still playable — and that difference is carried into the summary rather than
      // smoothed over.
      const fromBoard = game.over
      const winner = (fromBoard ? game.winner : claimedWinner) ?? 'a'
      const result: BackgammonResult | 'resign' = fromBoard ? game.result! : 'resign'

      if (fromBoard && claimedWinner && claimedWinner !== game.winner) {
        gameFailure ??= `ply ${ply.ply}: the record says game ${games.length} went to ${claimedWinner}, the final position says ${game.winner}.`
        problem = gameFailure
      }
      if (fromBoard && claimedKind && claimedKind !== game.result) {
        gameFailure ??= `ply ${ply.ply}: the record calls game ${games.length} a ${claimedKind}, the final position is a ${game.result}.`
        problem = gameFailure
      }

      const points = pointsFor(result) * cubeUsed
      if (winner === 'a') scoreA += points
      else scoreB += points

      // The running score the server wrote into the ply, against the one recomputed here. This is the
      // check that makes a match's SCORE verifiable and not merely asserted.
      const claimedA = ply.move?.scoreA
      const claimedB = ply.move?.scoreB
      if (typeof claimedA === 'number' && typeof claimedB === 'number'
        && (claimedA !== scoreA || claimedB !== scoreB)) {
        gameFailure ??= `ply ${ply.ply}: the record has the score at ${claimedA}–${claimedB} after game ${games.length}, the replay makes it ${scoreA}–${scoreB}.`
        problem = gameFailure
      }

      games.push({ index: games.length, winner, result, cube: cubeUsed, points, scoreA, scoreB, fromBoard })
      hashFailure ??= await checkHash(ply, game)
      replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice: null, play: null, board: game.board, turn: game.turn, problem })
      continue
    }

    if (ply.kind === 'system' && ply.move?.event === 'game_start') {
      // A fresh board, and the opener the transcript names. The hash on this ply is the NEW game's
      // opening position, so it is checked AFTER the reset.
      const opensNext = (ply.move?.first as Side | undefined) ?? 'a'
      game = newGame(opensNext)
      pendingDice = null
      // The cube returns to the centre with the board — it is per-GAME state, and only the score
      // survives a boundary. Missing this makes game two inherit game one's multiplier, which is
      // exactly what the C# replayer does not do; the twin check in games-verify-check.mjs caught it.
      cube = { value: 1, owner: null, offer: null }
      hashFailure ??= await checkHash(ply, game)
      replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice: null, play: null, board: game.board, turn: game.turn, problem: null })
      continue
    }

    // resign / timeout / anything else: the MATCH ended, the board did not move. Not a rules event —
    // the clock and the players own these, which is why the engine has no opinion about them.
    hashFailure ??= await checkHash(ply, game)
    replay.push({ ply: ply.ply, side: ply.side, kind: ply.kind, dice: ply.dice, play: null, board: game.board, turn: game.turn, problem: null })
  }

  add('rolls', 'Every roll recomputes', rollFailure ? 'fail' : 'pass',
    rollFailure ?? `All ${rollsChecked} rolls match the numbers derived from the published seeds and the anchor. None was chosen.`)

  add('moves', 'Every move was legal', moveFailure ? 'fail' : 'pass',
    moveFailure ?? `All ${movesChecked} turns replay as legal plays under the rules of backgammon, recomputed here rather than taken on trust.`)

  add('hashes', 'The position never jumped', hashFailure ? 'fail' : 'pass',
    hashFailure ?? 'Every ply’s recorded position hash matches the board reached by replaying the plies before it.')

  /* 4c — the cube, but only when one was actually turned. A match nobody doubled says nothing about
     the cube rather than announcing that it stayed at 1, which is noise on every match ever played. */
  if (cubeActions > 0 || cubeFailure) {
    add('cube', 'The doubling cube adds up', cubeFailure ? 'fail' : 'pass',
      cubeFailure
        ?? `${cubeActions} double${cubeActions === 1 ? '' : 's'} offered. Each was answered by the player it was offered to, the value doubled only when a double was TAKEN, and every game's multiplier matches the doubles recorded before it — recomputed here, not read off the record. The cube multiplies POINTS: the pot is flat and settles once, at the end of the match.`)
  }

  /* 4b — match play: the score, recomputed from the games rather than read off the record. */
  if (matchTo > 1 || games.length > 0) {
    const claimedA = payload.scoreA
    const claimedB = payload.scoreB
    const claimAgrees = typeof claimedA !== 'number' || typeof claimedB !== 'number'
      || (claimedA === scoreA && claimedB === scoreB)

    // ⚠️ A match can END without anyone reaching the target — a flagged clock, a resignation — and the
    // score then stands where it was. So the target being unreached is NOT a failure, and saying so is
    // the difference between a verifier and a rubber stamp.
    add('score', 'The match score adds up', gameFailure || cubeFailure || !claimAgrees ? 'fail' : 'pass',
      gameFailure ?? cubeFailure
        ?? (!claimAgrees
          ? `The record puts the match at ${claimedA}–${claimedB}; replaying the games gives ${scoreA}–${scoreB}.`
          : `${games.length} game${games.length === 1 ? '' : 's'} replayed, worth ${games.map((g) => g.points).join(' + ')} — the match stands at ${scoreA}–${scoreB} of ${matchTo}, recomputed here from the positions themselves.`))
  }

  /* 5 — does the recorded result match the board? */
  if (matchTo > 1) {
    // In match play the record's winner is the MATCH's, and the last game's board cannot settle it on
    // its own — the match may have been won on points several games earlier, or ended on the clock.
    // What the board CAN answer is who is ahead, so that is what is compared.
    const leader: Side | null = scoreA === scoreB ? null : scoreA > scoreB ? 'a' : 'b'
    const decided = scoreA >= matchTo || scoreB >= matchTo
    const agrees = payload.winner === null || leader === null || payload.winner === leader
    add('result', 'The result matches the games', agrees ? 'pass' : 'fail',
      !agrees
        ? `The record says ${payload.winner} won, but the replayed games leave the match at ${scoreA}–${scoreB}.`
        : decided
          ? `${payload.winner ?? leader} reached ${matchTo} — the games themselves say so, ${scoreA}–${scoreB}.`
          : `This match ended at ${scoreA}–${scoreB} of ${matchTo} without the target being reached: it was decided by ${payload.resultKind ?? 'an event off the board'}, which the transcript records.`)
  } else if (game.over) {
    const boardSays = `${game.winner} by ${game.result}`
    const recordSays = `${payload.winner} by ${payload.resultKind}`
    const agrees = game.winner === payload.winner && game.result === (payload.resultKind as BackgammonResult)
    add('result', 'The result matches the board', agrees ? 'pass' : 'fail',
      agrees ? `${boardSays} — the position itself says so.` : `The board says ${boardSays}; the record says ${recordSays}.`)
  } else if (payload.resultKind) {
    // Ended off the board: a resignation or a flagged clock. Those are match facts, not board facts —
    // the transcript records them, and there is nothing in the position to recompute them from.
    add('result', 'How it ended', 'note',
      `This match ended by ${payload.resultKind}, not on the board — the position was still playable. The clock and the resignation are recorded in the transcript above.`)
  }

  return {
    ok: checks.every((c) => c.status !== 'fail'),
    anchored,
    checks,
    replay,
    rollsChecked,
    movesChecked,
    games,
    scoreA,
    scoreB,
    matchTo,
  }
}

/** Parse a board canonical without throwing — used by the replay UI. */
export function safeParseBoard(canonical: string): Board | null {
  try { return parseBoard(canonical) } catch { return null }
}
