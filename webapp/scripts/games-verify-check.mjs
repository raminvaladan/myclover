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

/* ═══════════════ 6b. match play — several games in one transcript ═══════════════ */
//
// The claim Phase 6 adds is that a stranger can recompute a MATCH's score, not just one game's board.
// So the transcript below carries two completed games with the boundary plies the server writes, and
// the verifier must reach the score from the positions themselves — then be caught the moment any of
// the three things it recomputes is edited.

section('verifier — a two-game match, and four ways to fake one')
{
  const matchId = 'c4a1f8b2-6d3e-4a7c-9b1f-2e5d8c0a7b34'
  const c = fixtures.fairness.cases[0]
  const inputs = {
    matchId,
    serverSeed: c.serverSeed,
    clientSeedA: c.clientSeedA,
    clientSeedB: c.clientSeedB,
    beaconBlockHash: c.beaconBlockHash,
  }

  const hashOf = async (state) => verify.sha256Hex(rules.gameCanonical(state))
  const transcript = []
  let plyNo = 0
  let rollIndex = 0
  let scoreA = 0
  let scoreB = 0

  // Game 0 opens from the match header, exactly as StartIfReadyAsync writes it.
  let state = rules.newGame('a')
  transcript.push({
    ply: plyNo++, side: 'system', kind: 'system', dice: null,
    move: { event: 'start', first: 'a', matchTo: 3 },
    stateHashAfter: await hashOf(state), serverTs: '2026-07-29T00:00:00Z',
  })

  // Play a game to its end by rolling from the real derivation until someone bears off. The dice are
  // whatever the seed gives — which is the point: nothing here is chosen.
  const playOutGame = async () => {
    while (!state.over && rollIndex < 400) {
      const dice = await verify.deriveRoll(inputs, rollIndex)
      transcript.push({
        ply: plyNo++, side: state.turn, kind: 'roll', dice,
        move: { rollIndex }, stateHashAfter: await hashOf(state), serverTs: '2026-07-29T00:00:00Z',
      })
      rollIndex++
      const chosen = rules.legalPlays(state.board, state.turn, dice)[0]
      const side = state.turn
      state = rules.play(state, dice, chosen)
      transcript.push({
        ply: plyNo++, side, kind: chosen.length === 0 ? 'pass' : 'move', dice,
        move: { play: rules.playCanonical(chosen) },
        stateHashAfter: await hashOf(state), serverTs: '2026-07-29T00:00:00Z',
      })
    }
  }

  const closeGame = async (gameIndex) => {
    const points = verify.pointsFor(state.result)
    if (state.winner === 'a') scoreA += points
    else scoreB += points
    transcript.push({
      ply: plyNo++, side: 'system', kind: 'system', dice: null,
      move: {
        event: 'game_end', gameIndex, winner: state.winner, resultKind: state.result,
        points, cube: 1, scoreA, scoreB, matchTo: 3,
      },
      stateHashAfter: await hashOf(state), serverTs: '2026-07-29T00:00:00Z',
    })
  }

  await playOutGame()
  await closeGame(0)
  const gameOneWinner = state.winner
  const gameOnePoints = verify.pointsFor(state.result)

  // The boundary: a fresh board, and the roll stream carrying straight on.
  state = rules.newGame('b')
  transcript.push({
    ply: plyNo++, side: 'system', kind: 'system', dice: null,
    move: { event: 'game_start', gameIndex: 1, first: 'b', scoreA, scoreB, matchTo: 3 },
    stateHashAfter: await hashOf(state), serverTs: '2026-07-29T00:00:00Z',
  })

  await playOutGame()
  await closeGame(1)

  const payload = {
    matchId, gameSlug: 'backgammon', status: 'finished',
    resultKind: state.result, winner: scoreA > scoreB ? 'a' : 'b',
    stakeSun: 0, network: 'tron_nile', startedAt: null, finishedAt: null,
    players: { a: null, b: null },
    matchTo: 3, scoreA, scoreB,
    fairness: {
      version: 1, commit: c.commit, clientSeedA: c.clientSeedA, clientSeedB: c.clientSeedB,
      beaconNetwork: 'tron_nile', beaconBlockNumber: 1234, beaconBlockHash: c.beaconBlockHash,
      rollIndex, serverSeed: c.serverSeed,
    },
    transcript,
  }

  const report = await verify.verifyMatch(payload)
  ok(report.ok, 'a two-game match verifies',
    report.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join('; '))
  ok(report.games.length === 2, 'both games are reported', `got ${report.games.length}`)
  ok(report.scoreA === scoreA && report.scoreB === scoreB,
    'the recomputed score equals the played one', `report=${report.scoreA}-${report.scoreB} played=${scoreA}-${scoreB}`)
  ok(report.games[0].fromBoard && report.games[1].fromBoard,
    'both games were scored from the board, not from the record')
  ok(report.games[0].winner === gameOneWinner && report.games[0].points === gameOnePoints,
    'game one is reported as it was actually played')
  ok(report.checks.some((k) => k.key === 'score' && k.status === 'pass'), 'and the score check passes')
  // The boundary must not restart the dice: every roll of game two carries on from game one's index.
  ok(report.rollsChecked === rollIndex,
    'the dice stream runs straight through the boundary', `checked ${report.rollsChecked} of ${rollIndex}`)

  // Tamper 5: the running score in a boundary ply edited.
  const fakeScore = structuredClone(payload)
  const firstEnd = fakeScore.transcript.find((p) => p.move?.event === 'game_end')
  firstEnd.move.scoreA = firstEnd.move.scoreA + 4
  const caught5 = await verify.verifyMatch(fakeScore)
  ok(!caught5.ok, 'an edited running score is caught')
  ok(caught5.checks.some((k) => k.key === 'score' && k.status === 'fail'), 'and it is the SCORE check that fails')

  // Tamper 6: a game relabelled a gammon to make it worth double.
  const fakeGammon = structuredClone(payload)
  const end2 = fakeGammon.transcript.find((p) => p.move?.event === 'game_end')
  end2.move.resultKind = end2.move.resultKind === 'gammon' ? 'backgammon' : 'gammon'
  const caught6 = await verify.verifyMatch(fakeGammon)
  ok(!caught6.ok, 'a game relabelled to be worth more is caught')
  ok(caught6.checks.some((k) => k.key === 'score' && k.status === 'fail'),
    'and the final position is what contradicts it')

  // Tamper 7: the winner of a game swapped.
  const fakeWinner = structuredClone(payload)
  const end3 = fakeWinner.transcript.find((p) => p.move?.event === 'game_end')
  end3.move.winner = end3.move.winner === 'a' ? 'b' : 'a'
  const caught7 = await verify.verifyMatch(fakeWinner)
  ok(!caught7.ok, 'a swapped game winner is caught')

  // Tamper 8: the match total on the record edited, transcript untouched.
  const fakeTotal = structuredClone(payload)
  fakeTotal.scoreA = fakeTotal.scoreA + 3
  const caught8 = await verify.verifyMatch(fakeTotal)
  ok(!caught8.ok, 'a match total that the games do not add up to is caught')
  ok(caught8.checks.some((k) => k.key === 'score' && k.status === 'fail'),
    'and it is the SCORE check that says so')

  // A single-game match must be untouched by every one of the above: no boundary plies, no score
  // check, and the same verdict it has always had.
  const singleGame = structuredClone(payload)
  delete singleGame.matchTo
  delete singleGame.scoreA
  delete singleGame.scoreB
  singleGame.transcript = singleGame.transcript.filter((p) => !p.move?.event?.startsWith('game_'))
  const asOneGame = await verify.verifyMatch(singleGame)
  ok(asOneGame.matchTo === 1, 'a record with no matchTo reads as a single game')
  ok(!asOneGame.checks.some((k) => k.key === 'score'), 'and no score check is run for it')

  /* ── the doubling cube (Phase 8) ──
   *
   * Built on top of the honest two-game match above by inserting the cube plies the server writes and
   * re-pointing the first game's multiplier. Every claim here has a C# twin in BackgammonReplayTests:
   * the two replayers are held to the same rules on purpose, and this is the half a stranger runs.
   */
  const cubed = structuredClone(payload)
  {
    // a doubles before the first roll, b takes: game one is worth double from there on.
    const at = cubed.transcript.findIndex((p) => p.kind === 'roll')
    const hashBefore = cubed.transcript[at].stateHashAfter
    cubed.transcript.splice(at, 0,
      { ply: -2, side: 'a', kind: 'double', dice: null, move: { event: 'double', from: 1, to: 2 }, stateHashAfter: hashBefore, serverTs: '2026-07-29T00:00:00Z' },
      { ply: -1, side: 'b', kind: 'take', dice: null, move: { event: 'take', cube: 2, owner: 'b' }, stateHashAfter: hashBefore, serverTs: '2026-07-29T00:00:00Z' })
    cubed.transcript.forEach((p, i) => { p.ply = i })

    const ends = cubed.transcript.filter((p) => p.move?.event === 'game_end')
    ends[0].move.cube = 2
    ends[0].move.points = verify.pointsFor(ends[0].move.resultKind) * 2
    // Everything downstream of a doubled game has to move with it: the running score in game one's
    // boundary ply, in game two's opener, in game two's close, and on the record itself.
    const gained = ends[0].move.points - verify.pointsFor(ends[0].move.resultKind)
    const bump = (m) => { if (ends[0].move.winner === 'a') m.scoreA += gained; else m.scoreB += gained }
    bump(ends[0].move)
    bump(cubed.transcript.find((p) => p.move?.event === 'game_start').move)
    bump(ends[1].move)
    bump(cubed)
  }

  const cubeReport = await verify.verifyMatch(cubed)
  ok(cubeReport.ok, 'a match with a taken double verifies',
    cubeReport.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join('; '))
  ok(cubeReport.games[0].cube === 2 && cubeReport.games[0].points === gameOnePoints * 2,
    'the doubled game is worth twice what it was', `cube=${cubeReport.games[0].cube} points=${cubeReport.games[0].points}`)
  ok(cubeReport.games[1].cube === 1, 'and the cube went back to the centre for game two')
  ok(cubeReport.checks.some((k) => k.key === 'cube' && k.status === 'pass'), 'the cube check passes')

  // Tamper 9: the multiplier inflated without the doubles to back it — the whole reason the cube is
  // recomputed rather than believed. One edited digit is one stolen match.
  const fakeCube = structuredClone(cubed)
  fakeCube.transcript.find((p) => p.move?.event === 'game_end').move.cube = 8
  const caught9 = await verify.verifyMatch(fakeCube)
  ok(!caught9.ok, 'a cube the transcript does not support is caught')
  ok(caught9.checks.some((k) => k.key === 'cube' && k.status === 'fail'), 'and it is the CUBE check that fails')

  // Tamper 10: the take deleted, leaving the double unanswered — the value must not have doubled.
  const noTake = structuredClone(cubed)
  noTake.transcript = noTake.transcript.filter((p) => p.kind !== 'take')
  const caught10 = await verify.verifyMatch(noTake)
  ok(!caught10.ok, 'a double nobody accepted does not double the points')

  // Tamper 11: the doubler answering their own double.
  const selfAnswer = structuredClone(cubed)
  selfAnswer.transcript.find((p) => p.kind === 'take').side = 'a'
  const caught11 = await verify.verifyMatch(selfAnswer)
  ok(!caught11.ok, 'answering your own double is caught')

  // And the compatibility claim: the cubeless match above reports no cube check at all.
  ok(!report.checks.some((k) => k.key === 'cube'),
    'a match nobody doubled says nothing about the cube')
}

