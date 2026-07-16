/**
 * MY CLOVER — the open-source Live Glass Draw verifier.
 *
 * A dependency-free, byte-for-byte re-implementation of the backend draw engine
 * (backend-dotnet/src/Clover.Core/Draw/{DrawCrypto,ProvablyFairDraw}.cs). Given the public verification
 * bundle from GET /api/v1/lottery/:id/verify, it independently recomputes the entire outcome and proves:
 *
 *   1. commitment      = SHA256(server_seed)                                  — the seed was fixed before the draw
 *   2. participants    = SHA256(canonical(frozen line, settings, terms))     — the entry line wasn't altered,
 *                                                                              and neither were the payout terms
 *      + every stored weight = base × capped points-boost × per-user cap     — the weights are honest
 *   3. master_seed     = SHA256(server_seed | block_hash | participants_hash) — the randomness is bound to a
 *                                                                              public TRON block nobody could
 *                                                                              predict at seal time
 *   4. winners         = ProvablyFairDraw.Sample(frozen line, master_seed)   — the winners + winning numbers
 *                                                                              follow deterministically
 *
 * Checks 1, 3 and 4 are settings-independent (they only need the revealed seeds + the frozen line), so the
 * outcome is provable even if the admin retunes the knobs later; checks 2 additionally confirm the line and
 * its weights against the current settings. Everything is EXACT integer math (BigInt) + SHA-256 / HMAC-256
 * only — the same primitives the server used — so there is no floating-point drift.
 *
 * `canonical_version` (2 since 2026-07-17) says which byte string check 2 hashes. Under v1 the PAYOUT TERMS —
 * winner_count and winners_config — were committed to nothing: check 4 took winner_count straight from the
 * served bundle, so rewriting 5 prizes down to 1 produced a transcript with 1 winner, which the verifier
 * then happily reproduced and called green. v2 folds the terms into check 2, so a post-seal restatement
 * breaks the hash. Draws sealed under v1 are still verified as v1 — recomputing them as v2 would fail them
 * for a format they never used.
 *
 * These four checks prove the OUTPUT follows from the committed inputs. They cannot prove the entry set the
 * participants hash commits to was itself honest — a server could have committed to a doctored line. That is
 * what the bundle's `payments` are for: each entry names the on-chain transaction that bought its ticket, so
 * the line can be reconciled against the chain. Confirming those transactions needs a chain RPC, so it is not
 * one of the checks below; the /verify page links each one out to the block explorer instead.
 *
 * Runs in the browser and in Node (both expose Web Crypto at globalThis.crypto.subtle).
 */

// ── bundle shape (mirrors DrawShowService.GetVerifyBundleAsync) ───────────────────────────────
export interface VerifyBundleEntry {
  seq: number
  ticket_id: string
  user_id: string
  ticket_code: string | null
  points: number
  weight: string // integer as text
}
/** One on-chain purchase transaction, and how many entries it paid for. */
export interface VerifyBundlePayment {
  tx_hash: string
  network: string | null
  from_address: string | null
  amount: string // native smallest-units, as text
  ticket_count: number
}
/** Totals for all purchase transactions behind the entries (the bundle embeds only a bounded preview). */
export interface VerifyPaymentsSummary {
  total_payments: number
  total_tickets: number
  total_amount: string // native smallest-units, as text
}
export interface VerifyBundleTranscript {
  place: number
  winning_number: string
  total_weight: string
  digit_width: number
  winner_user_id: string
  winner_ticket_id: string
  winner_ticket_code: string | null
  winner_weight: string
}
export interface VerifyBundle {
  lottery_id: string
  status: string
  verifiable: boolean
  title?: string
  winner_count?: number
  drawn_at?: string | null
  commitment?: string | null
  server_seed?: string | null
  master_seed?: string | null
  participants_hash?: string | null
  beacon?: { network: string | null; block_height: number | null; block_hash: string | null }
  settings?: {
    base_weight_units: number
    boost_max_milli: number
    half_boost_points: number
    user_weight_cap_percent: number
  }
  /** Which byte format `participants_hash` was taken over. Absent ⇒ 1 (draws sealed before the payout terms
   *  were committed). See `canonicalString`. */
  canonical_version?: number
  /** The payout terms — how many places pay and what share each takes. From v2 these are INSIDE
   *  `participants_hash`, so restating them after the seal breaks check 2. */
  terms?: {
    winner_count: number
    winners_config: { place: number; percent: number }[]
  }
  entries?: VerifyBundleEntry[]
  /** Purchase-transaction totals (always) + a bounded first page (`payments`). Not part of the cryptographic
   *  checks below — they prove the OUTPUT wasn't steered; these let a reader reconcile the INPUT set against
   *  the chain. When `payments_truncated`, the rest is paged from GET /lottery/:id/payments. */
  payments_summary?: VerifyPaymentsSummary
  payments?: VerifyBundlePayment[]
  payments_truncated?: boolean
  transcript?: VerifyBundleTranscript[]
}

