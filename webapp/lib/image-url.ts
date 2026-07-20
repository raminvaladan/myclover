/**
 * MY CLOVER — image URL helpers.
 *
 * Cover images are user-uploaded to Supabase Storage at full resolution (seen in the wild at 1–5 MB
 * JPEGs, up to ~7400×4000). Serving those raw into a card grid downloads tens of megabytes and forces
 * the browser to decode full-resolution bitmaps on the main thread — the direct cause of the browse
 * page's slow load and janky scroll. Supabase's image-transformation endpoint (`render/image/public`)
 * resizes and re-encodes on the fly and caches the result at the edge, turning a 5 MB source into ~55 KB.
 *
 * `coverThumb` rewrites a public-object storage URL to that endpoint. Anything that is NOT a Supabase
 * public-object URL (external host, relative path, data: URI) is returned untouched, so it's always safe
 * to wrap a cover URL with it. Existing query params (e.g. the `?v=` cache-buster we append on upload)
 * are preserved.
 *
 * 🩸 Aspect ratio MUST be preserved. Supabase's transformer does NOT scale the second axis when you pass
 * only `width` — a 7418×4000 source came back **800×4000** (horizontally squished), which the card's
 * `object-fit: cover` then rendered as a zoomed-in, distorted slice. Passing `width`+`height`+
 * `resize=contain` fits the image *inside* a size×size box while keeping its real proportions (that same
 * source becomes 1000×539), so the card's own `object-fit: cover` crops it exactly like the raw image did.
 */

const SUPABASE_PUBLIC_OBJECT = '/storage/v1/object/public/'
const SUPABASE_RENDER_IMAGE = '/storage/v1/render/image/public/'

export interface ThumbOptions {
  /** longest-edge bound in px; the image is fit within size×size, aspect ratio preserved, never upscaled. */
  size?: number
  /** JPEG/WebP quality 20–100. */
  quality?: number
}

export function coverThumb(
  url: string | null | undefined,
  { size = 1000, quality = 65 }: ThumbOptions = {},
): string | null {
  if (!url) return null
  // Only public Supabase Storage objects can be transformed; leave everything else exactly as-is.
  if (!url.includes(SUPABASE_PUBLIC_OBJECT)) return url
  const rendered = url.replace(SUPABASE_PUBLIC_OBJECT, SUPABASE_RENDER_IMAGE)
  const sep = rendered.includes('?') ? '&' : '?'
  // resize=contain + a square box = "shrink to fit within size px on the longest edge, keep aspect ratio".
  return `${rendered}${sep}width=${size}&height=${size}&resize=contain&quality=${quality}`
}

/**
 * Link-preview (Open Graph / Twitter) version of an uploaded image: exactly `width`×`height`,
 * cover-cropped and re-encoded (~55 KB). **This is not cosmetic** — full-res covers reach 6001×4001,
 * which EXCEEDS the ~4096px cap Telegram/X/Facebook put on `og:image`; over it, the unfurler silently
 * drops the picture and the card renders text-only. Bounding to 1200×630 (the OG standard, 1.91:1) —
 * or 640×640 for avatars — makes every unfurler accept it. Non-Supabase-object URLs pass through.
 */
export function ogImageUrl(
  url: string | null | undefined,
  width = 1200,
  height = 630,
): string | null {
  if (!url) return null
  if (!url.includes(SUPABASE_PUBLIC_OBJECT)) return url
  const rendered = url.replace(SUPABASE_PUBLIC_OBJECT, SUPABASE_RENDER_IMAGE)
  const sep = rendered.includes('?') ? '&' : '?'
  return `${rendered}${sep}width=${width}&height=${height}&resize=cover&quality=80`
}
