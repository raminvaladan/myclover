import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireOwnProduct, requireDraft } from '@/lib/marketplace/guard'
import { imageExtension } from '@/lib/upload'
import {
  MAX_PRODUCT_IMAGES, MAX_PRODUCT_IMAGE_BYTES, PRODUCT_IMAGE_MIME, PRODUCT_IMAGE_MAX_DIM,
  PRODUCT_IMAGES_BUCKET,
} from '@/lib/marketplace/products'

/**
 * MY CLOVER — the product gallery: `POST` uploads one image, `PATCH` reorders the whole set.
 * Marketplace M2. Dark behind `marketplace_settings.products_enabled`.
 *
 * ── Why this is not the lottery-cover route with a different bucket ──────────────────────────────
 * `/api/lottery-cover` upserts ONE object at a fixed key, so re-uploading overwrites and there is
 * never more than one. A gallery has to hold up to six, keep them in an order the seller chooses,
 * and let one be removed from the middle. That is three things the cover route cannot do, which is
 * why the plan called it out as genuinely new work rather than a copy.
 *
 * ── The storage key deviates from the plan's `{uid}/{productId}/{n}.webp`, on purpose ────────────
 * `{n}` is the display position, and display position is the one thing about a gallery that CHANGES.
 * A key encoding it would turn every drag-to-reorder into a copy-and-delete of real blobs — six
 * network round trips, non-atomic, and a torn gallery if one fails. So the key carries a uuid and
 * the order lives in `product_images.sort_order`, where it can be permuted in a single statement.
 */

export const runtime = 'nodejs' // sharp is a native module — never Edge

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  const notDraft = requireDraft(access.product)
  if (notDraft) return notDraft.response

  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'fileRequired' }, { status: 400 })
  if (file.size > MAX_PRODUCT_IMAGE_BYTES) return NextResponse.json({ error: 'fileTooBig' }, { status: 400 })
  if (!(PRODUCT_IMAGE_MIME as readonly string[]).includes(file.type)) {
    return NextResponse.json({ error: 'fileType' }, { status: 400 })
  }

  const db = createAdminClient()

  // Count from the DB, not from the product read a moment ago: two uploads racing would both see
  // the stale count. The unique (product_id, sort_order) constraint is the real backstop — it turns
  // the loser of that race into a 409 rather than a seventh image or an overwritten slot.
  const { count, error: countErr } = await db
    .from('product_images').select('id', { count: 'exact', head: true }).eq('product_id', id)
  if (countErr) return NextResponse.json({ error: 'serverError' }, { status: 500 })

  const used = count ?? 0
  if (used >= MAX_PRODUCT_IMAGES) return NextResponse.json({ error: 'galleryFull' }, { status: 409 })

  // Compress and re-encode, mirroring the cover route: animated GIFs are resized in place so the
  // animation survives, everything else becomes WebP. If sharp cannot decode it, fall back to the
  // original bytes so an odd-but-valid upload degrades instead of failing.
  const inputBuffer = Buffer.from(await file.arrayBuffer())
  const isGif = file.type === 'image/gif'
  let body: Buffer, ext: string, contentType: string
  let width: number | null = null, height: number | null = null
  try {
    const pipeline = sharp(inputBuffer, { animated: isGif })
      .resize({ width: PRODUCT_IMAGE_MAX_DIM, height: PRODUCT_IMAGE_MAX_DIM, fit: 'inside', withoutEnlargement: true })
    if (isGif) {
      body = await pipeline.gif().toBuffer()
      ext = 'gif'; contentType = 'image/gif'
    } else {
      body = await pipeline.webp({ quality: 80 }).toBuffer()
      ext = 'webp'; contentType = 'image/webp'
    }
    const meta = await sharp(body, { animated: isGif }).metadata()
    width = meta.width ?? null
    // An animated GIF's reported height is the FILM STRIP — every frame stacked — so dividing by the
    // page count is what gives the height a browser will actually render.
    height = meta.height != null ? Math.round(meta.height / (meta.pages ?? 1)) : null
  } catch {
    body = inputBuffer; ext = imageExtension(file.name); contentType = file.type
  }

  const path = `${access.userId}/${id}/${crypto.randomUUID()}.${ext}`
  const { error: upErr } = await db.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .upload(path, body, { upsert: false, cacheControl: '3600', contentType })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  const { data: pub } = db.storage.from(PRODUCT_IMAGES_BUCKET).getPublicUrl(path)

  const { data: row, error } = await db
    .from('product_images')
    .insert({
      product_id: id,
      storage_path: path,
      url: pub.publicUrl,
      sort_order: used,
      width, height, bytes: body.length,
    })
    .select('id, url, sort_order, width, height, bytes')
    .single()

  if (error || !row) {
    // The row is the record; the blob without it is litter. Clean up so a failed insert does not
    // leave a file nothing references.
    await db.storage.from(PRODUCT_IMAGES_BUCKET).remove([path])
    // 23505 = unique_violation: another upload took this slot first. That is a retry, not a bug.
    const status = error?.code === '23505' ? 409 : 500
    return NextResponse.json({ error: status === 409 ? 'slotTaken' : (error?.message ?? 'serverError') }, { status })
  }

  return NextResponse.json({
    image: {
      id: row.id, url: row.url, sortOrder: row.sort_order,
      width: row.width, height: row.height, bytes: row.bytes,
    },
  }, { status: 201 })
}

/**
 * `PATCH { ids: [...] }` — the gallery's new order, every image listed, cover first.
 *
 * Delegated to `product_images_reorder()` because an order is a PERMUTATION and has to move as one
 * thing: N separate updates leave a window where two images share a slot, and a failure halfway
 * through leaves the gallery torn. The function does it in one statement against a deferred unique
 * constraint, and returns how many rows it touched so this can assert that it actually mutated what
 * it meant to rather than trusting a 200.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  const notDraft = requireDraft(access.product)
  if (notDraft) return notDraft.response

  let body: { ids?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const ids = Array.isArray(body.ids) ? body.ids.map(String) : null
  if (!ids || !ids.length) return NextResponse.json({ error: 'badRequest' }, { status: 400 })
  if (ids.length > MAX_PRODUCT_IMAGES) return NextResponse.json({ error: 'badRequest' }, { status: 400 })

  const db = createAdminClient()
  const { data, error } = await db.rpc('product_images_reorder', { p_product_id: id, p_ids: ids })

  // The function raises check_violation on a partial list, a duplicate, or an id from another
  // product — all of which are "the client sent an order that is not this gallery's".
  if (error) {
    const status = error.code === '23514' ? 400 : 500
    return NextResponse.json({ error: status === 400 ? 'badOrder' : error.message }, { status })
  }
  if (Number(data) !== ids.length) {
    return NextResponse.json({ error: 'badOrder' }, { status: 400 })
  }

  const { data: images } = await db
    .from('product_images').select('id, url, sort_order, width, height, bytes')
    .eq('product_id', id).order('sort_order', { ascending: true })

  return NextResponse.json({
    images: (images ?? []).map((i) => ({
      id: i.id, url: i.url, sortOrder: i.sort_order, width: i.width, height: i.height, bytes: i.bytes,
    })),
  })
}
