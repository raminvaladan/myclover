import sharp from 'sharp'
import { createAdminClient } from '@/lib/supabase/admin'
import { imageExtension } from '@/lib/upload'

/**
 * MY CLOVER — storing a lottery cover image. SERVER-ONLY: sharp is a native module (Node.js runtime,
 * never Edge) and the write uses the service role.
 *
 * Shared by the two ways a cover gets set — the creator's own upload (`/api/lottery-cover`) and an
 * admin replacing it from the lottery's Edit modal (`/api/admin/lottery-cover`) — so a cover an admin
 * sets is resized, encoded and stored exactly like one the creator set. Each caller does its own
 * authorisation first; nothing here checks who is asking.
 */

export const COVER_BUCKET = 'lottery-images'
export const COVER_MAX_BYTES = 5 * 1024 * 1024
export const COVER_MIME = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']
// Longest-edge cap for the STORED cover. Covers arrive as full-resolution phone photos (measured in the
// wild at 1–5 MB, up to ~7400×4000); storing them raw bloats the bucket and makes the lottery detail page
// download megabytes. The card grid shrinks further via coverThumb, so this only needs to look sharp on
// the detail hero. 1600px WebP@80 turns a 5 MB source into ~100–200 KB.
const MAX_DIM = 1600

/** Why this upload is refused, or null when it is acceptable. */
export function coverFileError(file: File): string | null {
  if (file.size > COVER_MAX_BYTES) return 'Image must be up to 5 MB'
  if (!COVER_MIME.includes(file.type)) return 'Use PNG, JPG, WEBP or GIF'
  return null
}

/**
 * Compress, store at `{ownerId}/{lotteryId}.{ext}` and point `lotteries.cover_image` at it.
 *
 * `ownerId` is the lottery's CREATOR in both callers. The path convention is one folder per creator,
 * so an admin's replacement overwrites the creator's file instead of leaving a second copy under the
 * admin's own id.
 */
export async function storeLotteryCover(
  ownerId: string,
  lotteryId: string,
  file: File,
): Promise<{ url: string } | { error: string }> {
  // Animated GIFs are resized in place (animation preserved); everything else is re-encoded to WebP.
  // If sharp can't decode it, fall back to the original bytes so a corrupt/odd upload degrades to
  // storing it as-is instead of failing.
  const inputBuffer = Buffer.from(await file.arrayBuffer())
  const isGif = file.type === 'image/gif'
  let body: Buffer, ext: string, contentType: string
  try {
    const pipeline = sharp(inputBuffer, { animated: isGif })
      .resize({ width: MAX_DIM, height: MAX_DIM, fit: 'inside', withoutEnlargement: true })
    if (isGif) {
      body = await pipeline.gif().toBuffer()
      ext = 'gif'; contentType = 'image/gif'
    } else {
      body = await pipeline.webp({ quality: 80 }).toBuffer()
      ext = 'webp'; contentType = 'image/webp'
    }
  } catch {
    body = inputBuffer; ext = imageExtension(file.name); contentType = file.type
  }

  // service role (bypasses storage RLS), upsert so a re-upload replaces the file in place
  const db = createAdminClient()
  const path = `${ownerId}/${lotteryId}.${ext}`
  const { error: upErr } = await db.storage
    .from(COVER_BUCKET)
    .upload(path, body, { upsert: true, cacheControl: '3600', contentType })
  if (upErr) return { error: upErr.message }

  // public URL, cache-busted: the path is fixed, so without `?v=` every cache would keep the old image
  const { data: pub } = db.storage.from(COVER_BUCKET).getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`
  const { error: updErr } = await db.from('lotteries').update({ cover_image: url }).eq('id', lotteryId)
  if (updErr) return { error: updErr.message }
  return { url }
}
