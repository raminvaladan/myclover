import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { normalizeRules } from './comment-moderation'

/**
 * MY CLOVER — admin action REGISTRY (server-only).
 *
 * The single home for the real logic of every "approvable" admin action. Each entry maps an
 * `actionKey` → { capability, describe, target, execute }. The public Server Actions become thin
 * wrappers that call `gateAction(actionKey, payload)` (see gate.ts); when a capability is set to
 * `approval`, the raw payload is queued and `execute(payload, actorId)` runs later — under the
 * APPROVER's session but with `actorId = the original requester` so audit + self-guards stay honest.
 *
 * Rules baked in here (from the design review):
 *  - executors take the actor id explicitly and audit with it (never the approver's id);
 *  - executors RE-READ/RE-RESOLVE anything derived (recipients, balances) at run time — the queued
 *    payload only ever carries raw inputs;
 *  - executors revalidate the right paths regardless of who triggered them.
 */

export type GateResult =
  | { ok: true; pending?: boolean; link?: string; count?: number }
  | { ok: false; error: string }

export interface RegistryEntry {
  capability: string
  describe: (p: any) => string
  target?: (p: any) => { type: string; id: string | null }
  execute: (payload: any, actorId: string) => Promise<GateResult>
}

async function audit(actorId: string, action: string, resource: string, resourceId: string | null, metadata: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: actorId, action, resource, resource_id: resourceId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

/* ════════════════════════════ executors ════════════════════════════ */

/* ── comments (comments.moderate) ── */

async function execCommentSetDeleted(p: { commentId: string; deleted: boolean }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: p.deleted ? new Date().toISOString() : null })
    .eq('id', p.commentId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.deleted ? 'comment.delete' : 'comment.restore', 'comment', p.commentId, {})
  revalidatePath('/admin/comments')
  return { ok: true }
}

async function execCommentSetDeletedInLottery(p: { commentId: string; lotteryId: string; deleted: boolean }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: p.deleted ? new Date().toISOString() : null })
    .eq('id', p.commentId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.deleted ? 'comment.delete' : 'comment.restore', 'comment', p.commentId, { lotteryId: p.lotteryId })
  revalidatePath(`/admin/lotteries/${p.lotteryId}`)
  return { ok: true }
}

async function execCommentBulkSetDeleted(p: { ids: string[]; deleted: boolean }, actorId: string): Promise<GateResult> {
  const clean = Array.from(new Set((p.ids || []).filter(Boolean)))
  if (clean.length === 0) return { ok: false, error: 'No comments selected' }
  if (clean.length > 500) return { ok: false, error: 'Too many selected (max 500)' }
  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: p.deleted ? new Date().toISOString() : null })
    .in('id', clean)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.deleted ? 'comment.delete' : 'comment.restore', 'comment', null, { count: clean.length, bulk: true })
  revalidatePath('/admin/comments')
  return { ok: true }
}

const MAX_BAN_MS = 3650 * 86_400_000
async function execCommentBanUser(p: { userId: string; untilISO: string; reason?: string }, actorId: string): Promise<GateResult> {
  if (!p.userId) return { ok: false, error: 'Missing user' }
  if (p.userId === actorId) return { ok: false, error: 'You cannot mute yourself' }
  const until = new Date(p.untilISO)
  if (isNaN(until.getTime())) return { ok: false, error: 'Invalid date/time' }
  if (until.getTime() <= Date.now()) return { ok: false, error: 'Pick a time in the future' }
  if (until.getTime() > Date.now() + MAX_BAN_MS) return { ok: false, error: 'Ban is too long (max 10 years)' }
  const r = p.reason?.trim() || null
  const { error } = await createAdminClient()
    .from('users')
    .update({ comment_banned_until: until.toISOString(), comment_ban_reason: r })
    .eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'comment.ban', 'comment', p.userId, { until: until.toISOString(), reason: r })
  revalidatePath('/admin/comments')
  return { ok: true }
}

async function execCommentLiftBan(p: { userId: string }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient()
    .from('users')
    .update({ comment_banned_until: null, comment_ban_reason: null })
    .eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'comment.unban', 'comment', p.userId, {})
  revalidatePath('/admin/comments')
  return { ok: true }
}

