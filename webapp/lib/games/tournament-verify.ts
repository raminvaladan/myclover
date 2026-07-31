/**
 * The provably-fair bracket draw, re-implemented so a stranger can recompute it. Tournaments Phase 2.
 *
 * 🚨 **This file is a MIRROR of `Clover.Core/Games/TournamentDraw.cs` and must stay byte-identical in
 * what it derives.** Not "equivalent" — identical: the same canonical strings, the same separators,
 * the same lowercase, the same shuffle direction, the same rejection bound. A derivation that two
 * languages compute differently proves nothing, which is the whole reason this file exists at all.
 * `TournamentDrawTests` pins golden vectors on the C# side and this file is checked against them.
 *
 * The same discipline `lib/draw-verify.ts` and `lib/games/backgammon-verify.ts` already carry.
 *
 * Uses WebCrypto (`crypto.subtle`), available in the browser and in Node 18+. No dependencies —
 * a verifier a reader has to install something to run is a verifier nobody runs.
 */

/** Bumped only for a change that alters the derived bracket. Must match `TournamentDraw.Version`. */
export const TOURNAMENT_DRAW_VERSION = 1

const enc = new TextEncoder()

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(input)))
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
}

/** SHA256(server_seed) — the commitment published at registration close. */
export const commit = sha256Hex

/* ═════════════════════════════ the field, committed ═════════════════════════════ */

/**
 * `tnm-entries|v1|{tournamentId}|n={count}|{id},{id},…`
 *
 * Ids are lowercased and sorted so the hash commits to the SET of entrants, not to the order a query
 * returned them in. The sort is a plain `Array.sort()`, which compares UTF-16 code units — the same
 * order C#'s `StringComparer.Ordinal` gives, which is exactly why the ids are lowercased first.
 */
export function entriesCanonical(tournamentId: string, userIds: string[]): string {
  const ids = userIds
    .map((u) => (u || '').trim().toLowerCase())
    .filter((u) => u.length > 0)
    .sort()
  return `tnm-entries|v${TOURNAMENT_DRAW_VERSION}|${tournamentId.toLowerCase()}|n=${ids.length}|${ids.join(',')}`
}

export const entriesHash = (tournamentId: string, userIds: string[]): Promise<string> =>
  sha256Hex(entriesCanonical(tournamentId, userIds))

/* ═════════════════════════════ the master seed ═════════════════════════════ */

/**
 * `SHA256(tnm-master|v1|{tournamentId}|{serverSeed}|{blockHash}|{entriesHash})`.
 *
 * An UNANCHORED draw carries an EMPTY block hash rather than omitting the field — the separator count
 * must not depend on whether the beacon was reachable.
 */
export function masterSeedInput(
  tournamentId: string, serverSeed: string, beaconBlockHash: string | null, entriesHashHex: string,
): string {
  return `tnm-master|v${TOURNAMENT_DRAW_VERSION}|${tournamentId.toLowerCase()}|${serverSeed.toLowerCase()}|${(beaconBlockHash || '').toLowerCase()}|${entriesHashHex.toLowerCase()}`
}

export const masterSeed = (
  tournamentId: string, serverSeed: string, beaconBlockHash: string | null, entriesHashHex: string,
): Promise<string> =>
  sha256Hex(masterSeedInput(tournamentId, serverSeed, beaconBlockHash, entriesHashHex))

export const shuffleMessage = (master: string, counter: number): string =>
  `tnm-shuffle|v${TOURNAMENT_DRAW_VERSION}|${master.toLowerCase()}|${counter}`

/* ═════════════════════════════ the permutation ═════════════════════════════ */

/**
 * Fisher–Yates over the master seed's HMAC byte stream. `orderedUserIds` must already be in the same
 * sorted order `entriesCanonical` commits to, or two verifiers shuffle different lists and disagree.
 *
 * Returns the ids in SEED order: index 0 is seed 1.
 *
 * The loop walks DOWN and draws from `[0, i]` inclusive. Both are part of the specification, not
 * taste: an upward loop, or a half-open bound, produces a different permutation from the same bytes.
 */