interface Settings {
  baseWeightUnits: bigint
  boostMaxMilli: number
  halfBoost: number
  capPercent: number
}
/** The payout terms committed at seal (v2+). == Clover.Core.Draw.DrawTerms. */
interface Terms {
  winnerCount: number
  winnersConfig: { place: number; percent: number }[]
}
interface Entry {
  seq: number
  ticketId: string
  ticketCode: string
  userId: string
  points: number
  weight: bigint
}
interface LineItem {
  seq: number
  ticketId: string
  ticketCode: string
  userId: string
  points: number
  weight: bigint
}
export interface RecomputedWinner {
  place: number
  ticketCode: string
  winningNumber: string
  totalAtPlace: string
  digitWidth: number
  matches: boolean
}
export type CheckId = 'commitment' | 'participantsHash' | 'weights' | 'masterSeed' | 'winners'
export interface VerifyCheck {
  id: CheckId
  ok: boolean
  expected?: string
  actual?: string
  info?: Record<string, number>
}
export interface VerifyReport {
  ok: boolean
  verifiable: boolean
  checks: VerifyCheck[]
  winners: RecomputedWinner[]
}

// ── crypto primitives (DrawCrypto.cs) ─────────────────────────────────────────────────────────

function toHex(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

/** UTF-8 bytes in a fresh ArrayBuffer-backed view (inferred Uint8Array<ArrayBuffer>) so it satisfies
 *  Web Crypto's BufferSource parameter under TS 5.7+ typed-array generics. */
function utf8Bytes(s: string) {
  return new Uint8Array(new TextEncoder().encode(s))
}

/** SHA256 of the UTF-8 bytes of `input`, lowercase hex. == DrawCrypto.Sha256Hex. */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', utf8Bytes(input))
  return toHex(new Uint8Array(buf))
}

async function hmacSha256(keyBytes: BufferSource, msg: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, utf8Bytes(msg))
  return new Uint8Array(sig)
}

/**
 * A deterministic, near-uniform integer in [0, bound) — == DrawCrypto.UniformBelow. HMAC-SHA256 counter
 * stream keyed by the UTF-8 bytes of the master-seed hex, reads byteLen(bound)+8 bytes big-endian, mod bound.
 */
export async function uniformBelow(masterSeedHex: string, label: string, bound: bigint): Promise<bigint> {
  if (bound <= 0n) throw new Error('bound must be positive')
  const key = utf8Bytes(masterSeedHex)
  const byteCount = Math.max(1, Math.ceil(bound.toString(2).length / 8)) // == BigInteger.GetByteCount(isUnsigned:true)
  const need = byteCount + 8
  const bytes = new Uint8Array(need)
  let filled = 0
  let counter = 0
  while (filled < need) {
    const block = await hmacSha256(key, `${label}:${counter}`)
    const take = Math.min(block.length, need - filled)
    bytes.set(block.subarray(0, take), filled)
    filled += take
    counter++
  }
  let candidate = 0n
  for (const b of bytes) candidate = (candidate << 8n) | BigInt(b)
  return candidate % bound
}

// ── weighting + sampling (ProvablyFairDraw.cs) ────────────────────────────────────────────────

