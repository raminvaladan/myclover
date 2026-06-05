/**
 * MY CLOVER — comment moderation rules (pure, shared by the admin data layer
 * and actions). Mirrors `backend/src/comment/comment-moderation.ts`: the backend
 * ENFORCES these rules at comment-creation time; here we use the same matching to
 * (a) flag existing comments that violate the *current* rules, and (b) normalise
 * the rules before saving them. Keep the two files in sync.
 */

export interface ModerationRules {
  block_links: boolean
  blocked_domains: string[]
  blocked_words: string[]
}

export type ViolationKind = 'link' | 'domain' | 'word'
export interface Violation { kind: ViolationKind; match: string }

export const EMPTY_RULES: ModerationRules = {
  block_links: false,
  blocked_domains: [],
  blocked_words: [],
}

/** Coerce a raw jsonb value into safe, trimmed, de-duped rules. */
export function normalizeRules(raw: unknown): ModerationRules {
  const r = (raw ?? {}) as Record<string, unknown>
  const list = (v: unknown): string[] =>
    Array.isArray(v)
      ? Array.from(new Set(v.map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean)))
      : []
  return {
    block_links: !!r.block_links,
    blocked_domains: list(r.blocked_domains),
    blocked_words: list(r.blocked_words),
  }
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s]+/i
const BARE_DOMAIN_RE =
  /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|net|org|io|co|me|app|dev|xyz|info|biz|tv|gg|link|click|shop|store|online|site|space|fun|ru|ir|de|uk|us|cn|in|tk|ml|ga|cf|to|ly|gl|be|cc|vip|win|bet|live|news|pro)\b(?:\/[^\s]*)?/i

export function hasLink(text: string): boolean {
  return URL_RE.test(text) || BARE_DOMAIN_RE.test(text)
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Whole-word, case-insensitive, Unicode-aware (works for Persian + English). */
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

/** First rule the body violates, or null. Order: links → domains → words. */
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