export async function seedField(master: string, orderedUserIds: string[]): Promise<string[]> {
  const a = [...orderedUserIds]
  if (a.length < 2) return a

  const stream = byteStream(master)

  for (let i = a.length - 1; i > 0; i--) {
    const j = await stream.nextBelow(i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * The HMAC counter stream and the unbiased index draw over it.
 *
 * `value % bound` is very slightly biased whenever `bound` does not divide 2³², and on a surface whose
 * whole claim is that the arithmetic is checkable, "too small to notice" is the wrong answer — it has
 * to be absent. Four-byte big-endian draws, with everything at or above the largest multiple of
 * `bound` discarded.
 *
 * 2³² is exactly representable as a JS number, so plain arithmetic is safe here — no BigInt needed,
 * and `>>> 0` keeps the assembled word unsigned.
 */
function byteStream(master: string) {
  // `Uint8Array<ArrayBufferLike>` (what `crypto.subtle` hands back) is not assignable to the
  // `Uint8Array<ArrayBuffer>` a `new Uint8Array(0)` literal infers under this TS lib, so the empty
  // sentinel is typed loosely rather than the HMAC result being cast — a cast here would silence a
  // real mismatch if the stream's element type ever changed.
  let block: Uint8Array<ArrayBufferLike> = new Uint8Array(0)
  let pos = 0
  let counter = 0
  let keyBytes: Uint8Array | null = null

  async function nextByte(): Promise<number> {
    if (pos >= block.length) {
      keyBytes ??= enc.encode(master)
      block = await hmacSha256(keyBytes, shuffleMessage(master, counter++))
      pos = 0
    }
    return block[pos++]
  }

  return {
    async nextBelow(bound: number): Promise<number> {
      if (bound <= 1) return 0
      const limit = 0xFFFFFFFF - (0x100000000 % bound)
      for (;;) {
        const v = (((await nextByte()) * 0x1000000)
          + ((await nextByte()) * 0x10000)
          + ((await nextByte()) * 0x100)
          + (await nextByte())) >>> 0
        if (v <= limit) return v % bound
      }
    },
  }
}

/* ═════════════════════════════ the bracket ═════════════════════════════ */

/**
 * The bracket a field of this size plays: the SMALLEST power of two ≥ entries, so nobody who entered
 * is turned away. Never the largest ≤ entries — that variant refuses people who already registered.
 */
export function bracketSizeFor(entries: number): number {
  let b = 1
  while (b < entries) b *= 2
  return Math.max(2, b)
}

/**
 * The classic single-elimination seeding order: position `p` holds seed `result[p]`, and round-1 node
 * `j` pairs positions `2j` and `2j+1`. For 8: `[1,8,4,5,2,7,3,6]`.
 *
 * This is also what places the byes: seeds above the field size do not exist, so their nodes become
 * byes — and because this order spreads the top seeds across the bracket, the byes spread with them.
 */
export function seedingOrder(size: number): number[] {
  let order = [1]
  for (let n = 1; n < size; n *= 2) {
    const next: number[] = []
    for (const s of order) {
      next.push(s)
      next.push(n * 2 + 1 - s)
    }
    order = next
  }
  return order
}

export interface Pairing {
  slot: number
  seedA: number
  seedB: number
  playerA: string | null
  playerB: string | null
  isBye: boolean
}

/**
 * The first round, as pairings. A node whose second seed is above the field size is a BYE.
 *
 * ⚠️ What is and is not guaranteed: byes are always fewer than the round-1 slots, so **no node is ever
 * empty**. Two byes CAN meet in round 2 when the field is small relative to the bracket (11 players in
 * a 16 bracket gives seeds 4 and 5 byes into the same round-2 slot) — that is ordinary in every real
 * tournament. The Phase 0b migration claimed otherwise; it was wrong, and this is the correction.
 */
export function firstRound(seedOrder: string[], bracketSize: number): Pairing[] {
  const order = seedingOrder(bracketSize)
  const n = seedOrder.length
  const out: Pairing[] = []

  for (let j = 0; j < bracketSize / 2; j++) {
    const seedA = order[j * 2]
    const seedB = order[j * 2 + 1]
    const playerA = seedA <= n ? seedOrder[seedA - 1] : null
    const playerB = seedB <= n ? seedOrder[seedB - 1] : null
    out.push({ slot: j, seedA, seedB, playerA, playerB, isBye: playerB === null })
  }
  return out
}

export const roundsFor = (bracketSize: number): number => {
  let r = 0
  for (let n = bracketSize; n > 1; n /= 2) r++
  return r
}

/** Where one node's winner is written: the node it feeds, and which seat of it. */
export interface Feed {
  round: number
  slot: number
  intoPlayerA: boolean
}

/**
 * Where a node's winner goes: node `(r, s)` feeds `(r+1, s/2)`, and an **even** slot lands in that
 * node's `player_a` while an **odd** slot lands in `player_b`.
 *
 * 🔒 The mirror of `TournamentDraw.FeedFrom`. Bracket topology, not derivation — but the bracket page
 * draws the tree from this rule and the engine advances rounds by it, so a disagreement here renders
 * an honest tournament as a broken one.
 */
export function feedFrom(round: number, slot: number): Feed {
  return { round: round + 1, slot: Math.floor(slot / 2), intoPlayerA: slot % 2 === 0 }
}

/* ═════════════════════════════ the whole check, in one call ═════════════════════════════ */

/** What the verify endpoint publishes once a tournament has been drawn. */
export interface TournamentDrawProof {
  tournament_id: string
  title: string
  status: string
  fairness_version: number | null
  draw_commitment: string | null
  /** Revealed only once the draw has run. Null before that, by design. */
  server_seed: string | null
  master_seed: string | null
  entries_hash: string | null
  beacon_network: string | null
  beacon_block_height: number | null
  beacon_block_hash: string | null
  drawn_at: string | null
  bracket_size: number | null
  /** The field as it was committed, and the seed each entrant was given by the draw. */
  entrants: { user_id: string; username: string | null; seed: number | null }[]
  /** The bracket the server actually wrote, for comparison against the recomputed one. */
  first_round: { slot: number; seed_a: number; seed_b: number; player_a: string | null; player_b: string | null; status: string }[]
}

export interface VerifyCheck {
  key: string
  ok: boolean
  detail: string
}

export interface TournamentVerdict {
  checks: VerifyCheck[]
  /** True only when every check passed. A missing input makes its check fail, never skip. */
  ok: boolean
  recomputed: Pairing[] | null
}

/**
 * Recompute the whole draw from the published proof and say, check by check, whether it holds.
 *
 * Every step is reported even when an earlier one failed, because "the commitment is broken" and
 * "the commitment is broken AND the bracket does not match" are different amounts of evidence and a
 * reader is entitled to both. A check whose input is missing FAILS rather than being skipped — a
 * verifier that quietly drops a step it could not run is worse than one that says it could not run it.
 */
export async function verifyTournamentDraw(p: TournamentDrawProof): Promise<TournamentVerdict> {
  const checks: VerifyCheck[] = []
  const add = (key: string, ok: boolean, detail: string) => checks.push({ key, ok, detail })

  // 1. the commitment
  const seedRevealed = !!p.server_seed
  if (!seedRevealed || !p.draw_commitment) {
    add('commitment', false, !p.draw_commitment
      ? 'No commitment was published for this tournament.'
      : 'The seed has not been revealed yet — the draw has not run.')
  } else {
    const c = await commit(p.server_seed!)
    add('commitment', c === p.draw_commitment.toLowerCase(),
      `SHA256(server seed) = ${c}, published commitment = ${p.draw_commitment.toLowerCase()}`)
  }

  // 2. the field, exactly as committed
  const ids = p.entrants.map((e) => e.user_id)
  const eh = await entriesHash(p.tournament_id, ids)
  add('entries', !!p.entries_hash && eh === p.entries_hash.toLowerCase(),
    p.entries_hash
      ? `${ids.length} entrants hash to ${eh}; committed ${p.entries_hash.toLowerCase()}`
      : 'No entries hash was committed.')

  // 3. the anchor
  add('beacon', !!p.beacon_block_hash,
    p.beacon_block_hash
      ? `Anchored to ${p.beacon_network} block #${p.beacon_block_height} (${p.beacon_block_hash}) — a height chosen before that block existed.`
      : 'This draw ran UNANCHORED: the chain beacon was unreachable. The commitment still holds, but nothing external pins the timing.')

  if (!seedRevealed) return { checks, ok: false, recomputed: null }

  // 4. the master seed
  const ms = await masterSeed(p.tournament_id, p.server_seed!, p.beacon_block_hash, p.entries_hash || eh)
  add('master', !!p.master_seed && ms === p.master_seed.toLowerCase(),
    p.master_seed ? `Recomputed ${ms}; published ${p.master_seed.toLowerCase()}` : `Recomputed ${ms}; none published.`)

  // 5. the bracket itself — the check everything else is in service of
  const sorted = [...ids].map((u) => u.toLowerCase()).sort()
  const seedOrder = await seedField(ms, sorted)
  const size = p.bracket_size ?? bracketSizeFor(seedOrder.length)
  const recomputed = firstRound(seedOrder, size)

  // Every entrant's published seed must be the one the permutation gives them.
  const seedOf = new Map(seedOrder.map((u, i) => [u, i + 1]))
  const wrong = p.entrants.filter((e) => seedOf.get(e.user_id.toLowerCase()) !== e.seed)
  add('seeding', wrong.length === 0,
    wrong.length === 0
      ? `All ${p.entrants.length} seeds match the permutation derived from the master seed.`
      : `${wrong.length} entrant(s) hold a seed the draw did not give them.`)

  // ...and the bracket the server wrote must be the bracket the arithmetic produces.
  const server = [...p.first_round].sort((a, b) => a.slot - b.slot)
  const mismatch = recomputed.length !== server.length || recomputed.some((r, i) =>
    (r.playerA?.toLowerCase() ?? null) !== (server[i].player_a?.toLowerCase() ?? null)
    || (r.playerB?.toLowerCase() ?? null) !== (server[i].player_b?.toLowerCase() ?? null))
  add('bracket', !mismatch,
    mismatch
      ? 'The first round on record does not match the one recomputed from the seed.'
      : `All ${recomputed.length} first-round pairings match, including ${recomputed.filter((r) => r.isBye).length} bye(s).`)

  return { checks, ok: checks.every((c) => c.ok), recomputed }
}
