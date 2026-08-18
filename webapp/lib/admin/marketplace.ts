import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — the arbitration desk's data layer (marketplace M4). SERVER-ONLY (service-role).
 *
 * Reads with the service role because the browser holds **no grant** on `disputes`,
 * `dispute_evidence` or `marketplace_strikes` — a dispute carries an accusation and a home address, so
 * the door that is shut is the GRANT, not a policy. Everything here runs behind `requireCapability`.
 *
 * ── What an arbiter has to be able to see before they rule ──────────────────────────────────────
 * Somebody loses money on every verdict, so "I did not have the evidence" must never be true. This
 * assembles the whole record in one place: both sides' identities, the parcel's history with its
 * tracking number, the address it was sent to, every file either party filed, and — the thing an
 * arbiter would otherwise have to go and look up — **the seller's delivery record**, so a first
 * mistake reads differently from a fourth.
 */

/* ───────────────────────────── shapes ───────────────────────────── */

export type DisputeVerdict = 'release_to_seller' | 'compensate_winner' | 'redraw'

export interface DisputeRow {
  id: string
  fulfilmentId: string
  escrowId: string
  status: 'open' | 'resolved'
  openedRole: 'winner' | 'seller'
  openedByName: string | null
  reason: string
  verdict: DisputeVerdict | null
  parcelReturned: boolean | null
  postageAwardSun: number
  arbiterNote: string | null
  ruledAt: string | null
  createdAt: string

  productTitle: string
  amountSun: number
  sellerShareSun: number
  platformFeeSun: number
  escrowStatus: string
  network: string
}

export interface DisputeDetail extends DisputeRow {
  sellerId: string
  sellerName: string | null
  winnerId: string
  winnerName: string | null
  fulfilmentStatus: string
  trackingCarrier: string | null
  trackingNumber: string | null
  shippedAt: string | null
  addressProvidedAt: string | null
  /** The address the parcel was sent to. An arbiter needs it; nobody else on this page does. */
  address: Record<string, string> | null
  evidence: EvidenceFile[]
  sellerStats: SellerStats
}

export interface EvidenceFile {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  uploadedByName: string | null
  uploadedRole: 'winner' | 'seller' | 'other'
  createdAt: string
  /** Short-lived signed URL — the bucket is private and has no read policy at all. */
  url: string | null
}

export interface SellerStats {
  delivered: number
  failed: number
  disputedLost: number
  strikes: number
  inFlight: number
}

/** How long an evidence link stays good. Long enough to read a queue, short enough not to be a link. */
const EVIDENCE_URL_TTL_SECONDS = 10 * 60

const SELECT_LIST =
  'id, fulfilment_id, escrow_id, status, opened_by, opened_role, reason, verdict, parcel_returned, ' +
  'postage_award_sun, arbiter_note, ruled_at, created_at, ' +
  'escrows(amount_sun, seller_share_sun, platform_fee_sun, status, network, products(title))'

type ListRow = {
  id: string; fulfilment_id: string; escrow_id: string; status: 'open' | 'resolved'
  opened_by: string; opened_role: 'winner' | 'seller'; reason: string
  verdict: DisputeVerdict | null; parcel_returned: boolean | null; postage_award_sun: number | string
  arbiter_note: string | null; ruled_at: string | null; created_at: string
  escrows: {
    amount_sun: number | string; seller_share_sun: number | string; platform_fee_sun: number | string
    status: string; network: string; products: { title: string } | null
  } | null
}

const mapRow = (r: ListRow, name: string | null): DisputeRow => ({
  id: r.id,
  fulfilmentId: r.fulfilment_id,
  escrowId: r.escrow_id,
  status: r.status,
  openedRole: r.opened_role,
  openedByName: name,
  reason: r.reason,
  verdict: r.verdict,
  parcelReturned: r.parcel_returned,
  // Coerced rather than trusted — bigint's JSON shape is the serializer's business, not our schema's.
  postageAwardSun: Number(r.postage_award_sun ?? 0),
  arbiterNote: r.arbiter_note,
  ruledAt: r.ruled_at,
  createdAt: r.created_at,
  productTitle: r.escrows?.products?.title ?? '',
  amountSun: Number(r.escrows?.amount_sun ?? 0),
  sellerShareSun: Number(r.escrows?.seller_share_sun ?? 0),
  platformFeeSun: Number(r.escrows?.platform_fee_sun ?? 0),
  escrowStatus: r.escrows?.status ?? '',
  network: r.escrows?.network ?? '',
})

/* ───────────────────────────── list ───────────────────────────── */

/**
 * The queue. Open first and oldest-first inside that, because the only thing that gets worse with
 * time here is a pot frozen behind an unanswered question.
 */
