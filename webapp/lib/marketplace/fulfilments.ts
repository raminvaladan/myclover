import type { Dispute, DisputeVerdict } from '@/lib/marketplace/disputes'

/**
 * MY CLOVER — the fulfilment model (marketplace M3). Pure data + pure functions.
 *
 * Importable from BOTH server and client: no server-only imports, no JSX — the same contract
 * `lib/marketplace/products.ts` keeps.
 *
 * ── A fulfilment is an obligation, not a feature ─────────────────────────────────────────────────
 * That distinction decides how these routes are gated, and it is the opposite of M2's. A product is a
 * feature: it sits behind `products_enabled` and refuses while the marketplace is dark. A fulfilment
 * is money somebody is already owed — so it is gated ONLY by being a party to it. Putting a feature
 * switch in front of "confirm you received your prize" would mean an operator could flip a toggle and
 * strand a winner's compensation behind it. Nothing here reads a switch, on purpose.
 *
 * It is still dark today, structurally rather than by decree: a fulfilment exists only when an escrow
 * is funded, an escrow is funded only by a product-prize draw, and P1 is what builds those. Until
 * then every query below returns nothing for everyone.
 */

/* ───────────────────────────── shapes ───────────────────────────── */

/**
 * `awaiting_address → address_provided → shipped → confirmed`, with three ways out:
 * `disputed` (M4 arbitrates and the clock freezes), `failed` (nobody shipped, or delivery proved
 * impossible), `cash_settled` (the winner took the cash alternative).
 */
export const FULFILMENT_STATUSES = [
  'awaiting_address', 'address_provided', 'shipped', 'confirmed', 'disputed', 'failed', 'cash_settled',
] as const
export type FulfilmentStatus = (typeof FULFILMENT_STATUSES)[number]

/** Terminal states resolve the escrow; nothing moves them again. */
export const TERMINAL_STATUSES: readonly FulfilmentStatus[] = ['confirmed', 'failed', 'cash_settled'] as const
export const isTerminal = (s: FulfilmentStatus) => TERMINAL_STATUSES.includes(s)

/** Which side of the parcel the viewer is on. Decides which actions and which fields they get. */
export type FulfilmentRole = 'winner' | 'seller'

/**
 * A postal address, entered per fulfilment. **There is deliberately no address book** — the platform
 * stores the one address it needs for the one parcel and nothing accumulates.
 *
 * `recipient`, `line1`, `city` and an ISO-3166-1 alpha-2 `country` are required; the DB function
 * `fulfilment_provide_address` refuses anything less, so the form and the database agree on the
 * minimum rather than the form being the only thing that checks.
 */
export interface ShippingAddress {
  recipient: string
  line1: string
  line2?: string
  city: string
  state?: string
  postal_code?: string
  country: string
  phone?: string
}

export interface Fulfilment {
  id: string
  escrowId: string
  status: FulfilmentStatus
  /** Which side the CALLER is on — resolved server-side, never sent by the client. */
  role: FulfilmentRole

  productTitle: string
  productImageUrl: string | null
  estimatedValueSun: number
  cashAlternative: boolean

  /** The other party, by display name only. Neither side gets the other's email. */
  counterpartName: string | null

  /** Present only when the viewer is entitled to it — see `addressVisibleTo`. */
  address: ShippingAddress | null
  trackingCarrier: string | null
  trackingNumber: string | null

  /** The deadline that is actually running, or null in a terminal state. */
  dueAt: string | null
  addressProvidedAt: string | null
  shippedAt: string | null
  confirmedAt: string | null
  failureReason: string | null
  createdAt: string
  /** Marketplace M4. Present once either side has disputed it; the verdict lands here too. */
  dispute: Dispute | null
  /**
   * Marketplace A5. The buyer's rating of this delivery, once left. One per fulfilment, for ever —
   * `marketplace_reviews.fulfilment_id` is UNIQUE, which is what makes "one per transaction" a
   * schema fact rather than an API promise.
   */
  review: FulfilmentReview | null
}

/** One rating. The buyer rates the seller; there is no direction the other way — see the migration. */
export interface FulfilmentReview {
  id: string
  stars: number
  body: string | null
  createdAt: string
}

/* ───────────────────────────── the projection rule ───────────────────────────── */

