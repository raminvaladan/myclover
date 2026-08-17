import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { FULFILMENT_COLUMNS, mapFulfilment, type FulfilmentRow } from '@/lib/marketplace/fulfilments'

/**
 * MY CLOVER — `GET /api/fulfilments`: every delivery the caller is a party to, either side.
 * Marketplace M3.
 *
 * One endpoint for both roles rather than two, because a person can be a winner on one parcel and the
 * seller on another and the page shows both lists. The ROLE is resolved server-side per row from the
 * session id — never sent by the client and never inferred from a query parameter.
 *
 * No feature switch: a fulfilment is an obligation, not a feature. See `requireFulfilmentParty`.
 */

export const runtime = 'nodejs'

export async function GET() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'notSignedIn' }, { status: 401 })

  const db = createAdminClient()
  const { data, error } = await db
    .from('fulfillments')
    .select(FULFILMENT_COLUMNS)
    // `.or` and not two queries: one round trip, and the row set is the same either way.
    .or(`winner_id.eq.${user.id},seller_id.eq.${user.id}`)
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) return NextResponse.json({ error: 'serverError' }, { status: 500 })

  const rows = (data ?? []) as unknown as FulfilmentRow[]

  // The other party's display name, resolved in ONE query rather than per row. Display name only —
  // neither side is given the other's email, and a missing name degrades to null rather than leaking
  // an id into the UI.
  const others = [...new Set(rows.map((r) => (r.winner_id === user.id ? r.seller_id : r.winner_id)))]
  const names = new Map<string, string | null>()
  if (others.length) {
    const { data: people } = await db
      .from('users').select('id, display_name, username').in('id', others)
    for (const p of people ?? []) names.set(p.id, p.display_name || p.username || null)
  }

  return NextResponse.json({
    fulfilments: rows.map((r) =>
      mapFulfilment(r, user.id, names.get(r.winner_id === user.id ? r.seller_id : r.winner_id) ?? null)),
  })
}
