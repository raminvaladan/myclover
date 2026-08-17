import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { productsEnabled } from '@/lib/marketplace/settings'
import { PRODUCT_WITH_IMAGES_COLUMNS, mapProduct, type Product, type ProductRow } from '@/lib/marketplace/products'
import { FULFILMENT_COLUMNS, type FulfilmentRow } from '@/lib/marketplace/fulfilments'

/**
 * MY CLOVER — the three questions every product route asks, asked once (marketplace M2). SERVER-ONLY.
 *
 * Is the feature on? Is the caller signed in? Is this their product? Four route files need all
 * three, and a check that is copy-pasted four times is a check that will be four different checks
 * by the time a fifth route is added — the exact drift M0 spent a phase undoing on the balance
 * formula. So the answer lives here, and the routes ask.
 *
 * Order is load-bearing: the switch is tested BEFORE authentication. While the marketplace is dark
 * these endpoints must be indistinguishable from routes that do not exist, and a 401 on an unauthed
 * probe would confirm the path is real.
 */

export type Denied = { ok: false; response: NextResponse }
export type Allowed = { ok: true; userId: string }
export type Access = Denied | Allowed

const json = (error: string, status: number) => NextResponse.json({ error }, { status })

/** Feature on + signed in. `notFound` while dark, so a probe learns nothing. */
export async function requireProductAccess(): Promise<Access> {
  if (!(await productsEnabled())) return { ok: false, response: json('notFound', 404) }

  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, response: json('notSignedIn', 401) }

  return { ok: true, userId: user.id }
}

export type ProductAccess = Denied | { ok: true; userId: string; product: Product }

/**
 * The above, plus: the product exists and belongs to the caller.
 *
 * 🩸 A product that exists but belongs to somebody else answers **404, not 403**. 403 would confirm
 * the id is real, which turns the endpoint into an oracle for enumerating other sellers' products —
 * and their ids are about to appear in lottery URLs.
 */
export async function requireOwnProduct(productId: string): Promise<ProductAccess> {
  const access = await requireProductAccess()
  if (!access.ok) return access

  if (!/^[0-9a-f-]{36}$/i.test(productId)) return { ok: false, response: json('notFound', 404) }

  const db = createAdminClient()
  const { data, error } = await db
    .from('products')
    .select(PRODUCT_WITH_IMAGES_COLUMNS)
    .eq('id', productId)
    .maybeSingle()

  if (error) return { ok: false, response: json('serverError', 500) }
  if (!data) return { ok: false, response: json('notFound', 404) }

  const product = mapProduct(data as unknown as ProductRow)
  if (product.sellerId !== access.userId) return { ok: false, response: json('notFound', 404) }

  return { ok: true, userId: access.userId, product }
}

/**
 * A product may only be edited while it is a draft. Once P1 attaches it to a lottery its terms are
 * what a ticket buyer was shown, and rewriting them afterwards would rewrite the deal — the same
 * reason a lottery snapshots its fee split at creation instead of reading a live setting.
 */
export function requireDraft(product: Product): Denied | null {
  if (product.status !== 'draft') return { ok: false, response: json('notDraft', 409) }
  return null
}

/* ═══════════════════════════ fulfilments ═══════════════════════════ */

export type FulfilmentAccess = Denied | { ok: true; userId: string; row: FulfilmentRow }

/**
 * Signed in, and a PARTY to this fulfilment — either its winner or its seller.
 *
 * 🎯 **No feature switch here, deliberately, and it is the opposite call from `requireProductAccess`.**
 * A product is a feature and sits behind `products_enabled`. A fulfilment is money somebody is already
 * owed: gating "confirm you received your prize" on a toggle would mean an operator could strand a
 * winner's compensation behind it. The only gate is being party to it — which is also what keeps this
 * dark today, since no fulfilment can exist until P1 funds an escrow.
 *
 * 🩸 A fulfilment that exists but belongs to somebody else answers **404, not 403**. 403 confirms the
 * id is real, and these ids will sit next to lottery ids in URLs.
 */
export async function requireFulfilmentParty(fulfilmentId: string): Promise<FulfilmentAccess> {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, response: json('notSignedIn', 401) }

  if (!/^[0-9a-f-]{36}$/i.test(fulfilmentId)) return { ok: false, response: json('notFound', 404) }

  const db = createAdminClient()
  const { data, error } = await db
    .from('fulfillments')
    .select(FULFILMENT_COLUMNS)
    .eq('id', fulfilmentId)
    .maybeSingle()

  if (error) return { ok: false, response: json('serverError', 500) }
  if (!data) return { ok: false, response: json('notFound', 404) }

  const row = data as unknown as FulfilmentRow
  if (row.winner_id !== user.id && row.seller_id !== user.id) {
    return { ok: false, response: json('notFound', 404) }
  }

  return { ok: true, userId: user.id, row }
}
