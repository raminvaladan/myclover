import { createAdminClient } from '@/lib/supabase/admin'
import { toUnit } from '@/lib/admin/users'

/**
 * MY CLOVER — Live Glass Draw admin control room data layer (Phase 6). SERVER-ONLY (service-role).
 *
 * Read-only. Mirrors the finance / lottery admin data layers: the monitor + audit views read straight
 * from Supabase with the service-role client (which bypasses the entry table's RLS by design — the whole
 * point of a provably-fair draw is full transparency). The WRITE surface (force-reveal / retry-payouts /
 * knob edits) goes through the capability gate + the .NET engine (see draw-actions.ts / registry.ts).
 *
 * Native amounts are stored in smallest units (1 coin = 1e6 for TRON-family); `toUnit` → whole coins.
 */

const oneOf = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
const nameOf = (u: any): string => oneOf(u)?.display_name || oneOf(u)?.username || '—'

export type DrawStatus = 'sealed' | 'drawing' | 'completed' | 'cancelled'

export interface DrawRow {
  id: string
  title: string
  status: DrawStatus
  creator: string
  winnerCount: number
  participants: number
  drawScheduledAt: string | null
  sealedAt: string | null
  drawnAt: string | null
  beaconNetwork: string | null
  beaconBlockHeight: number | null
  beaconRevealed: boolean       // the committed beacon block's hash is now known
  pendingClaims: number
}

export interface ListDrawsResult {
  live: DrawRow[]                // sealed + drawing — the in-flight shows, soonest first
  recent: DrawRow[]             // recently completed / cancelled-after-seal, newest first
  counts: { sealed: number; drawing: number; pendingPayouts: number }
}

const LIST_COLS =
  'id, title, status, winner_count, tickets_sold, draw_scheduled_at, sealed_at, drawn_at, ' +
  'beacon_network, beacon_block_height, beacon_block_hash, creator:users!lotteries_creator_id_fkey(username, display_name)'

function toDrawRow(l: any, pending: Map<string, number>): DrawRow {
  return {
    id: l.id,
    title: l.title || 'Untitled',
    status: l.status,
    creator: nameOf(l.creator),
    winnerCount: Number(l.winner_count || 0),
    participants: Number(l.tickets_sold || 0),
    drawScheduledAt: l.draw_scheduled_at,
    sealedAt: l.sealed_at,
    drawnAt: l.drawn_at,
    beaconNetwork: l.beacon_network,
    beaconBlockHeight: l.beacon_block_height != null ? Number(l.beacon_block_height) : null,
    beaconRevealed: !!l.beacon_block_hash,
    pendingClaims: pending.get(l.id) || 0,
  }
}

export async function listDraws(): Promise<ListDrawsResult> {
  const db = createAdminClient()

  const [liveR, recentR, pendingR] = await Promise.all([
    db.from('lotteries').select(LIST_COLS).in('status', ['sealed', 'drawing']).order('draw_scheduled_at', { ascending: true }),
    // Draws that went through the seal lifecycle (sealed_at set) and are now finished — newest first.
    db.from('lotteries').select(LIST_COLS).in('status', ['completed', 'cancelled']).not('sealed_at', 'is', null).order('sealed_at', { ascending: false }).limit(40),
    db.from('prize_claims').select('lottery_id').eq('status', 'pending'),
  ])

  const pending = new Map<string, number>()
  for (const c of (pendingR.data || []) as { lottery_id: string }[]) pending.set(c.lottery_id, (pending.get(c.lottery_id) || 0) + 1)

  const live = ((liveR.data || []) as any[]).map((l) => toDrawRow(l, pending))
  const recent = ((recentR.data || []) as any[]).map((l) => toDrawRow(l, pending))

  return {
    live,
    recent,
    counts: {
      sealed: live.filter((d) => d.status === 'sealed').length,
      drawing: live.filter((d) => d.status === 'drawing').length,
      pendingPayouts: Array.from(pending.values()).reduce((s, n) => s + n, 0),
    },
  }
}

/* ─────────────────────────── detail (audit) ─────────────────────────── */

