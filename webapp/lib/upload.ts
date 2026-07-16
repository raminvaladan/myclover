/** Storage-key hygiene for user uploads. */

/** Image extensions allowed in a Storage key — mirrors the MIME allow-lists at the call sites. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

/**
 * The extension to put in a Storage key for an uploaded image, taken from its filename.
 *
 * `name.split('.').pop()` returns everything after the LAST dot, so the result can never
 * contain a dot, so `../` can never be built out of it — traversal was already impossible.
 * What it can still contain is a slash ("a.b/c" yields "b/c"), which would quietly nest the
 * object one level deeper inside the caller's own prefix. That is not a boundary crossing,
 * but the safety of it is accidental; this makes it deliberate. The MIME allow-list each
 * caller already applies does not constrain this — `file.type` and `file.name` are
 * independent fields in a multipart body.
 *
 * Anything unrecognised falls back rather than failing the request, preserving the
 * `|| 'jpg'` behaviour these call sites had before.
 */
export function imageExtension(filename: string, fallback = 'jpg'): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return IMAGE_EXTENSIONS.has(ext) ? ext : fallback
}