const MAX_DOMAINS = 200, MAX_WORDS = 500
async function execCommentSaveModeration(
  p: { input: { blockLinks: boolean; blockedDomains: string[]; blockedWords: string[] } },
  actorId: string,
): Promise<GateResult> {
  const rules = normalizeRules({
    block_links: p.input.blockLinks,
    blocked_domains: p.input.blockedDomains,
    blocked_words: p.input.blockedWords,
  })
  if (rules.blocked_domains.length > MAX_DOMAINS) return { ok: false, error: `Too many domains (max ${MAX_DOMAINS})` }
  if (rules.blocked_words.length > MAX_WORDS) return { ok: false, error: `Too many words (max ${MAX_WORDS})` }
  const { error } = await createAdminClient().from('platform_settings').upsert(
    { key: 'comment_moderation', value: rules, updated_at: new Date().toISOString(), updated_by: actorId },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'comment.moderation_update', 'comment', null, {
    blockLinks: rules.block_links, domains: rules.blocked_domains.length, words: rules.blocked_words.length,
  })
  revalidatePath('/admin/comments')
  return { ok: true }
}

/* ── lotteries (lotteries.edit / lotteries.moderate) ── */

async function execLotteryEdit(
  p: { lotteryId: string; creatorId: string; fields: { title?: string; description?: string | null; ticketPriceUsdt?: number; endsAt?: string | null } },
  actorId: string,
): Promise<GateResult> {
  const patch: Record<string, unknown> = {}
  const f = p.fields
  if (f.title !== undefined) {
    const t = f.title.trim()
    if (!t) return { ok: false, error: 'Title cannot be empty' }
    patch.title = t
  }
  if (f.description !== undefined) patch.description = f.description?.trim() || null
  if (f.ticketPriceUsdt !== undefined) {
    if (isNaN(f.ticketPriceUsdt) || f.ticketPriceUsdt < 0) return { ok: false, error: 'Invalid ticket price' }
    patch.ticket_price = Math.round(f.ticketPriceUsdt * 1_000_000)
  }
  if (f.endsAt !== undefined) {
    if (f.endsAt === null || f.endsAt === '') patch.ends_at = null
    else {
      const d = new Date(f.endsAt)
      if (isNaN(d.getTime())) return { ok: false, error: 'Invalid date' }
      patch.ends_at = d.toISOString()
    }
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }
  const { error } = await createAdminClient().from('lotteries').update(patch).eq('id', p.lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'lottery.edit', 'lottery', p.lotteryId, patch)
  revalidatePath(`/admin/lotteries/${p.lotteryId}`)
  revalidatePath('/admin/lotteries')
  if (p.creatorId) revalidatePath(`/admin/users/${p.creatorId}`)
  return { ok: true }
}

async function execLotterySetPinned(p: { lotteryId: string; pinned: boolean }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient()
    .from('lotteries')
    .update({ pinned: p.pinned, pinned_at: p.pinned ? new Date().toISOString() : null })
    .eq('id', p.lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.pinned ? 'lottery.pin' : 'lottery.unpin', 'lottery', p.lotteryId, {})
  revalidatePath(`/admin/lotteries/${p.lotteryId}`)
  revalidatePath('/admin/lotteries')
  return { ok: true }
}

async function execLotterySetHidden(p: { lotteryId: string; hidden: boolean }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient().from('lotteries').update({ hidden: p.hidden }).eq('id', p.lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.hidden ? 'lottery.hide' : 'lottery.unhide', 'lottery', p.lotteryId, {})
  revalidatePath(`/admin/lotteries/${p.lotteryId}`)
  revalidatePath('/admin/lotteries')
  return { ok: true }
}

/* ── broadcast (broadcast.send) ── recipients re-resolved at run time ── */

async function execBroadcast(
  p: { title: string; body: string; audience: 'all' | 'active' | 'creators' | 'pro' },
  actorId: string,
): Promise<GateResult> {
  const title = (p.title || '').trim()
  const body = (p.body || '').trim()
  if (!title) return { ok: false, error: 'Title is required' }
  if (title.length > 120) return { ok: false, error: 'Title too long (max 120)' }
  if (!body) return { ok: false, error: 'Message is required' }
  if (body.length > 1000) return { ok: false, error: 'Message too long (max 1000)' }

  const db = createAdminClient()
  let recips: { id: string }[] | null = null
  let qErr: { message: string } | null = null
  if (p.audience === 'pro') {
    const r = await db.from('profiles').select('id').gt('pro_expires_at', new Date().toISOString())
    recips = r.data; qErr = r.error
  } else {
    let q = db.from('users').select('id')
    if (p.audience === 'active') q = q.eq('status', 'active')
    else if (p.audience === 'creators') q = q.eq('role', 'creator')
    const r = await q
    recips = r.data; qErr = r.error
  }
  if (qErr) return { ok: false, error: qErr.message }

  const ids = (recips || []).map((r) => r.id).filter((id) => id !== actorId)
  if (ids.length === 0) return { ok: false, error: 'No recipients match that audience' }

  const broadcastId = randomUUID()
  const rows = ids.map((uid) => ({
    user_id: uid, type: 'admin_announcement' as const, title, body,
    data: { broadcast_id: broadcastId, audience: p.audience, by: actorId },
  }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error: insErr } = await db.from('notifications').insert(rows.slice(i, i + 500))
    if (insErr) return { ok: false, error: insErr.message }
  }
  await audit(actorId, 'broadcast.send', 'broadcast', broadcastId, { audience: p.audience, count: ids.length, title })
  revalidatePath('/admin/broadcast')
  return { ok: true, count: ids.length }
}