/**
 * May this viewer see the postal address?
 *
 * 🩸 **This is a PROJECTION rule, not an RLS rule, and it could not be otherwise.** RLS scopes ROWS,
 * never COLUMNS — a row policy cannot hide one field of a row it lets you read, and believing it could
 * is how this codebase once left every privileged column on `lotteries` writable. So the browser holds
 * no grant on `fulfillments` at all and this function is where the rule lives.
 *
 * The winner always sees their own address. The seller sees it only while there is a parcel to send or
 * to argue about — once the delivery has failed or been settled in cash, no parcel is going anywhere
 * and the platform stops handing out somebody's home address.
 */
export function addressVisibleTo(role: FulfilmentRole, status: FulfilmentStatus): boolean {
  if (role === 'winner') return true
  return status === 'address_provided' || status === 'shipped' || status === 'disputed' || status === 'confirmed'
}

/* ───────────────────────────── what can be done next ───────────────────────────── */

/** The actions this viewer may take right now. The API re-derives this; the UI must not be the gate. */
export function availableActions(
  role: FulfilmentRole,
  status: FulfilmentStatus,
  cashAlternative: boolean,
): Array<'provide_address' | 'mark_shipped' | 'confirm_receipt' | 'choose_cash'> {
  const out: Array<'provide_address' | 'mark_shipped' | 'confirm_receipt' | 'choose_cash'> = []
  if (role === 'winner') {
    if (status === 'awaiting_address') out.push('provide_address')
    if (status === 'shipped') out.push('confirm_receipt')
    // Only before it is in the post. Once it ships, "I want cash instead" is a dispute, not a choice.
    if (cashAlternative && (status === 'awaiting_address' || status === 'address_provided')) out.push('choose_cash')
  } else if (role === 'seller') {
    if (status === 'address_provided') out.push('mark_shipped')
  }
  return out
}

/**
 * May this viewer rate this delivery right now? Marketplace A5.
 *
 * 🩸 **Only the BUYER, only on a delivery that ended well, and only once.** A rating from somebody
 * who never received anything is not a rating; `failed` is already in the objective record as a
 * failure, and `disputed` is M4's to rule on — a star rating must not pre-empt an arbiter.
 * `cash_settled` counts, because the winner did receive what they chose to receive.
 *
 * The API re-derives every clause of this (`marketplace_review_leave` under a row lock, plus the
 * UNIQUE constraint). This only decides what to draw.
 */
export function canReview(
  role: FulfilmentRole,
  status: FulfilmentStatus,
  alreadyReviewed: boolean,
): boolean {
  if (role !== 'winner' || alreadyReviewed) return false
  return status === 'confirmed' || status === 'cash_settled'
}

/** Whose move it is — the one thing a fulfilment card has to say at a glance. */
export function waitingOn(status: FulfilmentStatus): FulfilmentRole | null {
  if (status === 'awaiting_address' || status === 'shipped') return 'winner'
  if (status === 'address_provided') return 'seller'
  return null
}

/* ───────────────────────────── deadlines ───────────────────────────── */

/**
 * Whole hours until `dueAt`, or null when nothing is running. Negative means it has passed and the
 * sweeper has not reached it yet — which is worth showing rather than clamping to zero, because
 * "overdue" is a real state a user can be looking at for up to a minute.
 */
export function hoursUntil(dueAt: string | null, now: Date = new Date()): number | null {
  if (!dueAt) return null
  const ms = new Date(dueAt).getTime() - now.getTime()
  if (!Number.isFinite(ms)) return null
  return Math.floor(ms / 3_600_000)
}

/** `warn` inside 24 hours, `over` once it has passed — the same thresholds the alert checks use. */
export function deadlineTone(dueAt: string | null, now: Date = new Date()): 'none' | 'ok' | 'warn' | 'over' {
  const h = hoursUntil(dueAt, now)
  if (h === null) return 'none'
  if (h < 0) return 'over'
  return h <= 24 ? 'warn' : 'ok'
}

/* ───────────────────────────── validation ───────────────────────────── */

/** Reason codes, each a key under `marketplace.errors.*`, so the API and the form say the same thing. */
export type AddressProblem = 'recipient' | 'line1' | 'city' | 'country'

/**
 * Every problem with an address, in field order. Empty ⇒ safe to send.
 * Mirrors `fulfilment_provide_address`'s own checks exactly: the DB is the gate, this is the message.
 */