/* ═══════════════ 6. the staked-match arithmetic (Phase 5) ═══════════════ */
//
// The money formula exists in THREE languages: public.settle_game_match (which moves the coin),
// Clover.Core.Games.StakeTerms (which the API projects), and lib/games/registry.ts (which is what a
// player reads before they agree to a stake). Nothing forces them to agree, so this does.
//
// The figures below are not invented here. They are exactly what the live-DB probe got out of
// settle_game_match and what StakeTermsTests asserts of the C# type — one set of numbers, three
// implementations held to it.

section('staked-match arithmetic')
{
  const registry = await import('../lib/games/registry.ts')

  // The probed case: 100 TRX each, 5% rake → pot 200, rake 10, winner owed 190.
  const t = registry.stakeTerms(100_000_000, 500)
  ok(t.potSun === 200_000_000, 'pot is both stakes', `got ${t.potSun}`)
  ok(t.rakeSun === 10_000_000, 'rake matches settle_game_match', `got ${t.rakeSun}`)
  ok(t.payoutSun === 190_000_000, 'payout matches settle_game_match', `got ${t.payoutSun}`)

  // ⚠️ `transferSun` is NOT exported and must not be asserted here. It was, until `9d9c232` reshaped
  // this function to subtract a display-only chain-fee reserve, and the assertion has been failing on
  // `undefined` ever since — a red gate nobody was reading. What the browser exports now is `netSun`:
  // what the winner is left HOLDING, which is the payout less that reserve. The server's own
  // Clover.Core.Games.StakeTerms.TransferSun deliberately does NOT subtract it — the reserve is a
  // display honesty, not part of the money formula — so the two are different numbers on purpose and
  // the only thing worth pinning cross-language is the relationship between them.
  ok(t.netSun === t.payoutSun - registry.NETWORK_FEE_SUN,
    'the number on screen is the payout minus the display fee reserve, and nothing else',
    `net=${t.netSun} payout=${t.payoutSun} reserve=${registry.NETWORK_FEE_SUN}`)

  // The identity the ledger rests on, across every rake the registry's CHECK constraint allows. If it
  // can fail for any of them, settle_game_match can raise mid-match on its own invariant assertion.
  let unbalanced = 0
  let displayDrift = 0
  for (let bps = 0; bps <= 2000; bps += 1) {
    for (const stake of [1, 999_999, 10_000_000, 1_000_000_000]) {
      const x = registry.stakeTerms(stake, bps)
      if (x.payoutSun + x.rakeSun !== x.potSun) unbalanced++
      // The server's TransferSun (stake − rake) plus the winner's own untouched stake IS the payout.
      // Recomputed here from exported values rather than read from a key this module no longer has.
      if (stake - x.rakeSun + stake !== x.payoutSun) displayDrift++
    }
  }
  ok(unbalanced === 0, 'payout + rake is always the whole pot', `${unbalanced} rake settings out of balance`)
  ok(displayDrift === 0, 'the server’s transfer plus the winner’s own stake is always the payout',
    `${displayDrift} cases drifted`)

  // Floor division, and which way the remainder goes: 5% of a 14-sun pot is 0.7 sun, and it stays with
  // the player. Rounding the other way would shave a sun off most matches, forever.
  const dust = registry.stakeTerms(7, 500)
  ok(dust.rakeSun === 0 && dust.payoutSun === 14, 'the rounding remainder stays with the player',
    `rake=${dust.rakeSun} payout=${dust.payoutSun}`)

  // The ladder the lobby offers must sit inside the registry's bounds — an option the server refuses is
  // a button that only ever produces a 400.
  const ladder = registry.stakeLadder({ min_stake_sun: 10_000_000, max_stake_sun: 1_000_000_000 })
  ok(ladder.length === 4 && ladder[0] === 10_000_000 && ladder[3] === 100_000_000,
    'the stake ladder is 1x/2x/5x/10x the minimum', JSON.stringify(ladder))
  const capped = registry.stakeLadder({ min_stake_sun: 10_000_000, max_stake_sun: 25_000_000 })
  ok(capped.every((s) => s <= 25_000_000), 'and it never offers a stake above the ceiling', JSON.stringify(capped))
  ok(registry.stakeLadder({ min_stake_sun: 0, max_stake_sun: 0 }).length === 0,
    'no minimum configured means no stake options at all')
}

/* ═══════════════ verdict ═══════════════ */

console.log(`\n${failures === 0 ? '✓' : '✗'} ${checks - failures}/${checks} checks passed`)
if (failures > 0) {
  console.error('\nThe C# engine and the TypeScript verifier disagree. Do NOT regenerate the fixtures to')
  console.error('make this pass — the fixtures are the contract. Find out which side moved.')
  process.exit(1)
}
