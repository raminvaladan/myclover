/**
 * MY CLOVER — comment moderation rules (pure, dependency-free, unit-testable).
 *
 * The admin configures these rules in `platform_settings.comment_moderation`
 * (jsonb). The backend reads them in CommentService.createComment and rejects a
 * comment that violates any rule (block & warn — the user gets a clear message).
 * Keeping the matching logic here (no NestJS / no DB) makes it trivial to reason
 * about and reuse from the webapp's "flagged" detection.
 */

export interface ModerationRules {
  /** Reject any comment that contains a URL / bare domain. */
  block_links: boolean
  /** Reject comments mentioning any of these hosts (case-insensitive substring). */
  blocked_domains: string[]
  /** Reject comments containing any of these words (whole-word, case-insensitive). */
  blocked_words: string[]
}

export type ViolationKind = 'link' | 'domain' | 'word'

export interface Violation {
  kind: ViolationKind
  /** The offending token (a blocked word/domain, or the matched URL). */
  match: string
}

export const EMPTY_RULES: ModerationRules = {
  block_links: false,
  blocked_domains: [],
  blocked_words: [],
}

/** Coerce a raw jsonb value into safe, trimmed rules (defensive against bad data). */
export function normalizeRules(raw: unknown): ModerationRules {
  const r = (raw ?? {}) as Record<string, unknown>
  const list = (v: unknown): string[] =>
    Array.isArray(v)
      ? Array.from(
          new Set(
            v
              .map((x) => String(x ?? '').trim().toLowerCase())
              .filter(Boolean),
          ),
        )
      : []
  return {
    block_links: !!r.block_links,
    blocked_domains: list(r.blocked_domains),
    blocked_words: list(r.blocked_words),
  }
}

/* explicit URLs (http/https/www) + bare domains with a common TLD */
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s]+/i
const BARE_DOMAIN_RE =
  /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|net|org|io|co|me|app|dev|xyz|info|biz|tv|gg|link|click|shop|store|online|site|space|fun|ru|ir|de|uk|us|cn|in|tk|ml|ga|cf|to|ly|gl|be|cc|vip|win|bet|live|news|pro)\b(?:\/[^\s]*)?/i

/** Does the text contain something that looks like a link? */
export function hasLink(text: string): boolean {
  return URL_RE.test(text) || BARE_DOMAIN_RE.test(text)
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whole-word, case-insensitive match. Uses Unicode letter/number boundaries so
 * it works for English *and* Persian/Arabic words, and "class" is not flagged by
 * a blocked "ass". Falls back to substring if the engine lacks lookbehind.
 */
export function matchesWord(text: string, word: string): boolean {
  const w = word.trim()
  if (!w) return false
  try {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(w)}(?![\\p{L}\\p{N}_])`, 'iu')
    return re.test(text)
  } catch {
    return text.toLowerCase().includes(w.toLowerCase())
  }
}

/**
 * Return the first rule the body violates, or null if it's clean.
 * Order: links → blocked domains → blocked words.
 */
export function findFirstViolation(body: string, rules: ModerationRules): Violation | null {
  const text = (body ?? '').toString()
  if (!text.trim()) return null

  if (rules.block_links && hasLink(text)) {
    const m = text.match(URL_RE) || text.match(BARE_DOMAIN_RE)
    return { kind: 'link', match: m ? m[0] : 'link' }
  }

  const lower = text.toLowerCase()
  for (const d of rules.blocked_domains) {
    if (d && lower.includes(d)) return { kind: 'domain', match: d }
  }

  for (const w of rules.blocked_words) {
    if (matchesWord(text, w)) return { kind: 'word', match: w }
  }

  return null
}

/** Clean, non-revealing message shown to the user when their comment is rejected. */
export function userFriendlyMessage(kind: ViolationKind): string {
  switch (kind) {
    case 'link':
      return "Links aren't allowed in comments."
    case 'domain':
      return "Links to that site aren't allowed in comments."
    case 'word':
      return 'Your comment contains a word that isn’t allowed here.'
    default:
      return 'Your comment was rejected by the moderation filter.'
  }
}
