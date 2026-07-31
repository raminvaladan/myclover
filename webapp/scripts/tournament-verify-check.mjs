/**
 * MY CLOVER — cross-language check for the tournament bracket draw (Tournaments Phase 2).
 *
 *   npm run tournament:verify-check
 *
 * Holds the REAL TypeScript verifier — `lib/games/tournament-verify.ts`, imported directly, not a
 * copy — to `lib/games/tournament-fixtures.json`, the same file `TournamentDrawTests` holds the C#
 * side to.
 *
 * That is the whole point, and it is the same reason `games-verify-check.mjs` exists. The public
 * claim of this phase is that a stranger's browser recomputes the bracket our server drew. Two
 * implementations agreeing is only evidence if they were checked against the SAME bytes — a golden
 * generated per language proves each equals itself and nothing more.
 *
 * A failure here means one of:
 *   • the canonical format moved (a BREAKING change: every tournament already drawn stops
 *     verifying), or
 *   • one side changed and the other did not, which would make an honest draw look rigged.
 *
 * Neither is fixed by editing the fixtures. Bump the version and keep the old vectors.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = JSON.parse(
  readFileSync(join(here, '..', 'lib', 'games', 'tournament-fixtures.json'), 'utf8'))

const v = await import('../lib/games/tournament-verify.ts')

let failures = 0
let checks = 0

function ok(condition, what, detail = '') {
  checks++
  if (condition) return
  failures++
  console.error(`  ✗ ${what}${detail ? ` — ${detail}` : ''}`)
}

const section = (t) => console.log(`\n${t}`)

/* ═══════════════ 1. the version ═══════════════ */

section('version')
ok(v.TOURNAMENT_DRAW_VERSION === fixtures.version, 'draw version matches the fixtures',
  `ts=${v.TOURNAMENT_DRAW_VERSION} fixtures=${fixtures.version}`)

/* ═══════════════ 2. the commitment ═══════════════ */

section('commitment')
const commit = await v.commit(fixtures.serverSeed)
ok(commit === fixtures.commit, 'SHA256(server seed) matches C#', `ts=${commit} cs=${fixtures.commit}`)

/* ═══════════════ 3. the unanchored master seed ═══════════════ */

section('master seed')
// An UNANCHORED draw must carry an EMPTY block hash rather than dropping the field. If the two sides
// disagreed about the separator count this is where it would show.
const unanchored = await v.masterSeed(fixtures.tournamentId, fixtures.serverSeed, null, 'abc')
ok(unanchored === fixtures.unanchoredMaster, 'unanchored master seed matches C#',
  `ts=${unanchored} cs=${fixtures.unanchoredMaster}`)

/* ═══════════════ 4. the seeding order ═══════════════ */

section('seeding order')
for (const [size, expected] of Object.entries(fixtures.seedingOrders)) {
  const got = v.seedingOrder(Number(size))
  ok(JSON.stringify(got) === JSON.stringify(expected), `bracket ${size} seeding order`,
    `ts=${JSON.stringify(got)} cs=${JSON.stringify(expected)}`)
}

/* ═══════════════ 5. every case, end to end ═══════════════ */

for (const c of fixtures.cases) {
  section(`${c.entrants} entrants → bracket ${c.bracketSize}`)

  const field = c.seedOrder.slice().sort()   // back to the canonical (sorted) input order

  const canonical = v.entriesCanonical(fixtures.tournamentId, field)
  ok(canonical === c.entriesCanonical, 'entries canonical string is byte-identical',
    `ts=${canonical}`)

  const eh = await v.entriesHash(fixtures.tournamentId, field)
  ok(eh === c.entriesHash, 'entries hash matches C#', `ts=${eh} cs=${c.entriesHash}`)

  const master = await v.masterSeed(fixtures.tournamentId, fixtures.serverSeed, fixtures.beaconBlockHash, eh)
  ok(master === c.masterSeed, 'master seed matches C#', `ts=${master} cs=${c.masterSeed}`)

  ok(v.bracketSizeFor(c.entrants) === c.bracketSize, 'bracket size matches C#')

  // 🎯 The one that matters: the same bytes must produce the same permutation. A shuffle that walked
  // the array upward, or drew from a half-open range, would fail exactly here and nowhere else.
  const order = await v.seedField(master, field)
  ok(JSON.stringify(order) === JSON.stringify(c.seedOrder), 'the permutation matches C#',
    `ts[0..2]=${order.slice(0, 3).join(',')} cs[0..2]=${c.seedOrder.slice(0, 3).join(',')}`)

  const first = v.firstRound(order, c.bracketSize)
  const same = first.length === c.firstRound.length && first.every((p, i) =>
    p.slot === c.firstRound[i].slot
    && p.seedA === c.firstRound[i].seedA
    && p.seedB === c.firstRound[i].seedB
    && p.playerA === c.firstRound[i].playerA
    && p.playerB === c.firstRound[i].playerB
    && p.isBye === c.firstRound[i].isBye)
  ok(same, 'the first round matches C# pairing for pairing')

  const byes = first.filter((p) => p.isBye).length
  ok(byes === c.bracketSize - c.entrants, 'the bye count is bracket − field', `${byes}`)
  // The structural guarantee, re-asserted on this side: no node is ever empty.
  ok(first.every((p) => p.playerA !== null), 'no first-round node is empty')
}