export async function listDisputes(
  filter: 'open' | 'resolved' | 'all' = 'open',
  page = 1,
  perPage = 25,
): Promise<{ rows: DisputeRow[]; total: number }> {
  const db = createAdminClient()

  let q = db.from('disputes').select(SELECT_LIST, { count: 'exact' })
  if (filter !== 'all') q = q.eq('status', filter)

  const from = (Math.max(1, page) - 1) * perPage
  const { data, count, error } = await q
    // Paginated DB-side, not in JS: the AD1 lesson from `listLotteries`, which fetched every row.
    .order('status', { ascending: true })
    .order('created_at', { ascending: true })
    .range(from, from + perPage - 1)

  if (error) return { rows: [], total: 0 }

  const rows = (data ?? []) as unknown as ListRow[]
  const names = await displayNames(rows.map((r) => r.opened_by))
  return { rows: rows.map((r) => mapRow(r, names.get(r.opened_by) ?? null)), total: count ?? 0 }
}

/* ───────────────────────────── detail ───────────────────────────── */

export async function getDispute(id: string): Promise<DisputeDetail | null> {
  const db = createAdminClient()

  const { data, error } = await db.from('disputes').select(SELECT_LIST).eq('id', id).maybeSingle()
  if (error || !data) return null
  const row = data as unknown as ListRow

  const { data: ful } = await db
    .from('fulfillments')
    .select('seller_id, winner_id, status, tracking_carrier, tracking_number, shipped_at, address_provided_at, address')
    .eq('id', row.fulfilment_id)
    .maybeSingle()
  if (!ful) return null

  const names = await displayNames([row.opened_by, ful.seller_id, ful.winner_id])

  const { data: files } = await db
    .from('dispute_evidence')
    .select('id, uploaded_by, storage_path, file_name, mime_type, size_bytes, created_at')
    .eq('dispute_id', id)
    .order('created_at', { ascending: true })

  const evidence: EvidenceFile[] = []
  for (const f of files ?? []) {
    // Signed per request. The bucket is private and carries no storage.objects policy, so this is the
    // only way anything reads it — and the link dies on its own rather than living in a browser
    // history where it would outlast the arbiter's session.
    const { data: signed } = await db.storage
      .from('dispute-evidence')
      .createSignedUrl(f.storage_path, EVIDENCE_URL_TTL_SECONDS)
    evidence.push({
      id: f.id,
      fileName: f.file_name,
      mimeType: f.mime_type,
      sizeBytes: f.size_bytes,
      uploadedByName: names.get(f.uploaded_by) ?? null,
      uploadedRole: f.uploaded_by === ful.winner_id ? 'winner' : f.uploaded_by === ful.seller_id ? 'seller' : 'other',
      createdAt: f.created_at,
      url: signed?.signedUrl ?? null,
    })
  }

  const { data: stats } = await db.rpc('seller_fulfilment_stats', { p_seller: ful.seller_id })
  const s = (Array.isArray(stats) ? stats[0] : stats) as
    | { delivered: number; failed: number; disputed_lost: number; strikes: number; in_flight: number }
    | null

  return {
    ...mapRow(row, names.get(row.opened_by) ?? null),
    sellerId: ful.seller_id,
    sellerName: names.get(ful.seller_id) ?? null,
    winnerId: ful.winner_id,
    winnerName: names.get(ful.winner_id) ?? null,
    fulfilmentStatus: ful.status,
    trackingCarrier: ful.tracking_carrier,
    trackingNumber: ful.tracking_number,
    shippedAt: ful.shipped_at,
    addressProvidedAt: ful.address_provided_at,
    address: (ful.address as Record<string, string> | null) ?? null,
    evidence,
    sellerStats: {
      delivered: Number(s?.delivered ?? 0),
      failed: Number(s?.failed ?? 0),
      disputedLost: Number(s?.disputed_lost ?? 0),
      strikes: Number(s?.strikes ?? 0),
      inFlight: Number(s?.in_flight ?? 0),
    },
  }
}

/* ───────────────────────────── helpers ───────────────────────────── */

/** ids → display names, in ONE query. Display name only; an arbiter has no need for an email. */
async function displayNames(ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length) return out
  const { data } = await createAdminClient()
    .from('users').select('id, display_name, username').in('id', unique)
  for (const u of data ?? []) out.set(u.id, u.display_name || u.username || null)
  return out
}

/** How many disputes are waiting — the number the sidebar and the dashboard care about. */
export async function openDisputeCount(): Promise<number> {
  const { count } = await createAdminClient()
    .from('disputes').select('id', { count: 'exact', head: true }).eq('status', 'open')
  return count ?? 0
}
