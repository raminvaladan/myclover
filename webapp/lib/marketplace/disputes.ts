/**
 * MY CLOVER — the dispute model (marketplace M4). Pure data + pure functions.
 *
 * Importable from BOTH server and client, like `products.ts` and `fulfilments.ts`.
 *
 * ── What a dispute is, in one line ──────────────────────────────────────────────────────────────
 * Every other state in the delivery machine resolves on a deadline, on purpose: silence must never
 * freeze money. A dispute is the one state that deliberately STOPS the clock, because "did this
 * parcel actually arrive?" is a question no timer can answer. The pot stays put until a person rules.
 */

export const DISPUTE_VERDICTS = ['release_to_seller', 'compensate_winner', 'redraw'] as const
export type DisputeVerdict = (typeof DISPUTE_VERDICTS)[number]

export interface Dispute {
  id: string
  status: 'open' | 'resolved'
  openedRole: 'winner' | 'seller'
  /** True when the CALLER is the one who opened it — resolved server-side, never sent by the client. */
  openedByMe: boolean
  reason: string
  verdict: DisputeVerdict | null
  parcelReturned: boolean | null
  arbiterNote: string | null
  ruledAt: string | null
  createdAt: string
  evidence: DisputeEvidence[]
}

export interface DisputeEvidence {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  createdAt: string
  /** True when the caller uploaded it. Neither side is told the other's file names before a verdict. */
  mine: boolean
}

/** A complaint an arbiter cannot rule on is not a complaint. Mirrors the DB's own floor exactly. */
export const MIN_DISPUTE_REASON = 10
export const MAX_DISPUTE_REASON = 2000

/** Per UPLOADER, not per dispute — see the route: a shared cap lets whoever files first use it all up. */
export const MAX_EVIDENCE_FILES = 6
export const MAX_EVIDENCE_BYTES = 5 * 1024 * 1024
export const DISPUTE_EVIDENCE_MIME = [
  'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf',
] as const
export const DISPUTE_EVIDENCE_BUCKET = 'dispute-evidence'

/**
 * Which delivery states a party may dispute.
 *
 * `address_provided` and `shipped` are the two where a parcel is genuinely in question. A terminal
 * fulfilment is excluded: its money is already decided, so re-opening it is a refund request, not a
 * dispute — the `already_settled` arm of the games precedent. `awaiting_address` is excluded too;
 * nothing has been sent yet, so there is nothing to argue about.
 */
export const DISPUTABLE_STATUSES = ['address_provided', 'shipped'] as const

export function canDispute(status: string): boolean {
  return (DISPUTABLE_STATUSES as readonly string[]).includes(status)
}

export function reasonIsValid(reason: string): boolean {
  const t = String(reason ?? '').trim()
  return t.length >= MIN_DISPUTE_REASON && t.length <= MAX_DISPUTE_REASON
}