/* ═══════════════ 6. the verdict function a reader actually runs ═══════════════ */

section('verifyTournamentDraw')
{
  const c = fixtures.cases.find((x) => x.entrants === 13)
  const field = c.seedOrder.slice().sort()
  const proof = {
    tournament_id: fixtures.tournamentId,
    title: 'fixture',
    status: 'running',
    fairness_version: fixtures.version,
    draw_commitment: fixtures.commit,
    server_seed: fixtures.serverSeed,
    master_seed: c.masterSeed,
    entries_hash: c.entriesHash,
    beacon_network: 'tron_nile',
    beacon_block_height: 50000000,
    beacon_block_hash: fixtures.beaconBlockHash,
    drawn_at: '2026-07-31T00:00:00Z',
    bracket_size: c.bracketSize,
    entrants: field.map((u) => ({ user_id: u, username: null, seed: c.seedOrder.indexOf(u) + 1 })),
    first_round: c.firstRound.map((p) => ({
      slot: p.slot, seed_a: p.seedA, seed_b: p.seedB,
      player_a: p.playerA, player_b: p.playerB, status: p.isBye ? 'bye' : 'pending',
    })),
  }

  const verdict = await v.verifyTournamentDraw(proof)
  ok(verdict.ok, 'an honest draw verifies green',
    verdict.checks.filter((x) => !x.ok).map((x) => `${x.key}: ${x.detail}`).join(' | '))

  // 🔬 And the mutation: a verifier that cannot go red is not a verifier. Move ONE player and the
  // bracket check must fail while the commitment check stays green — the failure has to point at
  // what actually changed.
  const tampered = structuredClone(proof)
  const tmp = tampered.first_round[0].player_a
  tampered.first_round[0].player_a = tampered.first_round[1].player_a
  tampered.first_round[1].player_a = tmp
  const bad = await v.verifyTournamentDraw(tampered)
  ok(!bad.ok, 'a tampered bracket verifies RED')
  ok(bad.checks.find((x) => x.key === 'bracket')?.ok === false, '...and it is the bracket check that fails')
  ok(bad.checks.find((x) => x.key === 'commitment')?.ok === true, '...while the commitment still holds')

  // ...and a swapped SEED must be caught too, even if the pairings happen to look plausible.
  const reseeded = structuredClone(proof)
  reseeded.entrants[0].seed = reseeded.entrants[1].seed
  const bad2 = await v.verifyTournamentDraw(reseeded)
  ok(bad2.checks.find((x) => x.key === 'seeding')?.ok === false, 'a forged seed verifies RED')
}

/* ═══════════════ 7. the bracket TOPOLOGY (Tournaments Phase 3) ═══════════════
 *
 * Everything above is about the derivation — which permutation the seed produces. This is about the
 * TREE: which node a winner advances into, and which seat of it. It is in the contract because both
 * sides now read it — the engine advances rounds with `TournamentDraw.FeedFrom`, the bracket page
 * draws the tree with `feedFrom` — and a disagreement renders an honest tournament as a broken one.
 *
 * 🩸 The drift this exists to catch is TypeScript-specific: `slot / 2` on an ODD slot is 0.5 here and
 * an integer in C#. The mirror floors it. These vectors are what notices if that ever stops.
 */

section('feedFrom — the bracket topology')
{
  ok(Array.isArray(fixtures.feeds) && fixtures.feeds.length > 0, 'the fixtures carry feed vectors')

  for (const f of fixtures.feeds ?? []) {
    const got = v.feedFrom(f.round, f.slot)
    ok(got.round === f.toRound && got.slot === f.toSlot && got.intoPlayerA === f.intoPlayerA,
      `(${f.round},${f.slot}) → (${f.toRound},${f.toSlot}) ${f.intoPlayerA ? 'A' : 'B'}`,
      `ts=(${got.round},${got.slot}) ${got.intoPlayerA ? 'A' : 'B'}`)
  }

  // The structural property, re-asserted on this side: the two feeders of one node fill DIFFERENT
  // seats, so no winner can ever silently overwrite another.
  const seats = new Set()
  let collision = false
  for (let slot = 0; slot < 32; slot++) {
    const f = v.feedFrom(1, slot)
    const key = `${f.round}:${f.slot}:${f.intoPlayerA}`
    if (seats.has(key)) collision = true
    seats.add(key)
  }
  ok(!collision && seats.size === 32, 'no two round-1 slots feed the same seat', `${seats.size} seats`)
}

console.log(`\n${failures === 0 ? '✓' : '✗'} ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
