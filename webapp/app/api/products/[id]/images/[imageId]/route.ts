import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireOwnProduct, requireDraft } from '@/lib/marketplace/guard'
import { PRODUCT_IMAGES_BUCKET } from '@/lib/marketplace/products'

/**
 * MY CLOVER — remove one gallery image. Marketplace M2.
 *
 * The gap the removal leaves is closed by the `product_images_compact_trg` statement trigger, not
 * here: renumbering from the route would be a second round trip that can fail on its own and leave
 * the gallery holding slots 0,1,3,4,5 — five images whose top slot is taken, so the next upload
 * targets a slot that already exists and fails against a gallery that visibly has room.
 */

export const runtime = 'nodejs'

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string; imageId: string }> }) {
  const { id, imageId } = await params

  const access = await requireOwnProduct(id)
  if (!access.ok) return access.response
  const notDraft = requireDraft(access.product)
  if (notDraft) return notDraft.response

  const db = createAdminClient()

  // `.eq('product_id', id)` is the ownership check for the IMAGE: the guard above proved the caller
  // owns the product, and this proves the image belongs to that product. Without it an image id
  // from somebody else's gallery would delete cleanly.
  const { data: deleted, error } = await db
    .from('product_images')
    .delete()
    .eq('id', imageId)
    .eq('product_id', id)
    .select('storage_path')
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // A delete that deleted nothing is a 404, not a success — otherwise the client removes it from
  // the list on screen and the image reappears on the next load.
  if (!deleted) return NextResponse.json({ error: 'notFound' }, { status: 404 })

  // Best effort, after the row: a bucket that will not answer must not block the seller from
  // removing an image. An unreferenced blob is inert; a row pointing at a deleted blob is a broken
  // image on a public page.
  await db.storage.from(PRODUCT_IMAGES_BUCKET).remove([deleted.storage_path])

  const { data: images } = await db
    .from('product_images').select('id, url, sort_order, width, height, bytes')
    .eq('product_id', id).order('sort_order', { ascending: true })

  return NextResponse.json({
    images: (images ?? []).map((i) => ({
      id: i.id, url: i.url, sortOrder: i.sort_order, width: i.width, height: i.height, bytes: i.bytes,
    })),
  })
}
