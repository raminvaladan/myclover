import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireProductAccess } from '@/lib/marketplace/guard'
import {
  PRODUCT_WITH_IMAGES_COLUMNS, mapProduct, normalizeCoverage, validateProductDraft,
  type ProductDraft, type ProductRow,
} from '@/lib/marketplace/products'

/**
 * MY CLOVER — `GET /api/products` (the caller's own) and `POST /api/products` (create).
 * Marketplace M2. Dark behind `marketplace_settings.products_enabled`.
 *
 * Writes go through the service role, exactly like the lottery cover and support attachment routes,
 * because the browser holds no grant on `products` at all (see the M2 migration's grants section).
 * Security is therefore re-established explicitly here rather than delegated to RLS: signed in,
 * and `seller_id` is taken from the SESSION, never from the body.
 */

export const runtime = 'nodejs'

export async function GET() {
  const access = await requireProductAccess()
  if (!access.ok) return access.response

  const db = createAdminClient()
  const { data, error } = await db
    .from('products')
    .select(PRODUCT_WITH_IMAGES_COLUMNS)
    .eq('seller_id', access.userId)
    .order('created_at', { ascending: false })

  if (error) return NextResponse.json({ error: 'serverError' }, { status: 500 })
  return NextResponse.json({ products: (data ?? []).map((r) => mapProduct(r as unknown as ProductRow)) })
}

export async function POST(req: NextRequest) {
  const access = await requireProductAccess()
  if (!access.ok) return access.response

  let body: Partial<ProductDraft>
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const draft: Partial<ProductDraft> = {
    title: String(body.title ?? '').trim(),
    description: body.description ? String(body.description).trim() : null,
    categoryId: body.categoryId ? String(body.categoryId) : undefined,
    condition: body.condition,
    estimatedValueSun: Number(body.estimatedValueSun),
    shipsWorldwide: !!body.shipsWorldwide,
    shipsTo: normalizeCoverage(Array.isArray(body.shipsTo) ? body.shipsTo : []),
    cashAlternative: !!body.cashAlternative,
  }

  // Same validator the form runs, so a rejection here says exactly what the field said — and so a
  // caller who skips the form cannot get past what the form would have refused.
  const problems = validateProductDraft(draft)
  if (problems.length) return NextResponse.json({ error: 'invalid', problems }, { status: 400 })

  const db = createAdminClient()

  // The category must be a real, ACTIVE one: a product filed under a retired category would never
  // appear on any /browse page, which is indistinguishable from the product being broken.
  const { data: category } = await db
    .from('lottery_categories').select('id').eq('id', draft.categoryId!).eq('is_active', true).maybeSingle()
  if (!category) return NextResponse.json({ error: 'invalid', problems: ['category'] }, { status: 400 })

  const { data, error } = await db
    .from('products')
    .insert({
      seller_id: access.userId, // from the session — never from the body
      category_id: draft.categoryId,
      title: draft.title,
      description: draft.description,
      condition: draft.condition,
      estimated_value_sun: draft.estimatedValueSun,
      ships_worldwide: draft.shipsWorldwide,
      ships_to: draft.shipsTo,
      cash_alternative: draft.cashAlternative,
      status: 'draft',
    })
    .select(PRODUCT_WITH_IMAGES_COLUMNS)
    .single()

  if (error || !data) return NextResponse.json({ error: error?.message ?? 'serverError' }, { status: 500 })
  return NextResponse.json({ product: mapProduct(data as unknown as ProductRow) }, { status: 201 })
}
