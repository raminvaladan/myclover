/**
 * MY CLOVER — cross-language check for the backgammon verifier (Games Phase 4).
 *
 *   npm run games:verify-check
 *
 * Holds the REAL TypeScript verifier — `lib/games/backgammon-{rules,verify}.ts`, imported directly,
 * not a copy — to `lib/games/backgammon-fixtures.json`, the same file the C# suite is held to.
 *
 * That is the whole point. The public claim of Phase 4 is that a stranger's browser reaches the same
 * numbers our server did; two implementations agreeing is only evidence if they were checked against
 * the SAME bytes. A golden generated per language proves each equals itself.
 *
 * Run it whenever either side of the contract is touched. A failure here means one of:
 *   • the canonical format moved (a BREAKING change to every transcript already recorded), or
 *   • the rules changed on one side only, which would make the verifier call honest games tampered.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const fixturesPath = join(here, '..', 'lib', 'games', 'backgammon-fixtures.json')
const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8'))

const rules = await import('../lib/games/backgammon-rules.ts')
const verify = await import('../lib/games/backgammon-verify.ts')
const board = await import('../lib/games/backgammon-board.ts')

let failures = 0
let checks = 0

function ok(condition, what, detail = '') {
  checks++
  if (condition) return
  failures++
  console.error(`  ✗ ${what}${detail ? ` — ${detail}` : ''}`)
}

function section(title) {
  console.log(`\n${title}`)
}

/* ═══════════════ 1. the canonical version ═══════════════ */

section('canonical + fairness versions')
ok(rules.CANONICAL_VERSION === fixtures.canonicalVersion, 'canonical version matches the fixtures',
  `ts=${rules.CANONICAL_VERSION} fixtures=${fixtures.canonicalVersion}`)
ok(verify.FAIRNESS_VERSION === fixtures.fairness.version, 'fairness version matches the fixtures',
  `ts=${verify.FAIRNESS_VERSION} fixtures=${fixtures.fairness.version}`)

/* ═══════════════ 2. the dice derivation ═══════════════ */

section('provably-fair dice')
for (const c of fixtures.fairness.cases) {
  const inputs = {
    matchId: c.matchId,
    serverSeed: c.serverSeed,
    clientSeedA: c.clientSeedA,
    clientSeedB: c.clientSeedB,
    beaconBlockHash: c.beaconBlockHash,
  }

  ok(await verify.commitOf(c.serverSeed) === c.commit, `[${c.name}] commit reproduces`)

  const message = verify.rollMessage(inputs, 0, 0)
  ok(message === c.message0, `[${c.name}] HMAC message is byte-identical`,
    `\n      ts:  ${message}\n      fix: ${c.message0}`)
  ok(await verify.sha256Hex(message) === c.message0Sha256, `[${c.name}] message hashes to the pinned arbiter`)

  let rollsOk = 0
  for (let i = 0; i < c.rolls.length; i++) {
    const [d1, d2] = await verify.deriveRoll(inputs, i)
    if (d1 === c.rolls[i][0] && d2 === c.rolls[i][1]) rollsOk++
    else ok(false, `[${c.name}] roll ${i}`, `ts=${d1}-${d2} fixtures=${c.rolls[i].join('-')}`)
  }
  ok(rollsOk === c.rolls.length, `[${c.name}] all ${c.rolls.length} rolls reproduce`)
}

/* ═══════════════ 3. legal-move generation ═══════════════ */

section('rules engine — legal plays')
for (const entry of fixtures.legalPlays) {
  const position = board.parseBoard(entry.board)
  const generated = rules
    .legalPlays(position, entry.side, entry.dice)
    .map((p) => rules.playCanonical(p))
    .sort()
  const expected = [...entry.plays].sort()

  const same = generated.length === expected.length && generated.every((p, i) => p === expected[i])
  ok(same, `[${entry.name}] ${expected.length} legal plays`,
    same ? '' : `\n      ts   (${generated.length}): ${generated.join(' | ')}\n      fix  (${expected.length}): ${expected.join(' | ')}`)
}

/* ═══════════════ 4. positions + state hashes ═══════════════ */