/** base × boost, boost saturating from 1× (0 pts) toward boostMaxMilli/1000 (∞). == ProvablyFairDraw.TicketWeight. */
export function ticketWeight(points: number, s: Settings): bigint {
  const p = BigInt(Math.max(Math.trunc(points), 0))
  const boostMilli = 1000n + ((BigInt(s.boostMaxMilli) - 1000n) * p) / (p + BigInt(s.halfBoost))
  return (s.baseWeightUnits * boostMilli) / 1000n
}

function setEquals(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const x of a) if (!b.has(x)) return false
  return true
}

/** Water-filling per-user cap (auto-relaxing). == ProvablyFairDraw.ApplyUserCap. */
function applyUserCap(ordered: Entry[], tw: bigint[], s: Settings): bigint[] {
  const n = ordered.length
  const final: bigint[] = new Array(n)

  const userTickets = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    let list = userTickets.get(ordered[i].userId)
    if (!list) userTickets.set(ordered[i].userId, (list = []))
    list.push(i)
  }

  const c = s.capPercent
  if (c <= 0 || userTickets.size * c < 100) {
    for (let i = 0; i < n; i++) final[i] = tw[i]
    return final
  }

  const userWeight = new Map<string, bigint>()
  for (const [u, idxs] of userTickets) {
    let sum = 0n
    for (const i of idxs) sum += tw[i]
    userWeight.set(u, sum)
  }

  let capped = new Set<string>()
  let capVal = 0n
  for (let iter = 0; iter <= userTickets.size + 1; iter++) {
    let uncappedSum = 0n
    for (const [u, w] of userWeight) if (!capped.has(u)) uncappedSum += w
    const denom = 100 - capped.size * c
    if (denom <= 0) {
      capped = new Set()
      break
    }
    const finalTotal = (uncappedSum * 100n) / BigInt(denom)
    capVal = (BigInt(c) * finalTotal) / 100n
    if (capVal <= 0n) {
      capped = new Set()
      break
    }
    const next = new Set<string>()
    for (const [u, w] of userWeight) if (w > capVal) next.add(u)
    if (setEquals(next, capped)) {
      capped = next
      break
    }
    capped = next
  }

  if (capped.size === 0) {
    for (let i = 0; i < n; i++) final[i] = tw[i]
    return final
  }

  for (const [u, idxs] of userTickets) {
    if (capped.has(u)) {
      const uw = userWeight.get(u) as bigint
      let assigned = 0n
      for (const i of idxs) {
        final[i] = (capVal * tw[i]) / uw
        assigned += final[i]
      }
      final[idxs[0]] += capVal - assigned
    } else {
      for (const i of idxs) final[i] = tw[i]
    }
  }
  return final
}

/** Canonical, order-independent entry ordering. == ProvablyFairDraw.Order (Ordinal string compare). */
function orderEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const ca = a.ticketCode ?? ''
    const cb = b.ticketCode ?? ''
    if (ca < cb) return -1
    if (ca > cb) return 1
    if (a.ticketId < b.ticketId) return -1
    if (a.ticketId > b.ticketId) return 1
    return 0
  })
}

/** == ProvablyFairDraw.Canonical — the exact string that gets SHA-256'd into participants_hash. */
/** `winnerCount=2|winnersConfig=1:70,2:30` — place-ordered pairs. == DrawTerms.Canonical. Both numbers are
 *  integers in the column (step 2 rounds and validates them), so there are no formatting rules to drift on. */
function canonicalTerms(t: Terms): string {
  const pairs = [...t.winnersConfig]
    .sort((a, b) => a.place - b.place || a.percent - b.percent)
    .map(w => `${w.place}:${w.percent}`)
  return `winnerCount=${t.winnerCount}|winnersConfig=${pairs.join(',')}`
}

/**
 * The exact byte string the participants hash is taken over. == ProvablyFairDraw.Canonical, and the two
 * MUST agree byte-for-byte — that agreement is the whole contract, so neither side may be edited alone.
 *
 * v1 → `v1|base=…|boostMaxMilli=…|halfBoost=…|capPercent=…`
 * v2 → the same, plus `|winnerCount=…|winnersConfig=1:70,2:30`
 *
 * v1 is still here because draws sealed before 2026-07-17 committed to that text; recomputing them as v2
 * would fail them for a format they never used. New draws are always v2.
 */
