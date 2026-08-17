import { NextRequest, NextResponse } from 'next/server'
import { PostgrestError } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireFulfilmentParty } from '@/lib/marketplace/guard'
import {
  availableActions, mapFulfilment, normalizeAddress, validateAddress, validateTracking,
  type FulfilmentRow,
} from '@/lib/marketplace/fulfilments'

/**
 * MY CLOVER — one fulfilment: read it, and move it. Marketplace M3.
 *
 * ── Why one POST with an `action` instead of four routes ─────────────────────────────────────────
 * Each action is one line of SQL and four lines of guard. Split across four files, the guard is
 * copy-pasted four times and will be four different guards by the time a fifth action is added — the
 * drift M0 spent a phase undoing on the balance formula. So the mapping from action to DB function
 * lives here, once, next to the error translation it shares.
 *
 * ── The transitions are NOT implemented here ─────────────────────────────────────────────────────
 * Every one of them is a DB function that locks the row, re-checks the precondition ON the locked row,
 * writes conditionally, and notifies in the same transaction. This route validates shape and
 * translates errors; it does not decide anything. That matters because the sweeper drives the same
 * functions on a deadline — one implementation, exercised by both the happy path and the recovery
 * path, which is the only way the recovery path is ever really tested.
 */

export const runtime = 'nodejs'

const ACTIONS = ['provide_address', 'mark_shipped', 'confirm_receipt', 'choose_cash'] as const
type Action = (typeof ACTIONS)[number]

/**
 * SQLSTATE → HTTP. The DB functions raise deliberately, so these are meaningful answers rather than
 * "something went wrong":
 *   42501 insufficient_privilege — the caller is a party but the WRONG party for this move
 *   23514 check_violation        — the fulfilment is not in a state where this move is legal
 *   02000 no_data_found          — it is gone
 */
function translate(e: PostgrestError): NextResponse {
  if (e.code === '42501') return NextResponse.json({ error: 'wrongParty' }, { status: 403 })
  if (e.code === '23514') return NextResponse.json({ error: 'wrongState' }, { status: 409 })
  if (e.code === '02000') return NextResponse.json({ error: 'notFound' }, { status: 404 })
  return NextResponse.json({ error: 'serverError' }, { status: 500 })
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireFulfilmentParty(id)
  if (!access.ok) return access.response
  return NextResponse.json({ fulfilment: await withCounterpart(access.row, access.userId) })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireFulfilmentParty(id)
  if (!access.ok) return access.response

  let body: { action?: string; address?: unknown; carrier?: unknown; tracking?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const action = String(body.action ?? '') as Action
  if (!(ACTIONS as readonly string[]).includes(action)) {
    return NextResponse.json({ error: 'badRequest' }, { status: 400 })
  }

  const row = access.row
  const role = row.winner_id === access.userId ? 'winner' : 'seller'
  const cash = !!row.products?.cash_alternative

  // A pre-check that says the same thing the DB will, so an impossible action reads as a clear answer
  // rather than a raised exception. It is NOT the gate: the DB function re-checks under a row lock,
  // which is what makes two clicks in the same second safe.
  if (!availableActions(role, row.status, cash).includes(action)) {
    return NextResponse.json({ error: 'wrongState' }, { status: 409 })
  }

  const db = createAdminClient()

  switch (action) {
    case 'provide_address': {
      const address = normalizeAddress((body.address ?? {}) as Record<string, unknown>)
      const problems = validateAddress(address)
      if (problems.length) return NextResponse.json({ error: 'invalid', problems }, { status: 400 })

      const { error } = await db.rpc('fulfilment_provide_address', {
        p_fulfilment_id: id, p_actor: access.userId, p_address: address,
      })
      if (error) return translate(error)
      break
    }

    case 'mark_shipped': {
      const tracking = String(body.tracking ?? '')
      if (!validateTracking(tracking)) {
        return NextResponse.json({ error: 'invalid', problems: ['tracking'] }, { status: 400 })
      }
      const { error } = await db.rpc('fulfilment_mark_shipped', {
        p_fulfilment_id: id, p_actor: access.userId,
        p_carrier: String(body.carrier ?? '').trim() || null, p_tracking: tracking,
      })
      if (error) return translate(error)
      break
    }

    case 'confirm_receipt': {
      // `p_actor` is passed explicitly. The same function accepts NULL when the SWEEPER confirms on a
      // deadline, and a route that omitted the argument would be silently doing that on a user's
      // behalf — an auto-confirmation recorded as if a person had pressed it.
      const { error } = await db.rpc('fulfilment_confirm_receipt', {
        p_fulfilment_id: id, p_actor: access.userId,
      })
      if (error) return translate(error)
      break
    }

    case 'choose_cash': {
      const { error } = await db.rpc('fulfilment_choose_cash', {
        p_fulfilment_id: id, p_actor: access.userId,
      })
      if (error) return translate(error)
      break
    }
  }

  // Re-read rather than patch the local copy: the transition also moved the escrow and armed the next
  // deadline, and the client must render what the database says happened, not what we hoped would.
  const after = await requireFulfilmentParty(id)
  if (!after.ok) return after.response
  return NextResponse.json({ fulfilment: await withCounterpart(after.row, after.userId) })
}

/** The other party's display name — display name only, never an email. */
async function withCounterpart(row: FulfilmentRow, viewerId: string) {
  const otherId = row.winner_id === viewerId ? row.seller_id : row.winner_id
  const db = createAdminClient()
  const { data } = await db.from('users').select('display_name, username').eq('id', otherId).maybeSingle()
  return mapFulfilment(row, viewerId, data?.display_name || data?.username || null)
}
