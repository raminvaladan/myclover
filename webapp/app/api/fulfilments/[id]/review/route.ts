import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireFulfilmentParty } from '@/lib/marketplace/guard'
import { getCommentModeration } from '@/lib/admin/comments'
import { findFirstViolation } from '@/lib/admin/comment-moderation'

/**
 * MY CLOVER — `POST /api/fulfilments/[id]/review`: the buyer rates the seller. Marketplace A5.
 *
 * ── Why this lives here and not on the auction API ──────────────────────────────────────────────
 * A rating keys off a **`fulfillments` row**, and a fulfilment is opened by BOTH product lines — a
 * product-prize lottery (P1) and an auction (A4) reach the identical M3 core. So a rating is a
 * fulfilment action, and it belongs beside the other four (`provide_address`, `mark_shipped`,
 * `confirm_receipt`, `choose_cash`) rather than on the auction surface, where the product-lottery
 * half could not reach it. It also inherits `requireFulfilmentParty` — the guard that has decided
 * "may this person touch this parcel" since M3 — instead of growing a second answer.
 *
 * ── 🩸 A fulfilment is an obligation, not a feature ─────────────────────────────────────────────
 * No switch is read here, deliberately, exactly as M3's routes read none. Rating a delivery that has
 * already happened must not be blocked by an operator toggling a marketplace flag.
 *
 * ── Its own route rather than a fifth `action` on the POST ──────────────────────────────────────
 * The four actions there are STATE TRANSITIONS — each moves the fulfilment, arms the next deadline
 * and touches the escrow. A review moves nothing: it is a row beside the fulfilment, legal only once
 * the machine has already stopped. Folding it in would have put "does this change the parcel's
 * state" and "does this change what people think of the seller" behind one switch statement.
 *
 * ── Moderation is the same rails the lottery comments use ───────────────────────────────────────
 * `getCommentModeration()` reads `platform_settings.comment_moderation` — the row an operator edits
 * in the admin panel — and `findFirstViolation` is the matcher the comment path already enforces.
 * One answer to "what may a stranger post", in one place. The STARS are never moderated: a number
 * between one and five cannot carry a link.
 */

export const runtime = 'nodejs'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireFulfilmentParty(id)
  if (!access.ok) return access.response

  let body: { stars?: unknown; body?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  // Parsed as an integer and range-checked here, refused again by the CHECK constraint. A star count
  // arriving as "5 " or 4.7 is a client bug, not a rating.
  const stars = Number(body.stars)
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return NextResponse.json({ error: 'invalid', problems: ['stars'] }, { status: 400 })
  }

  const text = String(body.body ?? '').trim()
  if (text.length > 1000) return NextResponse.json({ error: 'invalid', problems: ['body'] }, { status: 400 })

  if (text) {
    const rules = await getCommentModeration()
    const violation = findFirstViolation(text, rules)
    // The KIND comes back rather than the matched text: echoing what was blocked turns a moderation
    // response into an oracle for probing the operator's word list.
    if (violation) return NextResponse.json({ error: 'moderation', kind: violation.kind }, { status: 400 })
  }

  const db = createAdminClient()
  // 🩸 The DB function is the gate, not this route. It re-reads the fulfilment under a row lock and
  // re-checks all four clauses — the actor is the winner, the status is confirmed or cash_settled,
  // it is not their own, and nobody has rated it already. Two presses in the same second are safe
  // because of the lock and the UNIQUE constraint, not because of anything here.
  const { data, error } = await db.rpc('marketplace_review_leave', {
    p_fulfilment_id: id,
    p_actor: access.userId,
    p_stars: stars,
    p_body: text || null,
  })
  if (error) return NextResponse.json({ error: 'serverError' }, { status: 500 })

  // A `RETURNS TABLE` function comes back as an array of rows through PostgREST, even at one row.
  const row = (Array.isArray(data) ? data[0] : data) as { res_outcome?: string; res_review_id?: string } | null
  const outcome = row?.res_outcome ?? 'unknown'

  // Every refusal is a DECISION the function returned after re-reading the row, not a fault — rule 9
  // of this initiative. They are mapped to HTTP here because this route's caller is a form, and a
  // form needs to know whether to keep the text.
  if (outcome !== 'ok') {
    const status = outcome === 'already_reviewed' ? 409
      : outcome === 'not_the_buyer' || outcome === 'own_fulfilment' ? 403
      : outcome === 'fulfilment_gone' ? 404
      : 409
    return NextResponse.json({ error: outcome.split(':')[0] }, { status })
  }

  return NextResponse.json({
    review: { id: row?.res_review_id ?? null, stars, body: text || null },
  })
}