function canonical(ordered: Entry[], s: Settings, terms: Terms | null, version: number): string {
  let str = `v${version}|base=${s.baseWeightUnits}|boostMaxMilli=${s.boostMaxMilli}|halfBoost=${s.halfBoost}|capPercent=${s.capPercent}`
  if (version >= 2) {
    if (!terms) throw new Error('canonical v2 commits to the payout terms, but none were supplied')
    str += `|${canonicalTerms(terms)}`
  }
  for (const e of ordered) str += `\n${e.ticketCode ?? ''}|${e.userId}|${e.points}`
  return str
}

function decimalDigits(v: bigint): number {
  return v <= 0n ? 1 : v.toString().length
}

/** Freeze the weighted line + participants hash. == ProvablyFairDraw.ComputeLine.
 *  `terms` is hashed in (v2+) but touches no weight — the payout split has no bearing on who wins. */
export async function computeLine(
  entries: Entry[], s: Settings, terms: Terms | null = null, version = 1,
): Promise<{ line: LineItem[]; participantsHash: string; totalWeight: bigint }> {
  const ordered = orderEntries(entries)
  const participantsHash = await sha256Hex(canonical(ordered, s, terms, version))
  const tw = ordered.map(e => ticketWeight(e.points, s))
  const finalW = applyUserCap(ordered, tw, s)
  let total = 0n
  const line: LineItem[] = ordered.map((e, i) => {
    total += finalW[i]
    return { seq: i, ticketId: e.ticketId, ticketCode: e.ticketCode, userId: e.userId, points: e.points, weight: finalW[i] }
  })
  return { line, participantsHash, totalWeight: total }
}

interface SampledWinner {
  place: number
  userId: string
  ticketId: string
  ticketCode: string
  weight: bigint
  winningNumber: bigint
  totalAtPlace: bigint
  digitWidth: number
}

/** Sequential weighted sampling without replacement (one user wins ≤ one place). == ProvablyFairDraw.Sample. */
export async function sample(line: LineItem[], winnerCount: number, masterSeedHex: string): Promise<SampledWinner[]> {
  const n = line.length
  const removed = new Array<boolean>(n).fill(false)
  const wanted = Math.max(0, winnerCount)
  const winners: SampledWinner[] = []

  for (let place = 1; place <= wanted; place++) {
    let total = 0n
    for (let i = 0; i < n; i++) if (!removed[i]) total += line[i].weight
    if (total <= 0n) break

    const r = await uniformBelow(masterSeedHex, `place:${place}`, total)

    let hit = -1
    let acc = 0n
    for (let i = 0; i < n; i++) {
      if (removed[i]) continue
      acc += line[i].weight
      if (r < acc) {
        hit = i
        break
      }
    }
    if (hit < 0) break

    const e = line[hit]
    winners.push({
      place,
      userId: e.userId,
      ticketId: e.ticketId,
      ticketCode: e.ticketCode,
      weight: e.weight,
      winningNumber: r,
      totalAtPlace: total,
      digitWidth: decimalDigits(total - 1n),
    })
    for (let i = 0; i < n; i++) if (line[i].userId === e.userId) removed[i] = true
  }
  return winners
}

// ── the end-to-end check ──────────────────────────────────────────────────────────────────────

function eqHex(a?: string | null, b?: string | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase()
}