export function validateAddress(a: Partial<ShippingAddress>): AddressProblem[] {
  const problems: AddressProblem[] = []
  if (!String(a.recipient ?? '').trim()) problems.push('recipient')
  if (!String(a.line1 ?? '').trim()) problems.push('line1')
  if (!String(a.city ?? '').trim()) problems.push('city')
  if (!/^[A-Z]{2}$/.test(String(a.country ?? '').trim().toUpperCase())) problems.push('country')
  return problems
}

/** Trim every field, upper-case the country, and drop the optional ones that are empty. */
export function normalizeAddress(a: Partial<ShippingAddress>): ShippingAddress {
  const t = (v: unknown) => String(v ?? '').trim()
  const out: ShippingAddress = {
    recipient: t(a.recipient),
    line1: t(a.line1),
    city: t(a.city),
    country: t(a.country).toUpperCase(),
  }
  // Written as explicit assignments rather than a spread of falsy-filtered keys: an empty string
  // stored as `""` and an absent key read the same on a form and differently in jsonb.
  if (t(a.line2)) out.line2 = t(a.line2)
  if (t(a.state)) out.state = t(a.state)
  if (t(a.postal_code)) out.postal_code = t(a.postal_code)
  if (t(a.phone)) out.phone = t(a.phone)
  return out
}

/** A tracking number, trimmed. Empty is refused by the DB function, so it is refused here first. */
export function validateTracking(tracking: string): boolean {
  return String(tracking ?? '').trim().length > 0
}

/* ───────────────────────────── row mapping ───────────────────────────── */

export interface FulfilmentRow {
  id: string
  escrow_id: string
  status: FulfilmentStatus
  seller_id: string
  winner_id: string
  address: ShippingAddress | null
  tracking_carrier: string | null
  tracking_number: string | null
  address_due_at: string | null
  ship_due_at: string | null
  confirm_due_at: string | null
  address_provided_at: string | null
  shipped_at: string | null
  confirmed_at: string | null
  failure_reason: string | null
  created_at: string
  products?: {
    title: string
    estimated_value_sun: number | string
    cash_alternative: boolean
    product_images?: { url: string; sort_order: number }[] | null
  } | null
  /**
   * 🩸 **Either shape, and that was a real bug.** `disputes.fulfilment_id` is UNIQUE, so PostgREST
   * detects a ONE-TO-ONE relation and returns a single OBJECT here — not the array a reverse embed
   * normally gives. The first version of this typed it as an array and read `[0]`, which is
   * `undefined` on an object: the query succeeded, nothing errored, and a disputed delivery simply
   * never showed its dispute. Caught by the deploy probe, not by tsc, not by the build.
   * Normalized in `mapDispute` rather than pinned, because the shape is the serializer's business.
   */
  disputes?: DisputeRowEmbed | DisputeRowEmbed[] | null
  /**
   * 🩸 **Either shape, for `disputes`' exact reason.** `marketplace_reviews.fulfilment_id` is UNIQUE,
   * so PostgREST detects a one-to-one relation and returns a single OBJECT rather than the array a
   * reverse embed normally gives. Typing it as an array and reading `[0]` yields `undefined` on an
   * object: the query succeeds, nothing errors, and the rating simply never shows. That is not a
   * hypothetical — it is what happened to the dispute embed, and it was caught by a deploy probe
   * rather than by tsc or the build.
   */
  marketplace_reviews?: ReviewRowEmbed | ReviewRowEmbed[] | null
}

/** One review as the embed returns it. */
export interface ReviewRowEmbed {
  id: string
  stars: number
  body: string | null
  created_at: string
}

/** One dispute as the embed returns it. */
export interface DisputeRowEmbed {
  id: string
  status: 'open' | 'resolved'
  opened_by: string
  opened_role: 'winner' | 'seller'
  reason: string
  verdict: DisputeVerdict | null
  parcel_returned: boolean | null
  arbiter_note: string | null
  ruled_at: string | null
  created_at: string
  dispute_evidence?: {
    id: string; uploaded_by: string; file_name: string; mime_type: string
    size_bytes: number; created_at: string
  }[] | null
}

/** The deadline that is actually running for a given status. Only one ever is. */
export function currentDueAt(row: FulfilmentRow): string | null {
  if (row.status === 'awaiting_address') return row.address_due_at
  if (row.status === 'address_provided') return row.ship_due_at
  if (row.status === 'shipped') return row.confirm_due_at
  return null
}