section('rules engine — positions')
for (const p of fixtures.positions) {
  const parsed = board.parseBoard(p.board)
  ok(board.boardCanonical(parsed) === p.board, `[${p.name}] board round-trips`)

  const state = rules.gameFrom(parsed, p.turn, p.ply)
  const hash = await verify.sha256Hex(rules.gameCanonical(state))
  ok(hash === p.stateHash, `[${p.name}] state hash`, `ts=${hash.slice(0, 16)} fixtures=${p.stateHash.slice(0, 16)}`)
}

/* ═══════════════ 5. the recorded game, ply by ply ═══════════════ */

section(`rules engine — replaying the recorded ${fixtures.game.plies.length}-ply game`)
{
  const startBoard = board.parseBoard(fixtures.game.start.split('|turn=')[0].replace(/^v\d+\|/, ''))
  let state = rules.gameFrom(startBoard, 'a', 0)

  let legalityFailures = 0
  let hashFailures = 0

  for (const ply of fixtures.game.plies) {
    const moves = board.parsePlay(ply.play)
    if (!rules.isLegalPlay(state.board, ply.side, ply.dice, moves)) {
      legalityFailures++
      console.error(`  ✗ ply ${ply.ply}: '${ply.play}' rejected for ${ply.dice.join('-')} — the ports disagree on the rules`)
      break
    }
    state = rules.play(state, ply.dice, moves)

    if (board.boardCanonical(state.board) !== ply.boardAfter) {
      hashFailures++
      console.error(`  ✗ ply ${ply.ply}: board drift\n      ts:  ${board.boardCanonical(state.board)}\n      fix: ${ply.boardAfter}`)
      break
    }
    const hash = await verify.sha256Hex(rules.gameCanonical(state))
    if (hash !== ply.stateHashAfter) {
      hashFailures++
      console.error(`  ✗ ply ${ply.ply}: state hash ts=${hash.slice(0, 16)} fixtures=${ply.stateHashAfter.slice(0, 16)}`)
      break
    }
  }

  ok(legalityFailures === 0, 'every recorded play is legal under the TS rules')
  ok(hashFailures === 0, 'every position and hash matches the engine, ply by ply')
  ok(rules.gameCanonical(state) === fixtures.game.finalCanonical, 'the final canonical matches',
    `\n      ts:  ${rules.gameCanonical(state)}\n      fix: ${fixtures.game.finalCanonical}`)
  ok(await verify.sha256Hex(rules.gameCanonical(state)) === fixtures.game.finalStateHash, 'the final state hash matches')
  ok(state.over === fixtures.game.over && state.winner === fixtures.game.winner && state.result === fixtures.game.result,
    'the TS port reaches the same result',
    `ts=${state.winner}/${state.result} fixtures=${fixtures.game.winner}/${fixtures.game.result}`)
}

/* ═══════════════ 6. the verifier end to end ═══════════════ */

