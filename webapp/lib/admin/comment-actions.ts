'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { normalizeRules } from './comment-moderation'

/**
 * MY CLOVER — admin comment-moderation write actions (phase 6).
 *
 * Every export is a Server Action gated by requireAdmin(), writes with the
 * service-role client (RLS bypassed), and records an `audit_logs` row
 * (resource = 'comment'). NOTE: audit_logs.resource_id is a uuid column — pass a
 * real id (comment/user) or null; never a free-form string, or the insert fails.
 */

export type ActionResult = { ok: true } | { ok: false; error: string }

const MAX_BAN_MS = 3650 * 86_400_000 // 10 years
const MAX_DOMAINS = 200
const MAX_WORDS = 500

async function audit(adminId: string, action: string, targetId: string | null, metadata: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: adminId, action, resource: 'comment', resource_id: targetId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

const refresh = () => revalidatePath('/admin/comments')

/* ───────────────── delete / restore ───────────────── */

export async function adminSetCommentDeleted(commentId: string, deleted: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: deleted ? new Date().toISOString() : null })
    .eq('id', commentId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, deleted ? 'comment.delete' : 'comment.restore', commentId, {})
  refresh()
  return { ok: true }
}

/** Delete or restore many comments at once (spam cleanup). */
export async function adminBulkSetCommentsDeleted(ids: string[], deleted: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const clean = Array.from(new Set((ids || []).filter(Boolean)))
  if (clean.length === 0) return { ok: false, error: 'No comments selected' }
  if (clean.length > 500) return { ok: false, error: 'Too many selected (max 500)' }

  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: deleted ? new Date().toISOString() : null })
    .in('id', clean)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, deleted ? 'comment.delete' : 'comment.restore', null, { count: clean.length, bulk: true })
  refresh()
  return { ok: true }
}

/* ───────────────── timed comment ban ───────────────── */

export async function adminBanUserComments(userId: string, untilISO: string, reason?: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!userId) return { ok: false, error: 'Missing user' }
  if (userId === admin.id) return { ok: false, error: 'You cannot mute yourself' }

  const until = new Date(untilISO)
  if (isNaN(until.getTime())) return { ok: false, error: 'Invalid date/time' }
  if (until.getTime() <= Date.now()) return { ok: false, error: 'Pick a time in the future' }
  if (until.getTime() > Date.now() + MAX_BAN_MS) return { ok: false, error: 'Ban is too long (max 10 years)' }

  const r = reason?.trim() || null
  const { error } = await createAdminClient()
    .from('users')
    .update({ comment_banned_until: until.toISOString(), comment_ban_reason: r })
    .eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'comment.ban', userId, { until: until.toISOString(), reason: r })
  refresh()
  return { ok: true }
}

export async function adminLiftCommentBan(userId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('users')
    .update({ comment_banned_until: null, comment_ban_reason: null })
    .eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'comment.unban', userId, {})
  refresh()
  return { ok: true }
}

/* ───────────────── moderation rules ───────────────── */

export interface SaveModerationInput {
  blockLinks: boolean
  blockedDomains: string[]
  blockedWords: string[]
}

export async function adminSaveCommentModeration(input: SaveModerationInput): Promise<ActionResult> {
  const admin = await requireAdmin()
  const rules = normalizeRules({
    block_links: input.blockLinks,
    blocked_domains: input.blockedDomains,
    blocked_words: input.blockedWords,
  })
  if (rules.blocked_domains.length > MAX_DOMAINS) return { ok: false, error: `Too many domains (max ${MAX_DOMAINS})` }
  if (rules.blocked_words.length > MAX_WORDS) return { ok: false, error: `Too many words (max ${MAX_WORDS})` }

  const { error } = await createAdminClient().from('platform_settings').upsert(
    { key: 'comment_moderation', value: rules, updated_at: new Date().toISOString(), updated_by: admin.id },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'comment.moderation_update', null, {
    blockLinks: rules.block_links,
    domains: rules.blocked_domains.length,
    words: rules.blocked_words.length,
  })
  refresh()
  return { ok: true }
}
