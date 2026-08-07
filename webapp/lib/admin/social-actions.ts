'use server'

import { revalidatePath } from 'next/cache'
import { getAdminContext } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { can } from './capabilities'
import { gateAction } from './gate'
import type { ActionResult } from './actions'
import { insertChannel, updateChannel, deleteChannel, saveSchedule, savePolling, saveGroupCleanup, saveGroupBotGuard } from './social'
import { validateChannel, type ChannelInput } from './social-types'

/**
 * MY CLOVER — Server Actions for the founding-creator directory.
 *
 * Managing the list is an ordinary admin write: gated on `broadcast.telegram`, done with the
 * service-role client, audited. PUBLISHING is not — it goes through `gateAction` like every other
 * action with an audience, so an approval-level admin queues it rather than sending it.
 *
 * The asymmetry is the point. Adding a row to a private table is reversible; a post to thousands of
 * subscribers is not.
 */

const CAP = 'broadcast.telegram'

async function audit(actorId: string, action: string, resourceId: string | null, metadata: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: actorId, action, resource: 'social', resource_id: resourceId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

function refresh() {
  revalidatePath('/admin/social/directory')
}

/** Shared guard: every export below needs the same grant, at `allow` level. */
async function requireSocial(): Promise<{ ok: true; adminId: string } | { ok: false; error: string }> {
  const { admin, access } = await getAdminContext()
  if (!can(access, CAP)) return { ok: false, error: 'You don’t have permission to manage the Telegram channel.' }
  return { ok: true, adminId: admin.id }
}

export async function adminSocialAddChannel(input: ChannelInput): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const parsed = validateChannel(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const { error } = await insertChannel(parsed.value, gate.adminId)
  if (error) {
    // The unique index is on lower(url) — a duplicate is the common case here, and "duplicate key
    // value violates unique constraint" is not a sentence to show anyone.
    if (error.code === '23505') return { ok: false, error: 'That channel is already in the directory.' }
    return { ok: false, error: error.message }
  }
  await audit(gate.adminId, 'social.channel_add', null, { url: parsed.value.url, country: parsed.value.countryCode })
  refresh()
  return { ok: true }
}

export async function adminSocialUpdateChannel(
  id: string,
  patch: Partial<ChannelInput> & { isActive?: boolean },
): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  // Only validate the fields actually being changed — a visibility toggle should not demand a URL.
  if (patch.url !== undefined || patch.title !== undefined || patch.countryCode !== undefined) {
    const parsed = validateChannel({
      url: patch.url ?? 'https://t.me/placeholder',
      title: patch.title ?? 'placeholder',
      countryCode: patch.countryCode ?? 'XX',
      note: patch.note,
    })
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (patch.url !== undefined) patch.url = parsed.value.url
    if (patch.title !== undefined) patch.title = parsed.value.title
    if (patch.countryCode !== undefined) patch.countryCode = parsed.value.countryCode
  }

  const { error } = await updateChannel(id, patch)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.channel_update', id, patch as Record<string, unknown>)
  refresh()
  return { ok: true }
}

export async function adminSocialDeleteChannel(id: string): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const { error } = await deleteChannel(id)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.channel_delete', id, {})
  refresh()
  return { ok: true }
}

/**
 * Turn the recurring post on or off and set its interval.
 *
 * The interval is clamped here as well as in the API. A 0 would make the scheduler consider the post
 * due on every hourly tick — the failure mode is not "posts too often", it is "posts 24 times a day to
 * 5,000 people", and that deserves two independent guards.
 */
export async function adminSocialSaveSchedule(enabled: boolean, intervalDays: number): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const days = Math.round(Number(intervalDays))
  if (!Number.isFinite(days) || days < 1 || days > 365) return { ok: false, error: 'Interval must be between 1 and 365 days.' }

  const { error } = await saveSchedule(enabled, days)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.schedule_update', null, { enabled, intervalDays: days })
  refresh()
  return { ok: true }
}

/** Publish the roundup now. Approvable — same audience, same irreversibility as a hand-written post. */
export async function adminSocialPostNow(): Promise<ActionResult> {
  return gateAction('social.post_directory', {})
}

/* ───────────────────────── group cleanup ───────────────────────── */

/**
 * Turn the worker's Telegram long-poll on or off.
 *
 * This is the switch that decides whether the platform receives ANYTHING from Telegram. Off by default
 * and off unless someone deliberately turns it on — even though what it can receive is narrow (the bot's
 * privacy mode and our allowed_updates list mean member conversation never arrives), "receives nothing"
 * is a property worth having to choose to give up.
 */
export async function adminSocialSetPolling(enabled: boolean): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const { error } = await savePolling(enabled)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.polling_update', null, { enabled })
  revalidatePath('/admin/social/groups')
  return { ok: true }
}

/** Per-group: should the bot delete this group's "X joined" / "X left" notices? */
export async function adminSocialSetGroupCleanup(chatId: number, cleanupJoins: boolean): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const { error } = await saveGroupCleanup(chatId, cleanupJoins)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.group_cleanup', String(chatId), { chatId, cleanupJoins })
  revalidatePath('/admin/social/groups')
  return { ok: true }
}

/**
 * Per-group: should the bot delete what another bot posts?
 *
 * Audited like every other switch that makes the bot delete other people's messages — turning it on is
 * a moderation decision about a live community, and the log is where "who told it to" lives.
 */
export async function adminSocialSetGroupBotGuard(chatId: number, guardBots: boolean): Promise<ActionResult> {
  const gate = await requireSocial()
  if (!gate.ok) return gate

  const { error } = await saveGroupBotGuard(chatId, guardBots)
  if (error) return { ok: false, error: error.message }
  await audit(gate.adminId, 'social.group_bot_guard', String(chatId), { chatId, guardBots })
  revalidatePath('/admin/social/groups')
  return { ok: true }
}