section('verifier — a synthetic honest match, and a tampered one')
{
  // Build a short match the way the server does, then check that verifyMatch() blesses it — and that
  // changing one die makes it fail. A verifier that never says no has not been tested.
  const matchId = '9b7d5f2e-1a4c-4c8b-9e3f-0a5d6c7b8e91'
  const c = fixtures.fairness.cases[0]
  const inputs = {
    matchId,
    serverSeed: c.serverSeed,
    clientSeedA: c.clientSeedA,
    clientSeedB: c.clientSeedB,
    beaconBlockHash: c.beaconBlockHash,
  }

  let state = rules.newGame('a')
  const transcript = [{
    ply: 0, side: 'system', kind: 'system', dice: null,
    move: { event: 'start', first: 'a' },
    stateHashAfter: await verify.sha256Hex(rules.gameCanonical(state)),
    serverTs: '2026-07-26T00:00:00Z',
  }]

  let plyNo = 1
  for (let i = 0; i < 8; i++) {
    const dice = await verify.deriveRoll(inputs, i)
    transcript.push({
      ply: plyNo++, side: state.turn, kind: 'roll', dice,
      move: { rollIndex: i },
      stateHashAfter: await verify.sha256Hex(rules.gameCanonical(state)),
      serverTs: '2026-07-26T00:00:00Z',
    })

    const options = rules.legalPlays(state.board, state.turn, dice)
    const chosen = options[0]
    const side = state.turn
    state = rules.play(state, dice, chosen)
    transcript.push({
      ply: plyNo++, side, kind: chosen.length === 0 ? 'pass' : 'move', dice,
      move: { play: rules.playCanonical(chosen) },
      stateHashAfter: await verify.sha256Hex(rules.gameCanonical(state)),
      serverTs: '2026-07-26T00:00:00Z',
    })
  }

  const payload = {
    matchId,
    gameSlug: 'backgammon',
    status: 'finished',
    resultKind: 'resign',
    winner: 'a',
    stakeSun: 0,
    network: 'tron_nile',
    startedAt: null,
    finishedAt: null,
    players: { a: null, b: null },
    fairness: {
      version: 1,
      commit: c.commit,
      clientSeedA: c.clientSeedA,
      clientSeedB: c.clientSeedB,
      beaconNetwork: 'tron_nile',
      beaconBlockNumber: 1234,
      beaconBlockHash: c.beaconBlockHash,
      rollIndex: 8,
      serverSeed: c.serverSeed,
    },
    transcript,
  }

  const honest = await verify.verifyMatch(payload)
  ok(honest.ok, 'an honest match verifies', honest.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join('; '))
  ok(honest.rollsChecked === 8, 'all 8 rolls were checked', `got ${honest.rollsChecked}`)
  ok(honest.anchored, 'the anchor is reported as present')

  // Tamper 1: a single die changed.
  const rigged = structuredClone(payload)
  const firstRoll = rigged.transcript.find((p) => p.kind === 'roll')
  firstRoll.dice = [firstRoll.dice[0] === 6 ? 1 : 6, firstRoll.dice[1]]
  const caught = await verify.verifyMatch(rigged)
  ok(!caught.ok, 'a changed die is caught')
  ok(caught.checks.some((k) => k.key === 'rolls' && k.status === 'fail'), 'and it is the ROLL check that fails')

  // Tamper 2: the seed swapped for another that produces different dice.
  const swapped = structuredClone(payload)
  swapped.fairness.serverSeed = fixtures.fairness.cases[1].serverSeed
  const caught2 = await verify.verifyMatch(swapped)
  ok(!caught2.ok, 'a swapped seed is caught')
  ok(caught2.checks.some((k) => k.key === 'commit' && k.status === 'fail'), 'and it is the COMMITMENT that fails')

  // Tamper 3: an illegal move spliced in.
  const illegal = structuredClone(payload)
  const firstMove = illegal.transcript.find((p) => p.kind === 'move')
  firstMove.move = { play: '24/1' }
  const caught3 = await verify.verifyMatch(illegal)
  ok(!caught3.ok, 'an illegal move is caught')
  ok(caught3.checks.some((k) => k.key === 'moves' && k.status === 'fail'), 'and it is the MOVE check that fails')

  // Tamper 4: a position hash rewritten to hide an edit.
  const forgedHash = structuredClone(payload)
  forgedHash.transcript[2].stateHashAfter = 'f'.repeat(64)
  const caught4 = await verify.verifyMatch(forgedHash)
  ok(!caught4.ok, 'a forged position hash is caught')
  ok(caught4.checks.some((k) => k.key === 'hashes' && k.status === 'fail'), 'and it is the HASH check that fails')

  // An unanchored match must still VERIFY, and must say so rather than passing silently.
  const unanchored = structuredClone(payload)
  unanchored.fairness.beaconBlockHash = null
  const noAnchor = await verify.verifyMatch(unanchored)
  ok(!noAnchor.ok, 'an anchored match does not verify against a missing anchor (the rolls change)')
  ok(noAnchor.checks.some((k) => k.key === 'anchor' && k.status === 'note'),
    'and the missing anchor is REPORTED, not hidden')
}

/* ═══════════════ verdict ═══════════════ */

console.log(`\n${failures === 0 ? '✓' : '✗'} ${checks - failures}/${checks} checks passed`)
if (failures > 0) {
  console.error('\nThe C# engine and the TypeScript verifier disagree. Do NOT regenerate the fixtures to')
  console.error('make this pass — the fixtures are the contract. Find out which side moved.')
  process.exit(1)
}