/* ── message a user (users.message) ── */

async function execMessageUser(p: { userId: string; body: string }, actorId: string): Promise<GateResult> {
  const body = (p.body || '').trim()
  if (!body) return { ok: false, error: 'Message is empty' }
  if (body.length > 2000) return { ok: false, error: 'Message too long (max 2000 chars)' }
  if (p.userId === actorId) return { ok: false, error: 'Cannot message yourself' }

  const db = createAdminClient()
  const { data: existing } = await db.from('conversations').select('id')
    .or(`and(participant1.eq.${actorId},participant2.eq.${p.userId}),and(participant1.eq.${p.userId},participant2.eq.${actorId})`)
    .maybeSingle()

  let convId = existing?.id
  if (!convId) {
    const { data: created, error } = await db.from('conversations')
      .insert({ participant1: actorId, participant2: p.userId }).select('id').single()
    if (error) return { ok: false, error: error.message }
    convId = created.id
  }
  const { error: msgErr } = await db.from('messages').insert({ conversation_id: convId, sender_id: actorId, body })
  if (msgErr) return { ok: false, error: msgErr.message }
  await db.from('conversations').update({ last_message: body, last_message_at: new Date().toISOString() }).eq('id', convId)
  await audit(actorId, 'user.message_sent', 'user', p.userId, { conversationId: convId })
  revalidatePath(`/admin/users/${p.userId}`)
  return { ok: true }
}

/* ════════════════════════════ registry ════════════════════════════ */

export const REGISTRY: Record<string, RegistryEntry> = {
  'comment.set_deleted': {
    capability: 'comments.moderate',
    describe: (p) => `${p.deleted ? 'Delete' : 'Restore'} a comment`,
    target: (p) => ({ type: 'comment', id: p.commentId }),
    execute: execCommentSetDeleted,
  },
  'comment.set_deleted_in_lottery': {
    capability: 'comments.moderate',
    describe: (p) => `${p.deleted ? 'Delete' : 'Restore'} a comment`,
    target: (p) => ({ type: 'comment', id: p.commentId }),
    execute: execCommentSetDeletedInLottery,
  },
  'comment.bulk_set_deleted': {
    capability: 'comments.moderate',
    describe: (p) => `${p.deleted ? 'Delete' : 'Restore'} ${(p.ids || []).length} comments`,
    execute: execCommentBulkSetDeleted,
  },
  'comment.ban_user': {
    capability: 'comments.moderate',
    describe: () => `Mute a user’s comments`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execCommentBanUser,
  },
  'comment.lift_ban': {
    capability: 'comments.moderate',
    describe: () => `Lift a user’s comment ban`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execCommentLiftBan,
  },
  'comment.save_moderation': {
    capability: 'comments.moderate',
    describe: () => `Update comment moderation rules`,
    execute: execCommentSaveModeration,
  },
  'lottery.edit': {
    capability: 'lotteries.edit',
    describe: () => `Edit a lottery`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execLotteryEdit,
  },
  'lottery.set_pinned': {
    capability: 'lotteries.moderate',
    describe: (p) => `${p.pinned ? 'Pin' : 'Unpin'} a lottery`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execLotterySetPinned,
  },
  'lottery.set_hidden': {
    capability: 'lotteries.moderate',
    describe: (p) => `${p.hidden ? 'Hide' : 'Unhide'} a lottery`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execLotterySetHidden,
  },
  'broadcast.send': {
    capability: 'broadcast.send',
    describe: (p) => `Send a broadcast to “${p.audience}”`,
    execute: execBroadcast,
  },
  'user.message': {
    capability: 'users.message',
    describe: () => `Message a user`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execMessageUser,
  },
}

export const registryEntry = (key: string): RegistryEntry | undefined => REGISTRY[key]
