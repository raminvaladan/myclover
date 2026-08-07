import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient as createServerClient } from '@/lib/supabase/server'
import type { ChannelInput, SocialSnapshot, TelegramGroupsSnapshot } from './social-types'

// The shapes, the cap and the validator are client-safe and live in social-types.ts; re-exported here
// so a server caller has one import rather than two.
export * from './social-types'

/**
 * MY CLOVER — the founding-creator channel directory (admin, server-only).
 *
 * Two halves, deliberately split:
 *
 *  • The DIRECTORY itself is ordinary admin data, read and written here with the service-role client
 *    like every other admin table. The browser roles have no grant on `social_channels` at all — not
 *    even SELECT — because nothing in the public app reads it.
 *
 *  • The POST is composed by the API, which holds the bot token. `getSnapshot()` asks the API rather
 *    than rebuilding the text here, so the preview an admin reads is produced by the same code the
 *    worker publishes with. A second composer in TypeScript would drift, and a preview that drifts is
 *    worse than no preview: it says something confident and wrong about what thousands of people will see.
 */

function unreachable(message: string): SocialSnapshot {
  return {
    schedule: { enabled: false, intervalDays: 7, lastPostedAt: null, nextDueAt: null },
    channels: [], countryCounts: {}, preview: '', canPublish: false, blockedReason: message,
  }
}

/**
 * The whole panel in one call: schedule, channels, per-country counts and the composed post.
 *
 * Never cached — an admin opening this page is asking what the state is *now*, and a cached
 * "next due in 3 days" would keep saying so after someone pressed Post now.
 */
export async function getSocialSnapshot(): Promise<SocialSnapshot> {
  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return unreachable('Not signed in')

  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  try {
    const res = await fetch(`${base}/api/v1/admin/social/directory`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: 'no-store',
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return unreachable(body?.message || `API answered HTTP ${res.status}`)
    }
    return (await res.json()) as SocialSnapshot
  } catch {
    return unreachable('The application API is unreachable.')
  }
}

/* ───────────────────────── writes (service-role, like every other admin table) ───────────────────────── */

export async function insertChannel(input: ChannelInput, adminId: string) {
  return createAdminClient().from('social_channels').insert({
    url: input.url, title: input.title, country_code: input.countryCode,
    note: input.note, added_by: adminId,
  })
}

export async function updateChannel(id: string, patch: Partial<ChannelInput> & { isActive?: boolean; sortOrder?: number }) {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.url !== undefined) row.url = patch.url
  if (patch.title !== undefined) row.title = patch.title
  if (patch.countryCode !== undefined) row.country_code = patch.countryCode
  if (patch.note !== undefined) row.note = patch.note
  if (patch.isActive !== undefined) row.is_active = patch.isActive
  if (patch.sortOrder !== undefined) row.sort_order = patch.sortOrder
  return createAdminClient().from('social_channels').update(row).eq('id', id)
}

export async function deleteChannel(id: string) {
  return createAdminClient().from('social_channels').delete().eq('id', id)
}

/**
 * Write the schedule, merging into whatever else the settings blob holds.
 *
 * `last_posted_at` is deliberately NOT writable from here: it records what actually happened and is
 * stamped by the publisher. Letting the settings form set it would let an admin move the next-due date
 * by claiming a post that never went out.
 */
export async function saveSchedule(enabled: boolean, intervalDays: number) {
  const db = createAdminClient()
  const { data } = await db.from('platform_settings').select('value').eq('key', 'social_directory').maybeSingle()
  const current = (data?.value || {}) as Record<string, unknown>
  return db.from('platform_settings')
    .update({ value: { ...current, enabled, interval_days: intervalDays } })
    .eq('key', 'social_directory')
}

/* ───────────────────────── group cleanup ───────────────────────── */

/**
 * The groups the bot has been added to, and whether polling is on.
 *
 * Read from the API rather than straight from the table because the polling switch and the offset live
 * in `platform_settings` next to the poller's own state — one reader keeps "what the panel shows" and
 * "what the worker does" from being two different answers.
 */
export async function getTelegramGroups(): Promise<TelegramGroupsSnapshot> {
  const empty = (message: string): TelegramGroupsSnapshot =>
    ({ pollingEnabled: false, offset: 0, groups: [], blockedReason: message })

  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return empty('Not signed in')

  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  try {
    const res = await fetch(`${base}/api/v1/admin/social/groups`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: 'no-store',
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return empty(body?.message || `API answered HTTP ${res.status}`)
    }
    const d = await res.json()
    return { ...d, blockedReason: null } as TelegramGroupsSnapshot
  } catch {
    return empty('The application API is unreachable.')
  }
}

/** Turn the worker's Telegram long-poll on or off. Nothing is received while this is false. */
export async function savePolling(enabled: boolean) {
  const db = createAdminClient()
  const { data } = await db.from('platform_settings').select('value').eq('key', 'telegram_updates').maybeSingle()
  const current = (data?.value || {}) as Record<string, unknown>
  // `offset` is the poller's place in the update stream and is never written from here — resetting it
  // from a settings form would either replay old updates or skip a window of new ones.
  return db.from('platform_settings').update({ value: { ...current, enabled } }).eq('key', 'telegram_updates')
}

/** Per-group switch: does the bot delete this group's join/leave notices? */
export async function saveGroupCleanup(chatId: number, cleanupJoins: boolean) {
  return createAdminClient().from('telegram_groups')
    .update({ cleanup_joins: cleanupJoins, updated_at: new Date().toISOString() })
    .eq('chat_id', chatId)
}

/** Per-group switch: does the bot delete posts authored by a bot other than ours? */
export async function saveGroupBotGuard(chatId: number, guardBots: boolean) {
  return createAdminClient().from('telegram_groups')
    .update({ guard_bots: guardBots, updated_at: new Date().toISOString() })
    .eq('chat_id', chatId)
}