export interface DrawSettingsResolved {
  pointsBoostMax: number
  pointsHalfBoost: number
  userWeightCapPercent: number
  countdownSeconds: number
  fromSnapshot: boolean         // pinned at seal (true) vs the live settings (pre-Phase-6 draws)
}

export interface TranscriptRow {
  place: number
  winningNumber: string
  totalWeight: string
  digitWidth: number
  winner: string
  winnerTicketCode: string | null
  winnerWeight: string
}

export interface DrawEventRow { seq: number; type: string; at: string; payload: any }

export interface DrawDetail {
  id: string
  title: string
  status: DrawStatus | string
  creator: string
  creatorId: string
  network: string | null
  winnerCount: number
  participants: number          // exact frozen-line size (draw entries)
  ticketsSold: number
  // lifecycle timestamps
  sealedAt: string | null
  drawScheduledAt: string | null
  drawnAt: string | null
  // provably-fair inputs
  commitment: string | null
  participantsHash: string | null
  serverSeed: string | null     // revealed only once completed
  masterSeed: string | null
  beacon: { network: string | null; blockHeight: number | null; blockHash: string | null }
  settings: DrawSettingsResolved | null
  // outcome + money
  transcript: TranscriptRow[]
  events: DrawEventRow[]
  // paid = confirmed on-chain; sending = broadcast, awaiting the reconciler's verdict. Not the same thing.
  winners: { userId: string; name: string; place: number; prizeNative: number; percent: number; paid: boolean; sending: boolean; txHash: string | null }[]
  pendingClaims: { id: string; userId: string; user: string; amountNative: number; status: string }[]
  walletAddress: string | null
}

function resolveSettings(snapshot: any, live: any): DrawSettingsResolved | null {
  const src = snapshot && typeof snapshot === 'object' ? snapshot : live && typeof live === 'object' ? live : null
  if (!src) return null
  return {
    pointsBoostMax: Number(src.points_boost_max ?? 2),
    pointsHalfBoost: Number(src.points_half_boost ?? 200),
    userWeightCapPercent: Number(src.user_weight_cap_percent ?? 10),
    countdownSeconds: Number(src.countdown_seconds ?? 300),
    fromSnapshot: !!(snapshot && typeof snapshot === 'object'),
  }
}