export async function verifyDraw(bundle: VerifyBundle): Promise<VerifyReport> {
  if (!bundle?.verifiable || !bundle.settings || !bundle.entries || !bundle.transcript || !bundle.beacon) {
    return { ok: false, verifiable: false, checks: [], winners: [] }
  }

  const s: Settings = {
    baseWeightUnits: BigInt(bundle.settings.base_weight_units),
    boostMaxMilli: bundle.settings.boost_max_milli,
    halfBoost: bundle.settings.half_boost_points,
    capPercent: bundle.settings.user_weight_cap_percent,
  }
  const entries: Entry[] = bundle.entries.map(e => ({
    seq: e.seq,
    ticketId: e.ticket_id,
    ticketCode: e.ticket_code ?? '',
    userId: e.user_id,
    points: e.points,
    weight: BigInt(e.weight),
  }))

  // Which canonical this draw was sealed under. Absent ⇒ 1: it predates the marker, so v1 is what it is —
  // not a lenient default. The terms come from the CURRENT row, never from a snapshot, which is the point:
  // under v2 they are inside participants_hash, so a post-seal restatement fails check 2 instead of hiding.
  const version = bundle.canonical_version ?? 1
  const terms: Terms | null = bundle.terms
    ? { winnerCount: bundle.terms.winner_count, winnersConfig: bundle.terms.winners_config ?? [] }
    : null

  const checks: VerifyCheck[] = []

  // 1) commitment = SHA256(server_seed)
  const commitCalc = await sha256Hex(bundle.server_seed ?? '')
  checks.push({ id: 'commitment', ok: eqHex(commitCalc, bundle.commitment), expected: bundle.commitment ?? '', actual: commitCalc })

  // 2a) participants_hash = SHA256(canonical(line, settings, terms))
  const { line: recLine, participantsHash: phCalc } = await computeLine(entries, s, terms, version)
  checks.push({ id: 'participantsHash', ok: eqHex(phCalc, bundle.participants_hash), expected: bundle.participants_hash ?? '', actual: phCalc })

  // 2b) every recomputed weight matches the stored frozen weight
  const storedByTid = new Map(entries.map(e => [e.ticketId, e.weight]))
  let weightMismatches = 0
  for (const t of recLine) if (storedByTid.get(t.ticketId) !== t.weight) weightMismatches++
  checks.push({ id: 'weights', ok: weightMismatches === 0, info: { entries: entries.length, mismatches: weightMismatches } })

  // 3) master_seed = SHA256(server_seed | block_hash | participants_hash)
  const msCalc = await sha256Hex(`${bundle.server_seed ?? ''}|${bundle.beacon.block_hash ?? ''}|${bundle.participants_hash ?? ''}`)
  checks.push({ id: 'masterSeed', ok: eqHex(msCalc, bundle.master_seed), expected: bundle.master_seed ?? '', actual: msCalc })

  // 4) winners = Sample(frozen line in seq order, winner_count, master_seed) → must match the transcript
  const storedLine: LineItem[] = [...entries]
    .sort((a, b) => a.seq - b.seq)
    .map(e => ({ seq: e.seq, ticketId: e.ticketId, ticketCode: e.ticketCode, userId: e.userId, points: e.points, weight: e.weight }))
  const recWinners = await sample(storedLine, bundle.winner_count ?? 0, bundle.master_seed ?? '')
  const transcript = [...bundle.transcript].sort((a, b) => a.place - b.place)

  const winners: RecomputedWinner[] = []
  let winnerMismatches = 0
  const maxLen = Math.max(recWinners.length, transcript.length)
  for (let i = 0; i < maxLen; i++) {
    const rec = recWinners[i]
    const exp = transcript[i]
    const matches =
      !!rec &&
      !!exp &&
      rec.place === exp.place &&
      rec.ticketId === exp.winner_ticket_id &&
      rec.userId === exp.winner_user_id &&
      rec.winningNumber === BigInt(exp.winning_number) &&
      rec.totalAtPlace === BigInt(exp.total_weight) &&
      rec.digitWidth === exp.digit_width &&
      rec.weight === BigInt(exp.winner_weight)
    if (!matches) winnerMismatches++
    if (rec) {
      winners.push({
        place: rec.place,
        ticketCode: rec.ticketCode,
        winningNumber: rec.winningNumber.toString().padStart(rec.digitWidth, '0'),
        totalAtPlace: rec.totalAtPlace.toString(),
        digitWidth: rec.digitWidth,
        matches,
      })
    }
  }
  checks.push({ id: 'winners', ok: winnerMismatches === 0 && recWinners.length === transcript.length, info: { count: transcript.length, mismatches: winnerMismatches } })

  return { ok: checks.every(c => c.ok), verifiable: true, checks, winners }
}
