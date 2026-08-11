/**
 * MY CLOVER — founding-creator directory: shapes and rules.
 *
 * Pure data and pure functions, importable from BOTH server and client (no server-only imports, no
 * database access) — the same arrangement as `capabilities.ts`, and for the same reason: the admin page
 * is a server component and its panel is a client one, and both need the cap and the shapes.
 *
 * The server-only half — reading the table, calling the API, writing rows — lives in `social.ts`.
 */

export interface SocialChannel {
  id: string
  url: string
  title: string
  countryCode: string
  note: string | null
  isActive: boolean
  sortOrder: number
  createdAt: string
}

export interface SocialSchedule {
  enabled: boolean
  intervalDays: number
  lastPostedAt: string | null
  /** When the next automatic post is due; null when it has never posted (⇒ due immediately). */
  nextDueAt: string | null
}

export interface SocialSnapshot {
  schedule: SocialSchedule
  channels: SocialChannel[]
  /** Active channels per ISO country code — the five-per-country cap, counted rather than remembered. */
  countryCounts: Record<string, number>
  /** The roundup exactly as it would publish right now. */
  preview: string
  canPublish: boolean
  blockedReason: string | null
}

export interface ChannelInput {
  url: string
  title: string
  countryCode: string
  note?: string | null
}

/**
 * The per-country cap the founding-creator campaign announced.
 *
 * Deliberately NOT enforced in software. It is announced policy with judgement attached — an admin may
 * well want a sixth channel in a huge market — so the panel counts and shows it rather than blocking.
 * A hard limit here would be a rule nobody could bend on the day they needed to.
 */
export const FOUNDING_CAP_PER_COUNTRY = 5

/**
 * Normalise and validate a directory entry. Pure, so the same rules run in the form and in the action —
 * the database CHECK constraints are the backstop, not the user experience.
 */
export function validateChannel(input: ChannelInput): { ok: true; value: ChannelInput } | { ok: false; error: string } {
  const url = (input.url || '').trim()
  const title = (input.title || '').trim()
  const countryCode = (input.countryCode || '').trim().toUpperCase()

  if (!/^https?:\/\/(t\.me|telegram\.me)\//i.test(url)) return { ok: false, error: 'The link must be a t.me channel or group URL.' }
  if (!title) return { ok: false, error: 'Give the channel a name — it is what readers see in the post.' }
  if (title.length > 80) return { ok: false, error: 'Name is too long (max 80).' }
  if (!/^[A-Z]{2}$/.test(countryCode)) return { ok: false, error: 'Pick a country.' }
  if ((input.note || '').length > 500) return { ok: false, error: 'Note is too long (max 500).' }

  return { ok: true, value: { url, title, countryCode, note: (input.note || '').trim() || null } }
}

/* ───────────────────────── group cleanup ───────────────────────── */

export interface TelegramGroup {
  chatId: number
  title: string | null
  /** The bot's status in that chat — "administrator" is the only one that can delete anything. */
  botStatus: string | null
  /** Whether the bot deletes that group's join/leave service notices. */
  cleanupJoins: boolean
  /** Whether the bot deletes what a bot OTHER than ours posts. See the caveat on the panel. */
  guardBots: boolean
  /** Whether a member's message carrying a link is deleted. Group admins are exempt. */
  guardLinks: boolean
  /** Whether a bot a member adds is removed from the group on sight. */
  guardBotAdds: boolean
  /** Whether the group's name is locked: members cannot change it, and an admin rename is undone. */
  lockTitle: boolean
  /** The name the group is held to while {@link lockTitle} is on. */
  lockedTitle: string | null
  /** Whether members may add anyone at all. The airtight anti-bot switch, off by default. */
  blockMemberInvites: boolean
  discoveredAt: string
}

export interface TelegramGroupsSnapshot {
  /** Whether the worker is long-polling Telegram at all. Everything below is inert while this is false. */
  pollingEnabled: boolean
  offset: number
  groups: TelegramGroup[]
  blockedReason: string | null
}
