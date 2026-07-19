/**
 * MY CLOVER — image URL helpers.
 *
 * Cover images are user-uploaded to Supabase Storage at full resolution (seen in the wild at 1–5 MB
 * JPEGs). Serving those raw into a card grid downloads tens of megabytes and forces the browser to
 * decode full-resolution bitmaps on the main thread — the direct cause of the browse page's slow load
 * and janky scroll. Supabase's image-transformation endpoint (`render/image/public`) resizes and
 * re-encodes on the fly and caches the result at the edge, turning a 5 MB source into ~140 KB.
 *
 * `coverThumb` rewrites a public-object storage URL to that endpoint. Anything that is NOT a Supabase
 * public-object URL (external host, relative path, data: URI) is returned untouched, so it's always safe
 * to wrap a cover URL with it. Existing query params (e.g. the `?v=` cache-buster we append on upload)
 * are preserved.
 */

const SUPABASE_PUBLIC_OBJECT = '/storage/v1/object/public/'
const SUPABASE_RENDER_IMAGE = '/storage/v1/render/image/public/'

export interface ThumbOptions {
  /** target width in px; the transform scales down to this and never up. */
  width?: number
  /** JPEG/WebP quality 20–100. */
  quality?: number
}

export function coverThumb(
  url: string | null | undefined,
  { width = 800, quality = 65 }: ThumbOptions = {},
): string | null {
  if (!url) return null
  // Only public Supabase Storage objects can be transformed; leave everything else exactly as-is.
  if (!url.includes(SUPABASE_PUBLIC_OBJECT)) return url
  const rendered = url.replace(SUPABASE_PUBLIC_OBJECT, SUPABASE_RENDER_IMAGE)
  const sep = rendered.includes('?') ? '&' : '?'
  return `${rendered}${sep}width=${width}&quality=${quality}`
}