export async function getDrawDetail(id: string): Promise<DrawDetail | null> {
  const db = createAdminClient()

  // A concatenated select string loses Supabase's literal-type inference (→ GenericStringError), so read
  // the row as `any` — the same cast the finance/lottery admin data layers use for complex selects.
  const { data } = await db
    .from('lotteries')
    .select(
      'id, title, status, winner_count, tickets_sold, network, creator_id, lottery_wallet_address, ' +
      'sealed_at, draw_scheduled_at, drawn_at, draw_commitment, server_seed, master_seed, participants_hash, ' +
      'beacon_network, beacon_block_height, beacon_block_hash, draw_settings_snapshot, ' +
      'creator:users!lotteries_creator_id_fkey(username, display_name)',
    )
    .eq('id', id)
    .maybeSingle()
  const l = data as any
  if (!l) return null

  const completed = l.status === 'completed'

  const [entriesCountR, transcriptR, eventsR, winnersR, claimsR, liveSettingsR] = await Promise.all([
    db.from('lottery_draw_entries').select('id', { count: 'exact', head: true }).eq('lottery_id', id),
    db.from('lottery_draw_transcript').select('place, winning_number, total_weight, digit_width, winner_user_id, winner_ticket_code, winner_weight').eq('lottery_id', id).order('place'),
    db.from('lottery_draw_events').select('seq, type, payload, created_at').eq('lottery_id', id).order('seq'),
    db.from('lottery_winners').select('user_id, place, prize_amount, prize_percent, paid_at, tx_hash, user:users!lottery_winners_user_id_fkey(username, display_name)').eq('lottery_id', id).order('place'),
    db.from('prize_claims').select('id, user_id, prize_amount, status, user:users!prize_claims_user_id_fkey(username, display_name)').eq('lottery_id', id).eq('status', 'pending'),
    db.from('platform_settings').select('value').eq('key', 'draw_settings').maybeSingle(),
  ])

  // winner name by place (transcript ↔ winners align by place) — avoids a users lookup for the transcript.
  const winnersByPlace = new Map<number, any>()
  for (const w of (winnersR.data || []) as any[]) winnersByPlace.set(Number(w.place), w)

  const transcript: TranscriptRow[] = ((transcriptR.data || []) as any[]).map((t) => ({
    place: Number(t.place),
    winningNumber: String(t.winning_number),
    totalWeight: String(t.total_weight),
    digitWidth: Number(t.digit_width),
    winner: nameOf(winnersByPlace.get(Number(t.place))?.user),
    winnerTicketCode: t.winner_ticket_code,
    winnerWeight: String(t.winner_weight),
  }))

  const winners = ((winnersR.data || []) as any[]).map((w) => ({
    userId: w.user_id,
    name: nameOf(w.user),
    place: Number(w.place || 0),
    prizeNative: toUnit(w.prize_amount),
    percent: Number(w.prize_percent || 0),
    // paid = CONFIRMED on-chain (paid_at), not merely broadcast. A payout carries its tx_hash from the
    // moment it is sent, so `paid_at || tx_hash` would badge an unconfirmed — or reverted-and-about-to-be-
    // re-sent — transfer as paid, which is exactly the illusion the confirming lifecycle removes.
    paid: !!w.paid_at,
    // sent-but-unconfirmed: the reconciler is resolving it against the chain right now.
    sending: !w.paid_at && !!w.tx_hash,
    txHash: w.tx_hash,
  }))

  const pendingClaims = ((claimsR.data || []) as any[]).map((c) => ({
    id: c.id,
    userId: c.user_id,
    user: nameOf(c.user),
    amountNative: toUnit(c.prize_amount),
    status: c.status,
  }))

  const events: DrawEventRow[] = ((eventsR.data || []) as any[]).map((e) => ({
    seq: Number(e.seq), type: e.type, at: e.created_at, payload: e.payload,
  }))

  return {
    id: l.id,
    title: l.title || 'Untitled',
    status: l.status,
    creator: nameOf(l.creator),
    creatorId: l.creator_id,
    network: l.network,
    winnerCount: Number(l.winner_count || 0),
    participants: entriesCountR.count || 0,
    ticketsSold: Number(l.tickets_sold || 0),
    sealedAt: l.sealed_at,
    drawScheduledAt: l.draw_scheduled_at,
    drawnAt: l.drawn_at,
    commitment: l.draw_commitment,
    participantsHash: l.participants_hash,
    // The server seed is the ONE secret withheld until completion (so it can't be used to precompute the
    // outcome mid-show). Everything else the operator may see anytime.
    serverSeed: completed ? l.server_seed : null,
    masterSeed: l.master_seed,
    beacon: {
      network: l.beacon_network,
      blockHeight: l.beacon_block_height != null ? Number(l.beacon_block_height) : null,
      blockHash: l.beacon_block_hash,
    },
    settings: resolveSettings(l.draw_settings_snapshot, liveSettingsR.data?.value),
    transcript,
    events,
    winners,
    pendingClaims,
    walletAddress: l.lottery_wallet_address,
  }
}

/* ─────────────────────────── settings (knobs) ─────────────────────────── */

export interface DrawSettingsView {
  pointsBoostMax: number
  pointsHalfBoost: number
  userWeightCapPercent: number
  countdownSeconds: number
  updatedAt: string | null
}

export async function getDrawSettings(): Promise<DrawSettingsView> {
  const db = createAdminClient()
  const { data } = await db.from('platform_settings').select('value, updated_at').eq('key', 'draw_settings').maybeSingle()
  const v = (data?.value || {}) as Record<string, any>
  return {
    pointsBoostMax: Number(v.points_boost_max ?? 2),
    pointsHalfBoost: Number(v.points_half_boost ?? 200),
    userWeightCapPercent: Number(v.user_weight_cap_percent ?? 10),
    countdownSeconds: Number(v.countdown_seconds ?? 300),
    updatedAt: data?.updated_at ?? null,
  }
}
