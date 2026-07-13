/**
 * MY CLOVER — shared support-ticketing constants & helpers.
 *
 * Pure, importable from both server (API routes) and client (pages). No secrets here.
 */

export const SUPPORT_BUCKET = 'support-attachments'

/** Per-file cap. Supabase enforces min(bucket 50MB, project-global 50MB) too. */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
/** How many files may ride along with a single message. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 6
/** Anti-spam: a user may not have more than this many non-closed tickets at once. */
export const MAX_OPEN_TICKETS_PER_USER = 15

export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number]

export const SUPPORT_STATUSES = ['open', 'in_progress', 'waiting_user', 'resolved', 'closed'] as const
export type SupportStatus = (typeof SUPPORT_STATUSES)[number]

/** MIME allowlist — must stay in sync with the bucket's allowed_mime_types (migration). */
export const SUPPORT_ALLOWED_MIME = new Set<string>([
  'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif',
  'video/mp4', 'video/quicktime', 'video/webm',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv', 'application/csv', 'text/plain',
])

export function isAllowedAttachment(mime: string): boolean {
  return SUPPORT_ALLOWED_MIME.has(mime)
}

/** Coarse kind for rendering/filtering, derived from the MIME type. */
export function attachmentKind(mime: string): 'image' | 'video' | 'document' | 'file' {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (
    mime === 'application/pdf' ||
    mime.includes('word') || mime.includes('excel') || mime.includes('spreadsheet') ||
    mime === 'text/csv' || mime === 'application/csv' || mime === 'text/plain'
  ) return 'document'
  return 'file'
}

/** Pick a localized string out of a {locale: text} JSONB map, with sensible fallbacks. */
export function pickI18n(
  map: Record<string, string> | null | undefined,
  locale: string,
  fallback = '',
): string {
  if (!map) return fallback
  return map[locale] || map['en'] || Object.values(map)[0] || fallback
}

/** Human-readable file size. */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`
  const units = ['KB', 'MB', 'GB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}
