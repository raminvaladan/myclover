import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireOwnProduct, requireDraft } from '@/lib/marketplace/guard'
import {
  PRODUCT_IMAGES_BUCKET, PRODUCT_WITH_IMAGES_COLUMNS, mapProduct, normalizeCoverage,
  validateProductDraft, type ProductDraft, type ProductRow,
} from '@/lib/marketplace/products'

/**
 * MY CLOVER — one product: read, edit, delete. Marketplace M2.
 * Dark behind `marketplace_settings.products_enabled`; ownership enforced by `requireOwnProduct`.
 */

export const runtime = 'nodejs'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  return NextResponse.json({ product: access.product })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  const notDraft = requireDraft(access.product)
  if (notDraft) return notDraft.response

  let body: Partial<ProductDraft>
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  // A PATCH edits what it names and leaves the rest alone — so validation runs against the MERGED
  // draft, not the body. Validating the body alone would let "just toggle worldwide off" pass while
  // leaving the product with no coverage at all, which the schema then refuses with a 500 instead
  // of the field-level message the seller needs.
  const current = access.product
  const merged: ProductDraft = {
    title: body.title !== undefined ? String(body.title).trim() : current.title,
    description: body.description !== undefined
      ? (body.description ? String(body.description).trim() : null)
      : current.description,
    categoryId: body.categoryId !== undefined ? String(body.categoryId) : current.categoryId,
    condition: body.condition !== undefined ? body.condition : current.condition,
    estimatedValueSun: body.estimatedValueSun !== undefined
      ? Number(body.estimatedValueSun)
      : current.estimatedValueSun,
    shipsWorldwide: body.shipsWorldwide !== undefined ? !!body.shipsWorldwide : current.shipsWorldwide,
    shipsTo: body.shipsTo !== undefined
      ? normalizeCoverage(Array.isArray(body.shipsTo) ? body.shipsTo : [])
      : current.shipsTo,
    cashAlternative: body.cashAlternative !== undefined ? !!body.cashAlternative : current.cashAlternative,
  }

  const problems = validateProductDraft(merged)
  if (problems.length) return NextResponse.json({ error: 'invalid', problems }, { status: 400 })

  const db = createAdminClient()

  if (merged.categoryId !== current.categoryId) {
    const { data: category } = await db
      .from('lottery_categories').select('id').eq('id', merged.categoryId).eq('is_active', true).maybeSingle()
    if (!category) return NextResponse.json({ error: 'invalid', problems: ['category'] }, { status: 400 })
  }

  const { data, error } = await db
    .from('products')
    .update({
      category_id: merged.categoryId,
      title: merged.title,
      description: merged.description,
      condition: merged.condition,
      estimated_value_sun: merged.estimatedValueSun,
      ships_worldwide: merged.shipsWorldwide,
      ships_to: merged.shipsTo,
      cash_alternative: merged.cashAlternative,
    })
    .eq('id', id)
    // Re-stating both conditions on the UPDATE itself, not just in the guard above: between the read
    // and the write the row could have been claimed by P1. `.select().single()` then returns no row
    // and this reports a conflict instead of quietly rewriting a listed product's terms.
    .eq('seller_id', access.userId)
    .eq('status', 'draft')
    .select(PRODUCT_WITH_IMAGES_COLUMNS)
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'notDraft' }, { status: 409 })
  return NextResponse.json({ product: mapProduct(data as unknown as ProductRow) })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  const notDraft = requireDraft(access.product)
  if (notDraft) return notDraft.response

  const db = createAdminClient()

  // Read the blob keys BEFORE the row goes, because `ON DELETE CASCADE` takes product_images with
  // it and an orphaned blob has nothing left pointing at it to be found by.
  const { data: images } = await db
    .from('product_images').select('storage_path').eq('product_id', id)

  const { data: deleted, error } = await db
    .from('products')
    .delete()
    .eq('id', id)
    .eq('seller_id', access.userId)
    .eq('status', 'draft')
    .select('id')
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // A delete that deleted nothing is not a success. The row was claimed between the guard and here.
  if (!deleted) return NextResponse.json({ error: 'notDraft' }, { status: 409 })

  const paths = (images ?? []).map((i) => i.storage_path)
  // Best effort, and after the row is gone: a bucket that will not answer must not leave the seller
  // with a product they cannot delete. A leftover blob is inert — it is unreachable and unbilled at
  // this scale — whereas a half-deleted product is a broken record.
  if (paths.length) await db.storage.from(PRODUCT_IMAGES_BUCKET).remove(paths)

  return NextResponse.json({ ok: true })
}