/**
 * A row → what this caller is allowed to know about it.
 *
 * ⚠️ `estimated_value_sun` is a bigint and is coerced with `Number()` — see the note on `mapProduct`
 * for why that is kept even though this stack's PostgREST measurably returns it as a JSON number.
 */
export function mapFulfilment(
  row: FulfilmentRow,
  viewerId: string,
  counterpartName: string | null,
): Fulfilment {
  const role: FulfilmentRole = row.winner_id === viewerId ? 'winner' : 'seller'
  const images = (row.products?.product_images ?? []).slice().sort((a, b) => a.sort_order - b.sort_order)

  return {
    id: row.id,
    escrowId: row.escrow_id,
    status: row.status,
    role,
    productTitle: row.products?.title ?? '',
    productImageUrl: images[0]?.url ?? null,
    estimatedValueSun: Number(row.products?.estimated_value_sun ?? 0),
    cashAlternative: !!row.products?.cash_alternative,
    counterpartName,
    // The projection rule, applied at the ONE place a row becomes a response.
    address: addressVisibleTo(role, row.status) ? row.address : null,
    trackingCarrier: row.tracking_carrier,
    trackingNumber: row.tracking_number,
    dueAt: currentDueAt(row),
    addressProvidedAt: row.address_provided_at,
    shippedAt: row.shipped_at,
    confirmedAt: row.confirmed_at,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    dispute: mapDispute(row, viewerId),
    review: mapReview(row),
  }
}

/**
 * The embedded rating, normalised out of PostgREST's one-to-one object.
 *
 * Shown to BOTH sides: the buyer sees what they left, the seller sees what they were given. A rating
 * a seller cannot see is a rating they cannot answer for, and every other party to this delivery is
 * already named to the other.
 */
function mapReview(row: FulfilmentRow): FulfilmentReview | null {
  const raw = row.marketplace_reviews
  const r = Array.isArray(raw) ? raw[0] : raw
  if (!r) return null
  return { id: r.id, stars: Number(r.stars), body: r.body, createdAt: r.created_at }
}

/**
 * The embedded dispute, from this viewer's side.
 *
 * 🩸 Evidence is reduced to `mine` rather than naming who filed what. Before a verdict, telling one
 * party which files the other has filed turns an evidence surface into a race — you would learn what
 * to answer. Both sides' files reach the ARBITER in full; that is the audience for them.
 */
function mapDispute(row: FulfilmentRow, viewerId: string): Dispute | null {
  const raw = row.disputes
  const d = Array.isArray(raw) ? raw[0] : raw
  if (!d) return null
  return {
    id: d.id,
    status: d.status,
    openedRole: d.opened_role,
    openedByMe: d.opened_by === viewerId,
    reason: d.reason,
    verdict: d.verdict,
    parcelReturned: d.parcel_returned,
    arbiterNote: d.arbiter_note,
    ruledAt: d.ruled_at,
    createdAt: d.created_at,
    evidence: (d.dispute_evidence ?? []).map((e) => ({
      id: e.id,
      fileName: e.file_name,
      mimeType: e.mime_type,
      sizeBytes: e.size_bytes,
      createdAt: e.created_at,
      mine: e.uploaded_by === viewerId,
    })),
  }
}

/** The columns every read asks for. Listed once so no caller reaches for `select('*')`. */
export const FULFILMENT_COLUMNS =
  'id, escrow_id, status, seller_id, winner_id, address, tracking_carrier, tracking_number, ' +
  'address_due_at, ship_due_at, confirm_due_at, address_provided_at, shipped_at, confirmed_at, ' +
  'failure_reason, created_at, ' +
  'products(title, estimated_value_sun, cash_alternative, product_images(url, sort_order)), ' +
  'disputes(id, status, opened_by, opened_role, reason, verdict, parcel_returned, arbiter_note, ' +
  'ruled_at, created_at, dispute_evidence(id, uploaded_by, file_name, mime_type, size_bytes, created_at)), ' +
  // A5. `rater_id` is deliberately NOT selected: the only person who can leave one is the winner,
  // and both parties already know who that is — asking for it would be a column nothing reads.
  'marketplace_reviews(id, stars, body, created_at)'
