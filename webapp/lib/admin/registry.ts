import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { normalizeRules } from './comment-moderation'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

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
  | { ok: true; pending?: boolean; link?: string; count?: number; data?: any }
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
      // Require a fully-qualified instant (…Z or ±HH:MM). A naked wall-clock like
      // '2026-07-15T20:00' would be parsed in THIS server's timezone (the host is in France) —
      // the exact bug this guards against. The admin UI converts to a UTC ISO string client-side,
      // so anything reaching here without a zone designator is rejected rather than silently shifted.
      const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(f.endsAt.trim())
      const d = new Date(f.endsAt)
      if (!hasZone || isNaN(d.getTime())) return { ok: false, error: 'Invalid date — must include a timezone offset' }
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
  p: { title: string; body: string; audience: 'all' | 'active' | 'creators' | 'plan' },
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
  if (p.audience === 'plan') {
    const r = await db.from('creator_subscriptions').select('user_id')
      .eq('status', 'active').gt('expires_at', new Date().toISOString())
    recips = (r.data || []).map((s) => ({ id: s.user_id as string })); qErr = r.error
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

/* ── telegram channel post (broadcast.telegram) ── delegated to the API, which holds the token ── */

export interface TelegramPostPayload {
  text: string
  imageUrl?: string
  linkPreview?: boolean
  silent?: boolean
  buttonText?: string
  buttonUrl?: string
}

/**
 * Publish to the public @mycloverwin channel.
 *
 * The work happens in the .NET API rather than here, for the same reason the lottery-lifecycle actions do:
 * the credential lives there. `callEngine` sends the CALLER's JWT, so when an approved request runs it runs
 * under the approver — who holds `broadcast.telegram = allow` and therefore passes the API's capability
 * guard — while `actorId` keeps the audit row pointed at whoever actually asked for the post.
 *
 * A rejection by Telegram comes back as HTTP 200 with `ok:false` (that is the Bot API's shape, preserved by
 * our endpoint), so success is read from the body, never from the status code.
 */
async function execTelegramPost(p: TelegramPostPayload, actorId: string): Promise<GateResult> {
  const text = (p.text || '').trim()
  const image = (p.imageUrl || '').trim()
  if (!text && !image) return { ok: false, error: 'The post is empty' }

  const r = await callEngine('admin/telegram/post', {
    text,
    imageUrl: image || null,
    linkPreview: p.linkPreview !== false,
    silent: p.silent === true,
    buttonText: (p.buttonText || '').trim() || null,
    buttonUrl: (p.buttonUrl || '').trim() || null,
  })
  if (!r.ok) return r

  const posted = r.data as { ok?: boolean; error?: string; messageId?: number; url?: string } | undefined
  if (!posted?.ok) return { ok: false, error: posted?.error || 'Telegram rejected the post' }

  // Store the text, not just the fact: a channel post cannot be recalled, so what went out is the part
  // worth being able to look up later.
  await audit(actorId, 'telegram.post', 'telegram', String(posted.messageId ?? ''), {
    messageId: posted.messageId, url: posted.url, hasImage: !!image, silent: p.silent === true, text,
  })
  revalidatePath('/admin/social/telegram')
  return { ok: true, link: posted.url }
}

/* ── the founding-creator roundup (broadcast.telegram) ── composed by the API at RUN time ── */

/**
 * Publish the directory roundup to the channel.
 *
 * Nothing about the post is queued — only the intent. The API re-reads the directory and composes the
 * text when this executes, which matters for an approvable action: a payload captured at request time
 * could sit in the queue for a day and then publish a list that is already wrong.
 */
async function execSocialPostDirectory(_p: Record<string, never>, actorId: string): Promise<GateResult> {
  const r = await callEngine('admin/social/directory/post')
  if (!r.ok) return r

  const posted = r.data as { ok?: boolean; error?: string; messageId?: number; url?: string } | undefined
  if (!posted?.ok) return { ok: false, error: posted?.error || 'Telegram rejected the post' }

  await audit(actorId, 'social.directory_post', 'social', String(posted.messageId ?? ''), {
    messageId: posted.messageId, url: posted.url,
  })
  revalidatePath('/admin/social/directory')
  return { ok: true, link: posted.url }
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

/* ════════════════════════════ users ════════════════════════════ */
// Identity / money / moderation. Self-guards and balance re-reads use `actorId` — which is the
// ORIGINAL requester when an approved request runs later, never the approver — so the audit trail
// and "can't touch yourself" checks stay honest no matter who clicks approve.

function refreshUser(userId: string) {
  revalidatePath(`/admin/users/${userId}`)
  revalidatePath('/admin/users')
}

/* ── users.edit ── */
async function execUpdateProfile(p: { userId: string; fields: { display_name?: string | null; bio?: string | null } }, actorId: string): Promise<GateResult> {
  const patch: Record<string, unknown> = {}
  if (p.fields?.display_name !== undefined) patch.display_name = p.fields.display_name?.trim() || null
  if (p.fields?.bio !== undefined) patch.bio = p.fields.bio?.trim() || null
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }
  const { error } = await createAdminClient().from('users').update(patch).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.profile_update', 'user', p.userId, patch)
  refreshUser(p.userId)
  return { ok: true }
}

async function execUpdateUsername(p: { userId: string; username: string }, actorId: string): Promise<GateResult> {
  const username = (p.username || '').trim().toLowerCase()
  if (!/^[a-z0-9_]{3,30}$/.test(username)) return { ok: false, error: 'Username must be 3–30 chars: a–z, 0–9, underscore' }
  const db = createAdminClient()
  // bypass the 30-day cooldown trigger (clear the timestamp first; that UPDATE doesn't touch username)
  await db.from('users').update({ username_changed_at: null }).eq('id', p.userId)
  const { error } = await db.from('users').update({ username }).eq('id', p.userId)
  if (error) {
    if (error.code === '23505') return { ok: false, error: 'That username is already taken' }
    return { ok: false, error: error.message }
  }
  await audit(actorId, 'user.username_change', 'user', p.userId, { username })
  refreshUser(p.userId)
  return { ok: true }
}

async function execUpdateEmail(p: { userId: string; email: string }, actorId: string): Promise<GateResult> {
  const email = (p.email || '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'Invalid email address' }
  const db = createAdminClient()
  const { error: authErr } = await db.auth.admin.updateUserById(p.userId, { email, email_confirm: true })
  if (authErr) return { ok: false, error: authErr.message }
  const { error } = await db.from('users').update({ email }).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.email_change', 'user', p.userId, { email })
  refreshUser(p.userId)
  return { ok: true }
}

async function execSetPassword(p: { userId: string; password: string }, actorId: string): Promise<GateResult> {
  if (!p.password || p.password.length < 8) return { ok: false, error: 'Password must be at least 8 characters' }
  const { error } = await createAdminClient().auth.admin.updateUserById(p.userId, { password: p.password })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.password_set', 'user', p.userId, {})
  return { ok: true }
}

async function execSendPasswordReset(p: { userId: string }, actorId: string): Promise<GateResult> {
  const db = createAdminClient()
  const { data: u } = await db.from('users').select('email').eq('id', p.userId).single()
  if (!u?.email) return { ok: false, error: 'User has no email on file' }
  const { data, error } = await db.auth.admin.generateLink({ type: 'recovery', email: u.email })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.password_reset_link', 'user', p.userId, {})
  return { ok: true, link: data.properties?.action_link }
}

/* ── users.role ── promotion to 'admin' is BLOCKED here (owner-only, via the Admin Access hub) ──
   This is a REAL grant, not a label: 'creator' is what CreatorGuard checks before /create and what
   SubscriptionService gates publishing on, so flipping it here genuinely unlocks (or removes)
   lottery hosting. It also stamps provenance + fires the welcome promo, exactly like the three
   self-serve paths (application approve / free invite / paid invite). */
async function execSetRole(p: { userId: string; role: 'user' | 'creator' | 'admin' }, actorId: string): Promise<GateResult> {
  if (p.role === 'admin') return { ok: false, error: 'Promote to admin from Admin Access, not here' }
  if (p.role !== 'user' && p.role !== 'creator') return { ok: false, error: 'Invalid role' }
  if (p.userId === actorId) return { ok: false, error: 'You cannot change your own role' }
  const db = createAdminClient()

  const { data: cur } = await db.from('users').select('role, creator_verified_at').eq('id', p.userId).single()
  if (!cur) return { ok: false, error: 'User not found' }
  if (cur.role === 'admin') return { ok: false, error: 'Change an admin’s role from Admin Access, not here' }

  const patch: Record<string, unknown> = { role: p.role }
  if (p.role === 'creator') {
    // stamp WHEN and HOW they became a creator — creator_source drives the invite-eligibility
    // ("established creator") window, and a manual grant used to leave it NULL like a pre-policy
    // legacy row. Only stamp on the first grant, so a demote+repromote can't reset their seniority.
    if (!cur.creator_verified_at) {
      patch.creator_verified_at = new Date().toISOString()
      patch.creator_source = 'admin'
    }
  }

  const { error } = await db.from('users').update(patch).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.role_change', 'user', p.userId, { role: p.role, from: cur.role })

  // promo: bonus lotteries for a brand-new creator. Best-effort and self-guarding (no-op when the
  // promo is off, they aren't a creator, or they already had one) — the role change is already done.
  let welcomeBonus: unknown = null
  if (p.role === 'creator') {
    try {
      const { data } = await db.rpc('grant_creator_welcome_bonus', { p_user_id: p.userId })
      welcomeBonus = data
    } catch { /* the role grant stands regardless */ }
  }

  refreshUser(p.userId)
  return { ok: true, data: { welcomeBonus } }
}

/* ── users.points ── re-read the balance at run time; the payload only ever carries the delta ── */
async function execAdjustPoints(p: { userId: string; delta: number; note?: string }, actorId: string): Promise<GateResult> {
  if (!Number.isInteger(p.delta) || p.delta === 0) return { ok: false, error: 'Enter a non-zero whole number' }
  const db = createAdminClient()
  const { data: u } = await db.from('users').select('points').eq('id', p.userId).single()
  if (!u) return { ok: false, error: 'User not found' }
  const next = Math.max(0, Number(u.points || 0) + p.delta)
  const { error } = await db.from('users').update({ points: next }).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await db.from('point_transactions').insert({
    user_id: p.userId, points: p.delta, type: 'admin_adjust',
    note: p.note?.trim() || `Admin adjustment (${p.delta > 0 ? '+' : ''}${p.delta})`,
  })
  await audit(actorId, 'user.points_adjust', 'user', p.userId, { delta: p.delta, balance: next, note: p.note?.trim() || null })
  refreshUser(p.userId)
  return { ok: true }
}

/* ════════════════ users.creator_grants — gift lottery hosting capacity ════════════════
   Replaces the old `users.pro` tool, which wrote to the parked legacy `subscriptions` table that
   nothing reads — it painted a PRO pill on this page and granted precisely nothing.
   Two real levers, both creator-only (a regular user has no hosting quota to raise; they need the
   role first), both re-checking the target's role at EXECUTE time so an approval-queued grant can't
   land on someone who has since been demoted:

     grant_plan  — gift a creator_plans package free for N days (an active creator_subscriptions row,
                   price_sun = 0). Raises the MONTHLY CAP, which resets every calendar month.
     grant_bonus — a one-off pile of extra lotteries (creator_lottery_grants), spent only once the
                   monthly cap is gone. This is the "+10 extra lotteries" lever.
     revoke_bonus — take back an unspent gift. */

/** Both grants are for hosting capacity, which only a creator can use. */
async function assertCreator(db: ReturnType<typeof createAdminClient>, userId: string): Promise<string | null> {
  const { data: u } = await db.from('users').select('role').eq('id', userId).maybeSingle()
  if (!u) return 'User not found'
  if (u.role !== 'creator' && u.role !== 'admin')
    return 'Only creators can hold a lottery package — change their role to Creator first.'
  return null
}

async function execGrantPlan(
  p: { userId: string; planCode: string; days: number; note?: string },
  actorId: string,
): Promise<GateResult> {
  const db = createAdminClient()
  const denied = await assertCreator(db, p.userId)
  if (denied) return { ok: false, error: denied }

  const days = Math.round(Number(p.days))
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: 'Days must be a whole number between 1 and 3650' }

  // re-read the plan at execute time — an approval-queued gift must use today's catalog, and
  // is_purchasable is irrelevant for a gift (only is_active decides whether a plan still exists).
  const { data: plan } = await db.from('creator_plans')
    .select('code, name, monthly_lottery_cap, is_active').eq('code', (p.planCode || '').trim()).maybeSingle()
  if (!plan) return { ok: false, error: 'Plan not found' }
  if (!plan.is_active) return { ok: false, error: `The “${plan.name}” plan is hidden — activate it first.` }
  if (plan.code === 'starter') return { ok: false, error: 'Starter is the free base tier every creator already has — gift a paid plan or bonus lotteries instead.' }

  const now = new Date()
  const expires = new Date(now.getTime() + days * 86_400_000).toISOString()

  // One active plan per user (the partial unique index enforces it), and stacking two gifted plans
  // has no meaning — the cap read takes the latest-expiring one. Supersede instead: cancel what's
  // there, then insert. SubscriptionService reads status='active' AND expires_at > now().
  const { error: cancelErr } = await db.from('creator_subscriptions')
    .update({ status: 'cancelled', updated_at: now.toISOString() })
    .eq('user_id', p.userId).eq('status', 'active')
  if (cancelErr) return { ok: false, error: cancelErr.message }

  const { error } = await db.from('creator_subscriptions').insert({
    user_id: p.userId, plan_code: plan.code, status: 'active',
    billing_period: days >= 365 ? 'yearly' : 'monthly',
    price_sun: 0, // gifted — no on-chain payment, so no tx_id
    started_at: now.toISOString(), expires_at: expires,
  })
  if (error) return { ok: false, error: error.message }

  const capText = plan.monthly_lottery_cap == null ? 'unlimited lotteries' : `${plan.monthly_lottery_cap} lotteries`
  await db.from('notifications').insert({
    user_id: p.userId,
    type: 'creator_plan_activated',
    title: `🎁 You've been gifted the ${plan.name} plan`,
    body: `You can now host ${capText} per month for the next ${days} days — on us.`,
    data: { plan_code: plan.code, days, expires_at: expires, gifted: true },
  })

  await audit(actorId, 'user.creator_plan_gift', 'user', p.userId, {
    planCode: plan.code, days, expires, note: p.note?.trim() || null,
  })
  refreshUser(p.userId)
  return { ok: true }
}

async function execGrantBonus(
  p: { userId: string; extra: number; days: number; note?: string },
  actorId: string,
): Promise<GateResult> {
  const db = createAdminClient()
  const denied = await assertCreator(db, p.userId)
  if (denied) return { ok: false, error: denied }

  const extra = Math.round(Number(p.extra))
  const days = Math.round(Number(p.days))
  if (!Number.isInteger(extra) || extra < 1 || extra > 10_000) return { ok: false, error: 'Extra lotteries must be a whole number between 1 and 10,000' }
  if (!Number.isInteger(days) || days < 1 || days > 3650) return { ok: false, error: 'Days must be a whole number between 1 and 3650' }

  const expires = new Date(Date.now() + days * 86_400_000).toISOString()
  const note = p.note?.trim() || null

  const { data: row, error } = await db.from('creator_lottery_grants').insert({
    user_id: p.userId, extra_lotteries: extra, source: 'admin_manual',
    note, granted_by: actorId, expires_at: expires,
  }).select('id').single()
  if (error) return { ok: false, error: error.message }

  await db.from('notifications').insert({
    user_id: p.userId,
    type: 'creator_bonus_granted',
    title: `🎁 ${extra} extra ${extra === 1 ? 'lottery' : 'lotteries'} for you`,
    body: note
      ? `An admin added ${extra} bonus ${extra === 1 ? 'lottery' : 'lotteries'} on top of your monthly plan — use them within ${days} days. Note: ${note}`
      : `An admin added ${extra} bonus ${extra === 1 ? 'lottery' : 'lotteries'} on top of your monthly plan — use them within ${days} days.`,
    data: { grant_id: row.id, extra_lotteries: extra, expires_at: expires, source: 'admin_manual' },
  })

  await audit(actorId, 'user.creator_bonus_grant', 'user', p.userId, { grantId: row.id, extra, days, expires, note })
  refreshUser(p.userId)
  return { ok: true }
}

/** Take back a gift. Only the UNSPENT remainder goes — already-hosted lotteries stay hosted. */
async function execRevokeBonus(p: { userId: string; grantId: string }, actorId: string): Promise<GateResult> {
  const db = createAdminClient()
  const { data: g } = await db.from('creator_lottery_grants')
    .select('id, user_id, extra_lotteries, used_lotteries, revoked_at')
    .eq('id', p.grantId).maybeSingle()
  if (!g) return { ok: false, error: 'Grant not found' }
  if (g.user_id !== p.userId) return { ok: false, error: 'That grant belongs to a different user' }
  if (g.revoked_at) return { ok: false, error: 'That grant is already revoked' }

  const { error } = await db.from('creator_lottery_grants')
    .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', g.id).is('revoked_at', null)
  if (error) return { ok: false, error: error.message }

  await audit(actorId, 'user.creator_bonus_revoke', 'user', p.userId, {
    grantId: g.id, reclaimed: Math.max(0, g.extra_lotteries - g.used_lotteries), used: g.used_lotteries,
  })
  refreshUser(p.userId)
  return { ok: true }
}

/* ── users.moderate ── non-approvable: the gate collapses 'approval' → 'block', so these only ever
   run when the caller has `allow` (incident response can't wait on a queue) ── */
async function execSetStatus(p: { userId: string; status: 'active' | 'suspended' | 'banned' }, actorId: string): Promise<GateResult> {
  if (!['active', 'suspended', 'banned'].includes(p.status)) return { ok: false, error: 'Invalid status' }
  if (p.userId === actorId) return { ok: false, error: 'You cannot change your own status' }
  const db = createAdminClient()
  const { error } = await db.from('users').update({ status: p.status }).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  // GoTrue-level enforcement: a ban blocks login + token refresh and kicks live sessions; active lifts it.
  try {
    if (p.status === 'banned') {
      await db.auth.admin.updateUserById(p.userId, { ban_duration: '876000h' })
      await db.rpc('admin_force_logout', { p_user: p.userId })
    } else if (p.status === 'active') {
      await db.auth.admin.updateUserById(p.userId, { ban_duration: 'none' })
    }
  } catch { /* status flag saved; GoTrue sync is best-effort */ }
  await audit(actorId, 'user.status_change', 'user', p.userId, { status: p.status })
  refreshUser(p.userId)
  return { ok: true }
}

async function execForceLogout(p: { userId: string }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient().rpc('admin_force_logout', { p_user: p.userId })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.force_logout', 'user', p.userId, {})
  refreshUser(p.userId)
  return { ok: true }
}

async function execTerminateSession(p: { userId: string; sessionId: string }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient().rpc('admin_terminate_session', { p_session: p.sessionId })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.session_terminate', 'user', p.userId, { sessionId: p.sessionId })
  refreshUser(p.userId)
  return { ok: true }
}

async function execTerminateAllSessions(p: { userId: string }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient().rpc('admin_force_logout', { p_user: p.userId })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.sessions_terminate_all', 'user', p.userId, {})
  refreshUser(p.userId)
  return { ok: true }
}

/* ── users.funds ── */
async function execSetWithdrawalDisabled(p: { userId: string; disabled: boolean }, actorId: string): Promise<GateResult> {
  const { error } = await createAdminClient().from('users').update({ withdrawal_disabled: !!p.disabled }).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, p.disabled ? 'user.withdrawal_disable' : 'user.withdrawal_enable', 'user', p.userId, {})
  refreshUser(p.userId)
  return { ok: true }
}

async function execSetFrozen(p: { userId: string; amountUsdt: number }, actorId: string): Promise<GateResult> {
  if (isNaN(p.amountUsdt) || p.amountUsdt < 0) return { ok: false, error: 'Enter a non-negative amount' }
  const sun = Math.round(p.amountUsdt * 1_000_000)
  const { error } = await createAdminClient().from('users').update({ frozen_amount: sun }).eq('id', p.userId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'user.freeze_set', 'user', p.userId, { frozenUsdt: p.amountUsdt })
  refreshUser(p.userId)
  return { ok: true }
}

/* ════════════════════════ lottery lifecycle (on-chain) ════════════════════════ */
// Delegated to the NestJS engine with the CALLER's JWT (signing stays in the Go wallet service).
// When an approved request runs, the caller is the APPROVER — who holds `lotteries.lifecycle = allow`,
// so the backend CapabilityGuard lets it through; a direct call by an approval-level admin is 403.

async function callEngine(path: string, body?: object): Promise<GateResult> {
  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in' }
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  try {
    const res = await fetch(`${base}/api/v1/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data.message || data.error || `Engine error ${res.status}` }
    return { ok: true, data }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Lottery engine unreachable' }
  }
}

async function execLotteryDraw(p: { lotteryId: string }, actorId: string): Promise<GateResult> {
  const r = await callEngine(`lottery/admin/${p.lotteryId}/draw`)
  if (r.ok) {
    await audit(actorId, 'lottery.force_draw', 'lottery', p.lotteryId, {})
    revalidatePath(`/admin/lotteries/${p.lotteryId}`)
    revalidatePath('/admin/lotteries')
  }
  return r
}

async function execLotteryCancel(p: { lotteryId: string }, actorId: string): Promise<GateResult> {
  const r = await callEngine(`lottery/admin/${p.lotteryId}/cancel`)
  if (r.ok) {
    await audit(actorId, 'lottery.cancel', 'lottery', p.lotteryId, {})
    revalidatePath(`/admin/lotteries/${p.lotteryId}`)
    revalidatePath('/admin/lotteries')
  }
  return r
}

/* ════════════════════════════ finance (finance.settings) ════════════════════════════ */
// On-chain ops (generate/set-active/delete/sweep) are delegated to the .NET admin-finance endpoints
// with the caller's JWT; settings are written straight to platform_settings.
//
// There is deliberately NO withdraw action. Money leaves the treasury only through `finance.sweep`,
// which pays the cold address already registered for that role — a compromised admin session can never
// name its own destination in a single request. Changing a registered cold address is therefore the
// action worth watching, and it raises a `crit` security alert before the write lands.

export type SweepRole = 'platform_fee' | 'pro'

const SWEEP_ROLES: SweepRole[] = ['platform_fee', 'pro']
const ROLE_LABEL: Record<SweepRole, string> = { platform_fee: 'platform-fee', pro: 'Pro' }

/** platform_settings keys per role — platform_fee keeps the original un-prefixed names. */
const ROLE_KEYS: Record<SweepRole, { cold: string; threshold: string; reserve: string; auto: string }> = {
  platform_fee: {
    cold: 'cold_wallet_address', threshold: 'sweep_threshold_usdt',
    reserve: 'sweep_reserve_usdt', auto: 'auto_sweep_enabled',
  },
  pro: {
    cold: 'pro_cold_wallet_address', threshold: 'pro_sweep_threshold_usdt',
    reserve: 'pro_sweep_reserve_usdt', auto: 'pro_auto_sweep_enabled',
  },
}

/** Per-wallet cold-storage config. Every field is optional — only what's present is written. */
export interface RoleSettingsInput {
  coldWalletAddress?: string | null
  sweepThreshold?: number
  sweepReserve?: number
  autoSweepEnabled?: boolean
}

export interface SaveSettingsInput {
  platform_fee?: RoleSettingsInput
  pro?: RoleSettingsInput
  /** Per-game wallet sweep policy, keyed by game SLUG (e.g. `backgammon`). Keys are derived, not listed,
   *  so a game shipped later needs no change here. */
  games?: Record<string, RoleSettingsInput>
  gasLowThresholdTrx?: number
  trxUsdRate?: number
  autoAlertEnabled?: boolean
}

/* ════════════════════════ fee console (marketplace F1, finance.fees) ════════════════════════ */

export interface SaveFeesInput {
  lottery?: { platformPercent: number; creatorPercent: number; winnersPercent: number; referralBoostPercent: number }
  productLottery?: { platformPercent: number; creatorPercent: number }
  auction?: { commissionPercent: number }
  games?: { matchRakeBps?: number; tournamentRakeBps?: number; tournamentCreatorFeeBps?: number }
}

/** bps outside 0..2000 is a typo — the same bound `TournamentSettings.Bounded` applies. */
const MAX_FEE_BPS = 2000

/** A shallow copy of a jsonb value as an object. Anything else (null, array, scalar) reads as empty,
 *  so a malformed settings row is rebuilt from scratch rather than spread-crashing mid-write. */
const asObject = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {}

/**
 * Change what the platform, creators and winners each take.
 *
 * ── The two things this has to get right ─────────────────────────────────────────────────────────
 *
 * **1. It must refuse what the backend would silently ignore.** `TournamentSettings.From()` reads
 * `creator_fee_bps` through BOTH the 0..2000 bound and `max_creator_fee_bps`, and on a violation it
 * does not clamp — it falls back to the DEFAULT. So a console that accepted a host share above the
 * ceiling would save a number, show it saved, and the platform would quietly keep using 10%. A knob
 * that appears to work and doesn't is worse than one that refuses.
 *
 * **2. It writes `games_settings` IN PLACE**, merging into the existing jsonb rather than replacing
 * it — that key carries capacities, windows, prize splits and the master switch, none of which this
 * console owns. A whole-object write here would silently reset the games section.
 *
 * The `lotteries` sum-to-100 CHECK is validated here so the operator gets a sentence naming the
 * field, and again by the `fee_settings_guard` trigger so nothing can reach the column that would
 * later fail at a creator's INSERT.
 */
async function execSaveFees(p: { input: SaveFeesInput }, actorId: string): Promise<GateResult> {
  const input = p.input || {}
  if (!input.lottery && !input.productLottery && !input.auction && !input.games) {
    return { ok: false, error: 'Nothing to update' }
  }
  const db = createAdminClient()

  const pct = (v: number, label: string): string | null => {
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || n > 100) return `${label} must be between 0 and 100.`
    if (Math.round(n) !== n) return `${label} must be a whole percent.`
    return null
  }
  const bps = (v: number, label: string): string | null => {
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || n > MAX_FEE_BPS) return `${label} must be between 0 and ${MAX_FEE_BPS} bps (0–${MAX_FEE_BPS / 100}%).`
    if (Math.round(n) !== n) return `${label} must be a whole number of basis points.`
    return null
  }

  /* ── fee_settings: lottery / product lottery / auction ── */
  const { data: curFee } = await db.from('platform_settings').select('value').eq('key', 'fee_settings').maybeSingle()
  const feeValue: Record<string, unknown> = asObject(curFee?.value)
  const changed: Record<string, unknown> = {}

  if (input.lottery) {
    const l = input.lottery
    const err = pct(l.platformPercent, 'Lottery platform share')
      || pct(l.creatorPercent, 'Lottery creator share')
      || pct(l.winnersPercent, 'Lottery winners share')
      || pct(l.referralBoostPercent, 'Referral boost')
    if (err) return { ok: false, error: err }
    const sum = l.platformPercent + l.creatorPercent + l.winnersPercent
    if (sum !== 100) {
      return { ok: false, error: `The lottery split must add up to 100% — platform ${l.platformPercent} + creator ${l.creatorPercent} + winners ${l.winnersPercent} = ${sum}%.` }
    }
    feeValue.lottery = {
      platform_percent: l.platformPercent, creator_percent: l.creatorPercent,
      winners_percent: l.winnersPercent, referral_boost_percent: l.referralBoostPercent,
    }
    changed.lottery = feeValue.lottery
  }

  if (input.productLottery) {
    const p2 = input.productLottery
    const err = pct(p2.platformPercent, 'Product-lottery platform share') || pct(p2.creatorPercent, 'Product-lottery creator share')
    if (err) return { ok: false, error: err }
    const sum = p2.platformPercent + p2.creatorPercent
    if (sum !== 100) {
      // The prize is the product, so there is no winners share to absorb a remainder.
      return { ok: false, error: `The product-lottery split must add up to 100% — platform ${p2.platformPercent} + creator ${p2.creatorPercent} = ${sum}%. There is no winners share: the prize is the product.` }
    }
    feeValue.product_lottery = { platform_percent: p2.platformPercent, creator_percent: p2.creatorPercent }
    changed.product_lottery = feeValue.product_lottery
  }

  if (input.auction) {
    const err = pct(input.auction.commissionPercent, 'Auction commission')
    if (err) return { ok: false, error: err }
    feeValue.auction = { commission_percent: input.auction.commissionPercent }
    changed.auction = feeValue.auction
  }

  if (Object.keys(changed).length > 0) {
    const { error } = await db.from('platform_settings').upsert(
      { key: 'fee_settings', value: feeValue, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'key' },
    )
    // The trigger's message is already written for a human; surface it rather than a generic failure.
    if (error) return { ok: false, error: error.message }
  }

  /* ── games_settings: merged in place, never replaced ── */
  if (input.games) {
    const g = input.games
    const { data: curGames } = await db.from('platform_settings').select('value').eq('key', 'games_settings').maybeSingle()
    const gv: Record<string, unknown> = asObject(curGames?.value)
    const tv: Record<string, unknown> = asObject(gv.tournaments)

    const err = (g.matchRakeBps !== undefined ? bps(g.matchRakeBps, 'Match rake') : null)
      || (g.tournamentRakeBps !== undefined ? bps(g.tournamentRakeBps, 'Tournament rake') : null)
      || (g.tournamentCreatorFeeBps !== undefined ? bps(g.tournamentCreatorFeeBps, 'Tournament host fee') : null)
    if (err) return { ok: false, error: err }

    if (g.tournamentCreatorFeeBps !== undefined) {
      // The ceiling is NOT edited here — it is the platform's own policy bound. Read it live.
      const ceiling = Number(tv.max_creator_fee_bps ?? 1000)
      if (g.tournamentCreatorFeeBps > ceiling) {
        return {
          ok: false,
          error: `The tournament host fee (${(g.tournamentCreatorFeeBps / 100).toFixed(2)}%) is above the platform ceiling of ${(ceiling / 100).toFixed(2)}%. The backend would ignore it and keep using the default, so it is refused here instead of appearing to save.`,
        }
      }
      tv.creator_fee_bps = g.tournamentCreatorFeeBps
      changed.tournament_creator_fee_bps = g.tournamentCreatorFeeBps
    }
    if (g.tournamentRakeBps !== undefined) { tv.rake_bps = g.tournamentRakeBps; changed.tournament_rake_bps = g.tournamentRakeBps }
    if (g.matchRakeBps !== undefined) { gv.default_rake_bps = g.matchRakeBps; changed.match_rake_bps = g.matchRakeBps }
    gv.tournaments = tv

    const { error } = await db.from('platform_settings').upsert(
      { key: 'games_settings', value: gv, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'key' },
    )
    if (error) return { ok: false, error: error.message }
  }

  await audit(actorId, 'finance.fees_update', 'settings', null, changed)

  // An info alert, not a warn: nothing is wrong, but "who changed the house's cut, and when" is
  // exactly the question that gets asked months later with no way to answer it. The audit row is the
  // record; this is the part somebody actually sees.
  try {
    await db.from('admin_alerts').insert({
      level: 'info',
      category: 'finance',
      title: 'Platform fee splits changed',
      detail: 'New entities created from now on will carry the new split. Lotteries, tournaments and auctions that already exist keep the terms they were created with.',
      data: changed,
      source: 'admin',
      status: 'open',
    })
  } catch { /* an alert must never fail the action it is reporting */ }

  revalidatePath('/admin/finance')
  revalidatePath('/admin/finance/fees')
  return { ok: true }
}

const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

function refreshFinance() {
  revalidatePath('/admin/finance')
  revalidatePath('/admin/finance/settings')
}

// audit_logs.resource_id is a uuid column → only a wallet row id is safe to pass there; tx hashes
// and role strings go in metadata with resource_id = null (mirrors network-actions.ts).
/**
 * 🩸 `games_escrow` was once refused here while the engine accepted it — this guard listed two roles
 * and the controller listed three, so the one wallet a staked match cannot start without was the one
 * wallet the panel would not mint. The engine is the authority on which roles exist; this only has to
 * agree with it.
 *
 * Phase 10 replaced the enumeration with the same SHAPE the engine and the DB CHECK now use, which is
 * what stops the two lists from drifting again: a per-game wallet is `{game_slug}_wallet`, so shipping
 * chess needs no edit in any of the three places.
 *
 * Game wallets remain absent from `SWEEP_ROLES`, and must stay absent: that route's rule is "move the
 * balance", which is true of a platform-fee wallet and false of one holding stakes in transit. They
 * sweep through `finance.sweep_game`, which subtracts what is owed first.
 */
const GAME_WALLET_ROLE = /^[a-z][a-z0-9_]*_wallet$/
const isGeneratableRole = (r: string) => r === 'platform_fee' || r === 'pro' || GAME_WALLET_ROLE.test(r)

async function execGenerateWallet(p: { role: string; label?: string }, actorId: string): Promise<GateResult> {
  if (!p.role || !isGeneratableRole(p.role)) return { ok: false, error: 'Invalid role' }
  const r = await callEngine('admin/finance/wallets/generate', { role: p.role, label: p.label })
  if (r.ok) { await audit(actorId, 'finance.wallet_generate', 'finance', r.data?.walletId ?? null, { role: p.role, address: r.data?.address }); refreshFinance() }
  return r
}

async function execSetActiveWallet(p: { id: string; role: 'platform_fee' | 'pro' }, actorId: string): Promise<GateResult> {
  const r = await callEngine('admin/finance/wallets/set-active', { id: p.id, role: p.role })
  if (r.ok) { await audit(actorId, 'finance.wallet_set_active', 'finance', p.id, { role: p.role }); refreshFinance() }
  return r
}

async function execDeleteWallet(p: { id: string; role: 'platform_fee' | 'pro' }, actorId: string): Promise<GateResult> {
  if (p.role !== 'platform_fee' && p.role !== 'pro') return { ok: false, error: 'Invalid role' }
  const r = await callEngine('admin/finance/wallets/delete', { id: p.id, role: p.role })
  if (r.ok) { await audit(actorId, 'finance.wallet_delete', 'finance', p.id, { role: p.role }); refreshFinance() }
  return r
}

// The ONLY outbound money path. `role` selects which treasury wallet drains; the destination is read
// server-side from that role's saved cold address and is never part of this payload. A queued request
// created before Pro sweeping existed carries no role — it meant the platform-fee wallet.
async function execSweepNow(p: { role?: SweepRole; amountUsdt?: number }, actorId: string): Promise<GateResult> {
  const role = p.role ?? 'platform_fee'
  if (!SWEEP_ROLES.includes(role)) return { ok: false, error: 'Invalid role' }
  if (p.amountUsdt != null && (!Number.isFinite(p.amountUsdt) || p.amountUsdt <= 0)) return { ok: false, error: 'Invalid amount' }
  const r = await callEngine('admin/finance/sweep', p.amountUsdt != null ? { role, amountUsdt: p.amountUsdt } : { role })
  if (r.ok) { await audit(actorId, 'finance.sweep', 'finance', null, { role, txHash: r.data?.tx_hash, amount: r.data?.amount_usdt, to: r.data?.to }); refreshFinance() }
  return r
}

/**
 * Sweep a per-game wallet's accrued rake. Separate action from `finance.sweep` because the two obey
 * different rules, and an approval queue entry should say which one it is: this one can only ever move
 * the part of the balance that is above what the wallet owes settling winners, computed server-side
 * from `game_wallet_accounting()`. Neither the amount nor the destination in this payload can widen
 * that — the destination is not in the payload at all.
 */
async function execSweepGameNow(p: { game: string; amount?: number }, actorId: string): Promise<GateResult> {
  const game = (p.game || '').trim()
  if (!game || !/^[a-z][a-z0-9_]*$/.test(game)) return { ok: false, error: 'Invalid game' }
  if (p.amount != null && (!Number.isFinite(p.amount) || p.amount <= 0)) return { ok: false, error: 'Invalid amount' }
  const r = await callEngine('admin/finance/sweep/game', p.amount != null ? { game, amount: p.amount } : { game })
  if (r.ok) {
    await audit(actorId, 'finance.sweep_game', 'finance', null, { game, txHash: r.data?.tx_hash, amount: r.data?.amount, to: r.data?.to })
    refreshFinance()
    revalidatePath('/admin/games/finance')
  }
  return r
}

/**
 * Re-pointing a cold address is the one settings write that can move where money ends up, so it is
 * announced in `admin_alerts` BEFORE the new value lands. Raising first means a failure to record the
 * alert aborts the change — a silent redirect is never possible. First-time setup is routine (`info`);
 * replacing an address that was already registered is the shape an attacker's first move takes (`crit`).
 */
async function raiseColdAddressAlert(
  db: ReturnType<typeof createAdminClient>,
  role: SweepRole, from: string | null, to: string, actorId: string,
): Promise<string | null> {
  const replacing = !!from
  const { error } = await db.from('admin_alerts').insert({
    level: replacing ? 'crit' : 'info',
    category: 'security',
    source: 'manual',
    title: replacing
      ? `🔐 ${ROLE_LABEL[role]} cold wallet address CHANGED`
      : `🔐 ${ROLE_LABEL[role]} cold wallet address set`,
    detail: replacing
      ? `The sweep destination for the ${ROLE_LABEL[role]} wallet was re-pointed from ${from} to ${to || '(cleared)'}. If you did not do this, treat the admin account as compromised: every future sweep pays the new address.`
      : `The sweep destination for the ${ROLE_LABEL[role]} wallet is now ${to}.`,
    data: { role, from, to, changed_by: actorId },
  })
  return error ? error.message : null
}

async function execSaveSettings(p: { input: SaveSettingsInput }, actorId: string): Promise<GateResult> {
  const input = p.input || {}
  const db = createAdminClient()
  const updates: { key: string; value: string | number | boolean }[] = []

  // ── per-role cold storage ──
  for (const role of SWEEP_ROLES) {
    const r = input[role]
    if (!r) continue
    const k = ROLE_KEYS[role]

    if (r.coldWalletAddress !== undefined) {
      const addr = (r.coldWalletAddress || '').trim()
      if (addr && !TRON_ADDR.test(addr)) return { ok: false, error: `Invalid TRON address for the ${ROLE_LABEL[role]} cold wallet` }

      const { data: cur } = await db.from('platform_settings').select('value').eq('key', k.cold).maybeSingle()
      const prev = typeof cur?.value === 'string' && cur.value.trim() ? cur.value.trim() : null
      if (prev !== (addr || null)) {
        const alertErr = await raiseColdAddressAlert(db, role, prev, addr, actorId)
        if (alertErr) return { ok: false, error: `Could not record the security alert (${alertErr}) — the cold address was NOT changed.` }
        updates.push({ key: k.cold, value: addr }) // '' clears it (getSettings treats empty as unset)
      }
    }

    const roleNums: [keyof RoleSettingsInput, string][] = [
      ['sweepThreshold', k.threshold],
      ['sweepReserve', k.reserve],
    ]
    for (const [field, key] of roleNums) {
      const v = r[field]
      if (v === undefined) continue
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0 || n > 1e12) return { ok: false, error: `Invalid value for ${key.replace(/_/g, ' ')}` }
      updates.push({ key, value: n })
    }

    if (r.autoSweepEnabled !== undefined) updates.push({ key: k.auto, value: !!r.autoSweepEnabled })
  }

  // ── per-game wallets ──
  // Same four knobs and the same alert-before-write rule as a treasury role: re-pointing where money
  // ends up is the write worth announcing, whichever wallet it is.
  for (const [slug, r] of Object.entries(input.games || {})) {
    if (!/^[a-z][a-z0-9_]*$/.test(slug)) return { ok: false, error: `Invalid game slug "${slug}"` }
    const role = `${slug}_wallet`

    if (r.coldWalletAddress !== undefined) {
      const addr = (r.coldWalletAddress || '').trim()
      if (addr && !TRON_ADDR.test(addr)) return { ok: false, error: `Invalid TRON address for the ${slug} wallet destination` }
      const key = `${role}_cold_wallet_address`
      const { data: cur } = await db.from('platform_settings').select('value').eq('key', key).maybeSingle()
      const prev = typeof cur?.value === 'string' && cur.value.trim() ? cur.value.trim() : null
      if (prev !== (addr || null)) {
        const { error } = await db.from('admin_alerts').insert({
          level: prev ? 'crit' : 'info',
          category: 'security',
          source: 'manual',
          title: prev ? `🔐 ${slug} wallet sweep destination CHANGED` : `🔐 ${slug} wallet sweep destination set`,
          detail: prev
            ? `The sweep destination for the ${slug} wallet was re-pointed from ${prev} to ${addr || '(cleared)'}. If you did not do this, treat the admin account as compromised: every future rake sweep pays the new address.`
            : `The sweep destination for the ${slug} wallet is now ${addr}.`,
          data: { role, from: prev, to: addr, changed_by: actorId },
        })
        if (error) return { ok: false, error: `Could not record the security alert (${error.message}) — the destination was NOT changed.` }
        updates.push({ key, value: addr })
      }
    }

    for (const [field, key] of [
      ['sweepThreshold', `${role}_sweep_threshold`],
      ['sweepReserve', `${role}_sweep_reserve`],
    ] as [keyof RoleSettingsInput, string][]) {
      const v = r[field]
      if (v === undefined) continue
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0 || n > 1e12) return { ok: false, error: `Invalid value for ${key.replace(/_/g, ' ')}` }
      updates.push({ key, value: n })
    }

    if (r.autoSweepEnabled !== undefined) updates.push({ key: `${role}_auto_sweep_enabled`, value: !!r.autoSweepEnabled })
  }

  // ── platform-wide ──
  const numFields: [keyof SaveSettingsInput, string, number, number][] = [
    ['gasLowThresholdTrx', 'gas_low_threshold_trx', 0, 1e9],
    ['trxUsdRate', 'trx_usd_rate', 0, 1e6],
  ]
  for (const [k, key, min, max] of numFields) {
    const v = input[k]
    if (v === undefined) continue
    const n = Number(v)
    if (!Number.isFinite(n) || n < min || n > max) return { ok: false, error: `Invalid value for ${key.replace(/_/g, ' ')}` }
    updates.push({ key, value: n })
  }
  if (input.autoAlertEnabled !== undefined) updates.push({ key: 'auto_alert_enabled', value: !!input.autoAlertEnabled })

  if (updates.length === 0) return { ok: false, error: 'Nothing to update' }

  for (const u of updates) {
    const { error } = await db.from('platform_settings').upsert(
      { key: u.key, value: u.value, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'key' },
    )
    if (error) return { ok: false, error: error.message }
  }
  await audit(actorId, 'finance.settings_update', 'finance', null, { keys: updates.map((u) => u.key) })
  refreshFinance()
  return { ok: true }
}

/* ════════════════════ draw control room (Phase 6) ════════════════════ */
// Force-reveal / recover / retry-payout are ON-CHAIN draw actions → delegated to the .NET engine with the
// CALLER's JWT (the backend CapabilityGuard re-checks lotteries.lifecycle, so an approval-level admin's
// direct API call is 403; an approved request runs under the approver, who holds `allow`). The draw KNOBS
// are written straight to platform_settings (like finance settings), gated by lotteries.draw_config.

async function execDrawForceReveal(p: { lotteryId: string }, actorId: string): Promise<GateResult> {
  const r = await callEngine(`admin/draws/${p.lotteryId}/reveal`)
  if (r.ok) {
    await audit(actorId, 'draw.force_reveal', 'lottery', p.lotteryId, { result: r.data })
    revalidatePath(`/admin/draws/${p.lotteryId}`)
    revalidatePath('/admin/draws')
  }
  return r
}

async function execDrawRetryPayouts(p: { lotteryId: string }, actorId: string): Promise<GateResult> {
  const r = await callEngine(`admin/draws/${p.lotteryId}/retry-payouts`)
  if (r.ok) {
    await audit(actorId, 'draw.retry_payouts', 'lottery', p.lotteryId, { paid: r.data?.paid, pending: r.data?.pending })
    revalidatePath(`/admin/draws/${p.lotteryId}`)
    revalidatePath('/admin/draws')
  }
  return r
}

export interface DrawSettingsInput {
  pointsBoostMax?: number
  pointsHalfBoost?: number
  userWeightCapPercent?: number
  countdownSeconds?: number
}

// Read-modify-write the single draw_settings jsonb blob (keeps any unknown keys). The min/max mirror the
// backend clamps in DrawSettings.FromJson so the form can never persist an out-of-range knob.
async function execDrawSaveSettings(p: { input: DrawSettingsInput }, actorId: string): Promise<GateResult> {
  const input = p.input || {}
  const db = createAdminClient()
  const { data: cur } = await db.from('platform_settings').select('value').eq('key', 'draw_settings').maybeSingle()
  const value: Record<string, unknown> = cur?.value && typeof cur.value === 'object' ? { ...(cur.value as Record<string, unknown>) } : {}

  const setNum = (key: string, v: number | undefined, min: number, max: number, label: string): string | null => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < min || n > max) return `Invalid value for ${label}`
    value[key] = n
    return null
  }
  const err =
    setNum('points_boost_max', input.pointsBoostMax, 1, 100, 'points boost (max ×)') ||
    setNum('points_half_boost', input.pointsHalfBoost, 1, 1_000_000, 'points half-boost') ||
    setNum('user_weight_cap_percent', input.userWeightCapPercent, 0, 100, 'whale cap %') ||
    setNum('countdown_seconds', input.countdownSeconds, 0, 86_400, 'countdown seconds')
  if (err) return { ok: false, error: err }
  if (Object.keys(input).length === 0) return { ok: false, error: 'Nothing to update' }

  const { error } = await db.from('platform_settings').upsert(
    { key: 'draw_settings', value, updated_at: new Date().toISOString(), updated_by: actorId },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'draw.settings_update', 'lottery', null, value)
  revalidatePath('/admin/draws/settings')
  revalidatePath('/admin/draws')
  return { ok: true }
}

/* ════════════════════ creators — Path 1 review (creators.review) ════════════════════ */
// Approving a creator application grants creator access (role → creator, provenance = application) and
// notifies the applicant. The user to grant is RE-READ from the application row at run time — the queued
// payload only carries the application id (+ the applicant id for the queue's target label). A second run
// finds the application no longer 'submitted' and is a safe no-op with a clear message.

async function execCreatorApprove(p: { applicationId: string; userId?: string; note?: string }, actorId: string): Promise<GateResult> {
  if (!p.applicationId) return { ok: false, error: 'Missing application' }
  const db = createAdminClient()
  const { data: app } = await db
    .from('creator_applications')
    .select('id, user_id, status')
    .eq('id', p.applicationId)
    .single()
  if (!app) return { ok: false, error: 'Application not found' }
  if (app.status !== 'submitted') return { ok: false, error: `This application is already ${app.status}.` }

  const now = new Date().toISOString()
  const note = p.note?.trim() || null

  // 1) mark the application approved (re-guard on 'submitted' against a concurrent decision)
  const { error: aErr } = await db
    .from('creator_applications')
    .update({ status: 'approved', reviewed_by: actorId, reviewed_at: now, review_notes: note, updated_at: now })
    .eq('id', app.id)
    .eq('status', 'submitted')
  if (aErr) return { ok: false, error: aErr.message }

  // 2) grant creator access — never demote an admin; stamp creator_verified_at only if unset
  const { data: cur } = await db.from('users').select('role, creator_verified_at').eq('id', app.user_id).single()
  if (cur?.role !== 'admin') {
    const patch: Record<string, unknown> = { role: 'creator', creator_source: 'application' }
    if (cur && !cur.creator_verified_at) patch.creator_verified_at = now
    const { error: uErr } = await db.from('users').update(patch).eq('id', app.user_id)
    if (uErr) return { ok: false, error: uErr.message }
  }

  // 3) notify the applicant
  await db.from('notifications').insert({
    user_id: app.user_id,
    type: 'creator_application_approved',
    title: '🎉 You’re a Creator!',
    body: 'Your creator application was approved. You can now host lotteries on MY CLOVER.',
    data: { application_id: app.id },
  })

  await audit(actorId, 'creator.application_approve', 'user', app.user_id, { applicationId: app.id, note })
  revalidatePath('/admin/creator-applications')
  revalidatePath(`/admin/users/${app.user_id}`)
  return { ok: true }
}

async function execCreatorReject(p: { applicationId: string; userId?: string; reason?: string }, actorId: string): Promise<GateResult> {
  if (!p.applicationId) return { ok: false, error: 'Missing application' }
  const reason = p.reason?.trim() || null
  const db = createAdminClient()
  const { data: app } = await db
    .from('creator_applications')
    .select('id, user_id, status')
    .eq('id', p.applicationId)
    .single()
  if (!app) return { ok: false, error: 'Application not found' }
  if (app.status !== 'submitted') return { ok: false, error: `This application is already ${app.status}.` }

  const now = new Date().toISOString()
  const { error } = await db
    .from('creator_applications')
    .update({ status: 'rejected', reviewed_by: actorId, reviewed_at: now, reject_reason: reason, updated_at: now })
    .eq('id', app.id)
    .eq('status', 'submitted')
  if (error) return { ok: false, error: error.message }

  await db.from('notifications').insert({
    user_id: app.user_id,
    type: 'creator_application_rejected',
    title: 'Creator application update',
    body: reason
      ? `Your creator application wasn’t approved this time: ${reason}`
      : 'Your creator application wasn’t approved this time. You’re welcome to apply again.',
    data: { application_id: app.id },
  })

  await audit(actorId, 'creator.application_reject', 'user', app.user_id, { applicationId: app.id, reason })
  revalidatePath('/admin/creator-applications')
  revalidatePath(`/admin/users/${app.user_id}`)
  return { ok: true }
}

/* ════════════════════ creators — control room (creators.config) ════════════════════ */
// Plan-catalog + policy edits (Creator Access P6). Plans are rows in creator_plans; policy lives in the
// platform_settings jsonb blobs (creator_intake / creator_invites / creator_application), read-modify-
// written so unknown keys survive. Both are pure config → no on-chain call. Clamps mirror the backend
// fallbacks so a saved value can never fall outside the range the services already assume.

const PLAN_CODE = /^[a-z0-9_]{2,32}$/

async function execCreatorSavePlan(
  p: { code: string; fields: { name?: string; monthlyCap?: number | null; priceUsdMonthly?: number; yearlyDiscountPercent?: number; sortOrder?: number; isActive?: boolean; isPurchasable?: boolean } },
  actorId: string,
): Promise<GateResult> {
  const code = (p.code || '').trim()
  if (!PLAN_CODE.test(code)) return { ok: false, error: 'Invalid plan code' }
  const db = createAdminClient()
  const { data: plan } = await db.from('creator_plans').select('code').eq('code', code).maybeSingle()
  if (!plan) return { ok: false, error: 'Plan not found' }

  const f = p.fields || {}
  const patch: Record<string, unknown> = {}

  if (f.name !== undefined) {
    const n = (f.name || '').trim()
    if (!n) return { ok: false, error: 'Plan name cannot be empty' }
    if (n.length > 40) return { ok: false, error: 'Plan name is too long (max 40)' }
    patch.name = n
  }
  if (f.monthlyCap !== undefined) {
    if (f.monthlyCap === null) patch.monthly_lottery_cap = null // unlimited
    else {
      const c = Number(f.monthlyCap)
      if (!Number.isInteger(c) || c < 1 || c > 100_000) return { ok: false, error: 'Monthly cap must be a whole number ≥ 1 (or unlimited)' }
      patch.monthly_lottery_cap = c
    }
  }
  if (f.priceUsdMonthly !== undefined) {
    const v = Number(f.priceUsdMonthly)
    if (!Number.isFinite(v) || v < 0 || v > 1_000_000) return { ok: false, error: 'Invalid monthly price' }
    patch.price_usd_monthly = Math.round(v * 100) / 100
  }
  if (f.yearlyDiscountPercent !== undefined) {
    const v = Number(f.yearlyDiscountPercent)
    if (!Number.isFinite(v) || v < 0 || v > 100) return { ok: false, error: 'Yearly discount must be 0–100%' }
    patch.yearly_discount_percent = Math.round(v * 100) / 100
  }
  if (f.sortOrder !== undefined) {
    const v = Number(f.sortOrder)
    if (!Number.isInteger(v) || v < 0 || v > 999) return { ok: false, error: 'Invalid sort order' }
    patch.sort_order = v
  }
  if (f.isActive !== undefined) patch.is_active = !!f.isActive
  if (f.isPurchasable !== undefined) patch.is_purchasable = !!f.isPurchasable

  // the free base tier is never sold and is always $0 — keep those invariants no matter what the form sends
  if (code === 'starter') {
    patch.is_purchasable = false
    patch.price_usd_monthly = 0
  }

  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }
  patch.updated_at = new Date().toISOString()

  const { error } = await db.from('creator_plans').update(patch).eq('code', code)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'creator.plan_update', 'creator', null, { code, fields: Object.keys(patch).filter((k) => k !== 'updated_at') })
  revalidatePath('/admin/creators')
  return { ok: true }
}

const CREATOR_CONFIG_KEYS = ['creator_intake', 'creator_invites', 'creator_application', 'creator_welcome_bonus'] as const
type CreatorConfigKey = (typeof CREATOR_CONFIG_KEYS)[number]

async function execCreatorSaveConfig(
  p: { key: CreatorConfigKey; input: Record<string, unknown> },
  actorId: string,
): Promise<GateResult> {
  const key = p.key
  if (!CREATOR_CONFIG_KEYS.includes(key)) return { ok: false, error: 'Unknown config' }
  const input = p.input || {}
  const db = createAdminClient()
  const { data: cur } = await db.from('platform_settings').select('value').eq('key', key).maybeSingle()
  const value: Record<string, unknown> = cur?.value && typeof cur.value === 'object' ? { ...(cur.value as Record<string, unknown>) } : {}

  const setInt = (field: string, v: unknown, min: number, max: number, label: string): string | null => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isInteger(n) || n < min || n > max) return `Invalid value for ${label}`
    value[field] = n
    return null
  }
  const setNum = (field: string, v: unknown, min: number, max: number, label: string): string | null => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isFinite(n) || n < min || n > max) return `Invalid value for ${label}`
    value[field] = Math.round(n * 100) / 100
    return null
  }

  let err: string | null = null
  if (key === 'creator_intake') {
    if (input.mode !== undefined) {
      if (input.mode !== 'open' && input.mode !== 'paused') return { ok: false, error: 'Mode must be open or paused' }
      value.mode = input.mode
    }
    err = setInt('weekly_approval_cap', input.weekly_approval_cap, 0, 100_000, 'weekly approval cap')
      || setInt('min_followers', input.min_followers, 0, 1_000_000_000, 'minimum followers')
  } else if (key === 'creator_invites') {
    err = setInt('monthly_quota', input.monthly_quota, 0, 1000, 'monthly invite quota')
      || setInt('established_min_days', input.established_min_days, 0, 3650, 'established — min days')
      || setInt('established_min_lotteries', input.established_min_lotteries, 0, 100_000, 'established — min lotteries')
      || setNum('paid_platform_fee_percent', input.paid_platform_fee_percent, 0, 100, 'paid invite fee %')
      || setInt('invite_expiry_days', input.invite_expiry_days, 1, 365, 'invite expiry (days)')
  } else if (key === 'creator_welcome_bonus') {
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') return { ok: false, error: 'Enabled must be true or false' }
      value.enabled = input.enabled
    }
    // Ranges mirror creator_lottery_grants' own CHECK constraints, so a saved value can never
    // produce a grant the table would reject at insert time.
    err = setInt('extra_lotteries', input.extra_lotteries, 1, 10_000, 'extra lotteries')
      || setInt('window_days', input.window_days, 1, 3650, 'usable-within (days)')
  } else {
    err = setInt('code_ttl_days', input.code_ttl_days, 1, 365, 'code TTL (days)')
      || setInt('must_stay_posted_days', input.must_stay_posted_days, 0, 365, 'must-stay-posted (days)')
  }
  if (err) return { ok: false, error: err }

  const { error } = await db.from('platform_settings').upsert(
    { key, value, updated_at: new Date().toISOString(), updated_by: actorId },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'creator.config_update', 'creator', null, { key })
  revalidatePath('/admin/creators')
  return { ok: true }
}

/* ── media kit: the caption applicants copy + the ZIP they download ── */
// The blob itself is uploaded ahead of time by POST /api/admin/creator-media-kit; this executor
// only records/clears the pointer, so an approval-queued save publishes (or retracts) the asset at
// approve time rather than at upload time. Clearing also deletes the object — the path is fixed, so
// there is never more than one.

const MEDIA_KIT_BUCKET = 'creator-media-kit'
const MEDIA_KIT_PATH = 'kit/media-kit.zip'
const CAPTION_MAX = 600
const CAPTION_VARS = new Set(['code', 'site'])

async function execCreatorSaveMediaKit(
  p: { captionTemplate?: string; asset?: { url: string; name: string; size: number } | null },
  actorId: string,
): Promise<GateResult> {
  const db = createAdminClient()
  const { data: cur } = await db.from('platform_settings').select('value').eq('key', 'creator_media_kit').maybeSingle()
  const value: Record<string, unknown> = cur?.value && typeof cur.value === 'object' ? { ...(cur.value as Record<string, unknown>) } : {}

  if (p.captionTemplate !== undefined) {
    const caption = (p.captionTemplate || '').trim()
    if (caption.length > CAPTION_MAX) return { ok: false, error: `Caption is too long (max ${CAPTION_MAX} characters)` }
    if (caption) {
      // The client substitutes {code}/{site} by literal replace — an unknown token would ship to the
      // applicant's channel verbatim, and a caption without {code} can't be tied to an application.
      const vars = [...caption.matchAll(/\{\s*(\w*)\s*\}/g)].map((m) => m[1])
      const unknown = vars.filter((v) => !CAPTION_VARS.has(v))
      if (unknown.length) return { ok: false, error: `Unknown placeholder(s): ${unknown.map((u) => `{${u}}`).join(', ')}. Use {code} and {site} only.` }
      if (!vars.includes('code')) return { ok: false, error: 'The caption must contain {code} — it is what ties the post to the application.' }
    }
    value.caption_template = caption
  }

  if (p.asset !== undefined) {
    if (p.asset === null) {
      await db.storage.from(MEDIA_KIT_BUCKET).remove([MEDIA_KIT_PATH]) // best-effort; the pointer is what the UI reads
      value.asset_url = null
      value.asset_name = null
      value.asset_size = null
      value.asset_updated_at = null
    } else {
      const prefix = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${MEDIA_KIT_BUCKET}/`
      const url = String(p.asset.url || '')
      if (!url.startsWith(prefix)) return { ok: false, error: 'Asset must be an uploaded media-kit file' }
      const name = String(p.asset.name || '').trim().slice(0, 120)
      const size = Number(p.asset.size)
      if (!name.toLowerCase().endsWith('.zip')) return { ok: false, error: 'Asset must be a .zip file' }
      if (!Number.isFinite(size) || size <= 0) return { ok: false, error: 'Invalid asset size' }
      value.asset_url = url
      value.asset_name = name
      value.asset_size = Math.round(size)
      value.asset_updated_at = new Date().toISOString()
    }
  }

  const { error } = await db.from('platform_settings').upsert(
    { key: 'creator_media_kit', value, updated_at: new Date().toISOString(), updated_by: actorId },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'creator.media_kit_update', 'creator', null, {
    caption: p.captionTemplate !== undefined,
    asset: p.asset === undefined ? 'unchanged' : p.asset === null ? 'removed' : 'replaced',
  })
  revalidatePath('/admin/creators')
  return { ok: true }
}

/* ── games: disputes and verdicts (games.moderate / games.adjudicate) ── */
//
// Games Phase 6. Three actions, and every one of them calls a DATABASE function rather than writing
// the match row itself. That is not ceremony: `void_game_match` and `award_game_match` refund or settle
// AND flip the status in one transaction, and they assert the per-match ledger invariant
// Σ(locks) = Σ(payout+rake+refund) before committing. An UPDATE written here instead would be a second
// implementation of settlement, in a second language, that nothing holds to the first one.
//
// The payload carries only ids. Amounts, the rake, who the loser is — all re-derived inside the
// function at execution time, which matters because an approval can be granted hours after it was
// requested and the queued payload must not be able to pin a stale number.

async function execGameOpenDispute(p: { matchId: string; reason: string }, actorId: string): Promise<GateResult> {
  const reason = (p.reason || '').trim().slice(0, 500)
  if (!reason) return { ok: false, error: 'A dispute needs a reason — it is what the verdict is judged against.' }
  const { data, error } = await createAdminClient().rpc('open_game_dispute', { p_match_id: p.matchId, p_reason: reason })
  if (error) return { ok: false, error: error.message }
  // The function answers with a word rather than throwing, so an already-ended match is a clear
  // message instead of a 500.
  if (data !== 'disputed') return { ok: false, error: `Cannot dispute this match: ${data}` }
  await audit(actorId, 'game.open_dispute', 'game_match', p.matchId, { reason })
  revalidatePath('/admin/games')
  return { ok: true }
}

/** A set-returning plpgsql function reaches supabase-js as an array of rows; take the first. */
function firstRow<T>(data: unknown): T | undefined {
  return Array.isArray(data) ? (data[0] as T | undefined) : (data as T | undefined) ?? undefined
}

async function execGameVoidMatch(p: { matchId: string; reason: string }, actorId: string): Promise<GateResult> {
  const reason = (p.reason || '').trim().slice(0, 500) || 'Voided by an administrator.'
  const { data, error } = await createAdminClient().rpc('void_game_match', { p_match_id: p.matchId, p_reason: reason })
  if (error) return { ok: false, error: error.message }
  const outcome = firstRow<{ outcome?: string }>(data)?.outcome
  if (outcome?.startsWith('already_ended'))
    return { ok: false, error: `This match has already ended (${outcome}).` }
  await audit(actorId, 'game.void_match', 'game_match', p.matchId, { reason, outcome })
  revalidatePath('/admin/games')
  return { ok: true, data: { outcome } }
}

async function execGameAwardMatch(p: { matchId: string; winnerId: string; note?: string }, actorId: string): Promise<GateResult> {
  const note = (p.note || '').trim().slice(0, 500) || null
  const { data, error } = await createAdminClient().rpc('award_game_match', {
    p_match_id: p.matchId, p_winner: p.winnerId, p_result_kind: 'normal', p_note: note,
  })
  if (error) return { ok: false, error: error.message }
  const row = firstRow<{ outcome?: string; payout_sun?: number }>(data)
  if (row?.outcome?.startsWith('already_ended'))
    return { ok: false, error: `This match has already ended (${row.outcome}).` }
  if (row?.outcome === 'winner_not_a_player')
    return { ok: false, error: 'That user did not play in this match.' }
  await audit(actorId, 'game.award_match', 'game_match', p.matchId, { winner: p.winnerId, note, outcome: row?.outcome })
  revalidatePath('/admin/games')
  // The coin has NOT moved yet, and saying so is the honest answer: the .NET settlement sweeper picks
  // the match up within ~20s and the chain confirms about a minute after that.
  return { ok: true, data: { outcome: row?.outcome, payoutSun: row?.payout_sun ?? null } }
}

/* ── games: the registry editor (games.manage) — Games Phase 7 ── */
//
// Three write actions cover every switch the Games section has. They are split the way an APPROVER
// needs to read them, not the way the data is stored: "turn the whole section on" and "raise the rake
// on backgammon" are different decisions, and a single `game.save_settings` covering both would reach
// the approval queue described as "update games settings" — which tells the second admin nothing about
// what they are agreeing to.
//
// Both settings executors MERGE into the stored blob rather than replacing it. Two seeded keys
// (`matchmaking.queue_timeout_seconds`, `default_rake_bps`) are read by nothing today and are
// deliberately not exposed in the panel; a replace would silently delete them, and the day something
// starts reading one it would be gone with no record of who removed it.

export interface GamesSettingsInput {
  perMoveSeconds?: number
  reserveSeconds?: number
  graceTriggerSeconds?: number
  graceFloorSeconds?: number
  /** The two choosable clocks (lobby redesign Phase 4). Standard is the pair above — never stored twice. */
  speedPerMoveSeconds?: number
  speedReserveSeconds?: number
  casualPerMoveSeconds?: number
  casualReserveSeconds?: number
  dailyStakeCapSun?: number
  abuseTimeoutLimit?: number
  abuseWindowHours?: number
  abandonMatchedSeconds?: number
  challengeExpirySeconds?: number
  /**
   * Match play's two operator knobs (Phase 10) — `games_settings.match.{lengths,cube}`.
   *
   * They ride on THIS action rather than getting a fourth one of their own, and the reason is the same
   * one that split the master switch off in the first place: what an approver needs to read. Both are
   * terms of the next match, snapshotted into it at creation exactly as the clock is, and "the rules
   * the next match is played under" is one decision. The master switch is separate because it decides
   * whether the section exists at all, which is a different question.
   */
  matchLengths?: number[]
  cubeEnabled?: boolean
}

export interface GameRegistryInput {
  status?: string
  hiddenForGroups?: string[]
  minStakeSun?: number
  maxStakeSun?: number
  rakeBps?: number
  sortOrder?: number
}

const GAME_STATUSES = ['hidden', 'coming_soon', 'free_only', 'live']
const GAME_GROUPS = ['guest', 'authenticated', 'creator']

/**
 * The offered match lengths, refused rather than repaired.
 *
 * `MatchSettings.MatchLengthsFrom` is deliberately forgiving — it drops a nonsensical entry and falls
 * back to the defaults — because it runs on every lobby load and must never take the section down over
 * a typo. This is the WRITE side, where the same input can produce a sentence instead, so it does: an
 * operator who typed 100 should be told, not silently given the ladder back.
 *
 * 99 is `BackgammonMatchScore.MaxMatchTo` and the CHECK on `game_matches.match_to`. An empty list is
 * refused rather than stored, because a stored empty list reads as "the defaults" — which is a form
 * that appears to have saved something and did not.
 */
function checkLengths(lengths: number[] | undefined): string | null {
  if (lengths === undefined) return null
  if (!Array.isArray(lengths) || lengths.length === 0) return 'Offer at least one match length.'
  for (const n of lengths) {
    if (!Number.isInteger(n) || n < 1 || n > 99) return `${n} is not a match length — it must be a whole number from 1 to 99.`
  }
  return null
}

/** Read the settings blob for a merge. Returns a fresh object so the caller can mutate it freely. */
async function readGamesSettings(db: ReturnType<typeof createAdminClient>): Promise<Record<string, unknown>> {
  const { data } = await db.from('platform_settings').select('value').eq('key', 'games_settings').maybeSingle()
  return data?.value && typeof data.value === 'object' ? { ...(data.value as Record<string, unknown>) } : {}
}

async function writeGamesSettings(
  db: ReturnType<typeof createAdminClient>,
  value: Record<string, unknown>,
  actorId: string,
): Promise<string | null> {
  const { error } = await db.from('platform_settings').upsert(
    { key: 'games_settings', value, updated_at: new Date().toISOString(), updated_by: actorId },
    { onConflict: 'key' },
  )
  return error?.message ?? null
}

/**
 * The master switch. Its own action so the approval queue and the audit log both say plainly that the
 * whole Games section is being opened or closed — and so a later "who turned this on?" has a single
 * row to answer with.
 *
 * Note what it does NOT do: it never touches any game's `status`. Two switches is the design (see the
 * plan doc), and an executor that helpfully flipped both would make the section impossible to arm
 * without also publishing it.
 */
async function execGameSetSectionEnabled(p: { enabled: boolean }, actorId: string): Promise<GateResult> {
  const db = createAdminClient()
  const value = await readGamesSettings(db)
  value.enabled = !!p.enabled
  const err = await writeGamesSettings(db, value, actorId)
  if (err) return { ok: false, error: err }
  await audit(actorId, 'game.section_toggle', 'game', null, { enabled: !!p.enabled })
  revalidatePath('/admin/games')
  return { ok: true }
}

/** Clock, fair-play and matchmaking knobs. Everything here is seconds, because an operator types seconds. */
async function execGameSaveSettings(p: { input: GamesSettingsInput }, actorId: string): Promise<GateResult> {
  const input = p.input || {}
  if (Object.keys(input).length === 0) return { ok: false, error: 'Nothing to update' }

  const db = createAdminClient()
  const value = await readGamesSettings(db)
  const clock: Record<string, unknown> =
    value.clock && typeof value.clock === 'object' ? { ...(value.clock as Record<string, unknown>) } : {}
  const matchmaking: Record<string, unknown> =
    value.matchmaking && typeof value.matchmaking === 'object' ? { ...(value.matchmaking as Record<string, unknown>) } : {}

  const check = (v: number | undefined, min: number, max: number, label: string): string | null => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isInteger(n) || n < min || n > max) return `${label} must be a whole number between ${min} and ${max}.`
    return null
  }
  const err =
    check(input.perMoveSeconds, 5, 600, 'Per-move time') ||
    check(input.reserveSeconds, 10, 7200, 'Reserve time') ||
    check(input.graceTriggerSeconds, 0, 600, 'Grace trigger') ||
    check(input.graceFloorSeconds, 0, 300, 'Grace floor') ||
    // The presets are bounded by the SAME rule as the clock they are alternatives to. This action is
    // the only writer, and both readers of the blob — MatchSettings.SpeedsFrom and the registry's SQL
    // projection — treat a nonsensical value as missing, so the bound is enforced where it can produce
    // a sentence instead of silently degrading a preset back to standard.
    check(input.speedPerMoveSeconds, 5, 600, 'Speed per-move time') ||
    check(input.speedReserveSeconds, 10, 7200, 'Speed reserve') ||
    check(input.casualPerMoveSeconds, 5, 600, 'Casual per-move time') ||
    check(input.casualReserveSeconds, 10, 7200, 'Casual reserve') ||
    check(input.dailyStakeCapSun, 0, 1_000_000_000_000, 'Daily stake cap') ||
    check(input.abuseTimeoutLimit, 1, 100, 'Timeout limit') ||
    check(input.abuseWindowHours, 1, 720, 'Abuse window') ||
    check(input.abandonMatchedSeconds, 30, 86_400, 'Abandon timeout') ||
    check(input.challengeExpirySeconds, 30, 86_400, 'Challenge expiry') ||
    checkLengths(input.matchLengths)
  if (err) return { ok: false, error: err }

  if (input.perMoveSeconds !== undefined) clock.per_move_seconds = input.perMoveSeconds
  if (input.reserveSeconds !== undefined) clock.reserve_seconds = input.reserveSeconds
  if (input.graceTriggerSeconds !== undefined) clock.grace_trigger_seconds = input.graceTriggerSeconds
  if (input.graceFloorSeconds !== undefined) clock.grace_floor_seconds = input.graceFloorSeconds

  // Lobby redesign Phase 4. Merged into whatever `presets` already holds rather than replaced, so a
  // preset added by hand is not silently dropped by a form that has never heard of it — and `standard`
  // is deleted rather than written, because it is the clock above and must not exist twice.
  const presets: Record<string, unknown> =
    clock.presets && typeof clock.presets === 'object' ? { ...(clock.presets as Record<string, unknown>) } : {}
  const preset = (name: string, perMove?: number, reserve?: number) => {
    if (perMove === undefined && reserve === undefined) return
    const cur = presets[name] && typeof presets[name] === 'object' ? { ...(presets[name] as Record<string, unknown>) } : {}
    if (perMove !== undefined) cur.per_move_seconds = perMove
    if (reserve !== undefined) cur.reserve_seconds = reserve
    presets[name] = cur
  }
  preset('speed', input.speedPerMoveSeconds, input.speedReserveSeconds)
  preset('casual', input.casualPerMoveSeconds, input.casualReserveSeconds)
  delete presets.standard
  if (Object.keys(presets).length > 0) clock.presets = presets
  if (input.challengeExpirySeconds !== undefined) matchmaking.challenge_expiry_seconds = input.challengeExpirySeconds
  if (input.dailyStakeCapSun !== undefined) value.daily_stake_cap_sun = input.dailyStakeCapSun
  if (input.abuseTimeoutLimit !== undefined) value.abuse_timeout_limit = input.abuseTimeoutLimit
  if (input.abuseWindowHours !== undefined) value.abuse_window_hours = input.abuseWindowHours
  if (input.abandonMatchedSeconds !== undefined) value.abandon_matched_seconds = input.abandonMatchedSeconds

  // Match play, Phase 10. Merged into whatever `match` already holds, for the same reason `presets`
  // is: a key added by hand must not be dropped by a form that has never heard of it. The two knobs
  // are written independently, so saving one cannot clear the other.
  const match: Record<string, unknown> =
    value.match && typeof value.match === 'object' ? { ...(value.match as Record<string, unknown>) } : {}
  if (input.matchLengths !== undefined) {
    // Stored the way both readers normalise it — ascending, deduplicated, 1 always present — so what
    // the blob says and what the lobby offers are the same list rather than two that happen to agree.
    match.lengths = Array.from(new Set([...input.matchLengths.map((n) => Math.trunc(Number(n))), 1])).sort((a, b) => a - b)
  }
  if (input.cubeEnabled !== undefined) match.cube = !!input.cubeEnabled
  if (Object.keys(match).length > 0) value.match = match

  value.clock = clock
  value.matchmaking = matchmaking

  const writeErr = await writeGamesSettings(db, value, actorId)
  if (writeErr) return { ok: false, error: writeErr }
  await audit(actorId, 'game.settings_update', 'game', null, {
    keys: Object.keys(input),
    // Recorded as its own field, not just as a key name: "who turned the cube on, and when" is a
    // question the audit log should answer without anyone reading the payload.
    ...(input.cubeEnabled === undefined ? {} : { cube: !!input.cubeEnabled }),
    ...(input.matchLengths === undefined ? {} : { lengths: match.lengths }),
  })
  revalidatePath('/admin/games')
  return { ok: true }
}

/**
 * One game's row: status, per-group visibility, stake bounds, rake, sort.
 *
 * This is a MONEY control — `rake_bps` and the bounds decide what a player is charged — which is why
 * `games.manage` is approvable and why the payload only ever carries raw values. Everything it writes
 * is snapshotted into a match at creation time, so an edit here reaches the NEXT match and never one
 * already in flight; that is the DB's behaviour, not a promise made here, and the UI says so.
 */
async function execGameSaveRegistry(p: { gameId: string } & GameRegistryInput, actorId: string): Promise<GateResult> {
  if (!p.gameId) return { ok: false, error: 'Missing game' }
  const db = createAdminClient()

  // Re-read rather than trusting the queued payload's idea of the row: an approval can land hours after
  // it was requested, and the bounds check below has to be made against what the row says NOW.
  const { data: game } = await db.from('games').select('id, slug, min_stake_sun, max_stake_sun').eq('id', p.gameId).maybeSingle()
  if (!game) return { ok: false, error: 'Game not found' }

  const patch: Record<string, unknown> = {}
  if (p.status !== undefined) {
    if (!GAME_STATUSES.includes(p.status)) return { ok: false, error: 'Invalid status' }
    patch.status = p.status
  }
  if (p.hiddenForGroups !== undefined) {
    const groups = Array.from(new Set(p.hiddenForGroups || []))
    if (groups.some((g) => !GAME_GROUPS.includes(g))) return { ok: false, error: 'Invalid visibility group' }
    patch.hidden_for_groups = groups
  }
  const num = (v: number | undefined, min: number, max: number, label: string): string | null => {
    if (v === undefined) return null
    const n = Number(v)
    if (!Number.isInteger(n) || n < min || n > max) return `${label} is out of range.`
    return null
  }
  const err =
    num(p.minStakeSun, 0, 1_000_000_000_000, 'Minimum stake') ||
    num(p.maxStakeSun, 0, 1_000_000_000_000, 'Maximum stake') ||
    // The DB CHECK caps rake at 2000 bps; refusing here too turns a 23505-style error into a sentence.
    num(p.rakeBps, 0, 2000, 'Rake') ||
    num(p.sortOrder, 0, 9999, 'Sort order')
  if (err) return { ok: false, error: err }

  const nextMin = p.minStakeSun ?? (Number(game.min_stake_sun) || 0)
  const nextMax = p.maxStakeSun ?? (Number(game.max_stake_sun) || 0)
  // 0 means UNBOUNDED, not zero — reading it as a ceiling would forbid every stake. The comparison is
  // therefore only meaningful when a ceiling actually exists.
  if (nextMax > 0 && nextMax < nextMin) return { ok: false, error: 'The maximum stake cannot be below the minimum.' }
  if (p.minStakeSun !== undefined) patch.min_stake_sun = p.minStakeSun
  if (p.maxStakeSun !== undefined) patch.max_stake_sun = p.maxStakeSun
  if (p.rakeBps !== undefined) patch.rake_bps = p.rakeBps
  if (p.sortOrder !== undefined) patch.sort_order = p.sortOrder

  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }
  patch.updated_at = new Date().toISOString()

  const { error } = await db.from('games').update(patch).eq('id', p.gameId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'game.registry_update', 'game', p.gameId, { slug: game.slug, ...patch })
  revalidatePath('/admin/games')
  return { ok: true }
}

/* ════════════════════════════ registry ════════════════════════════ */

/* ── support (support.*) ── */

const SUPPORT_STATUSES = ['open', 'in_progress', 'waiting_user', 'resolved', 'closed']
const SUPPORT_PRIOS = ['low', 'normal', 'high', 'urgent']

function supportStatusPatch(status: string): Record<string, unknown> {
  const now = new Date().toISOString()
  return { status, resolved_at: status === 'resolved' ? now : null, closed_at: status === 'closed' ? now : null }
}

async function execSupportReply(p: { ticketId: string; body: string; status?: string }, actorId: string): Promise<GateResult> {
  const body = (p.body || '').trim().slice(0, 8000)
  if (!body) return { ok: false, error: 'Reply is empty' }
  const db = createAdminClient()
  const { data: t } = await db.from('support_tickets').select('id, first_response_at').eq('id', p.ticketId).maybeSingle()
  if (!t) return { ok: false, error: 'Ticket not found' }
  const { error } = await db.from('support_messages').insert({ ticket_id: p.ticketId, author_id: actorId, author_role: 'admin', body })
  if (error) return { ok: false, error: error.message }
  const nextStatus = p.status && SUPPORT_STATUSES.includes(p.status) ? p.status : 'waiting_user'
  await db.from('support_tickets').update({
    last_message_at: new Date().toISOString(),
    last_message_by: 'admin',
    first_response_at: t.first_response_at ?? new Date().toISOString(),
    ...supportStatusPatch(nextStatus),
  }).eq('id', p.ticketId)
  await audit(actorId, 'support.reply', 'ticket', p.ticketId, { status: nextStatus })
  revalidatePath(`/admin/support/${p.ticketId}`); revalidatePath('/admin/support')
  return { ok: true }
}

async function execSupportSetStatus(p: { ticketId: string; status: string }, actorId: string): Promise<GateResult> {
  if (!SUPPORT_STATUSES.includes(p.status)) return { ok: false, error: 'Invalid status' }
  const { error } = await createAdminClient().from('support_tickets').update(supportStatusPatch(p.status)).eq('id', p.ticketId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'support.set_status', 'ticket', p.ticketId, { status: p.status })
  revalidatePath(`/admin/support/${p.ticketId}`); revalidatePath('/admin/support')
  return { ok: true }
}

async function execSupportAssign(p: { ticketId: string; assigneeId: string | null }, actorId: string): Promise<GateResult> {
  const db = createAdminClient()
  let assignee: string | null = null
  if (p.assigneeId) {
    const { data: u } = await db.from('users').select('id, role').eq('id', p.assigneeId).maybeSingle()
    if (!u || u.role !== 'admin') return { ok: false, error: 'Assignee must be an admin' }
    assignee = u.id
  }
  const { error } = await db.from('support_tickets').update({
    assigned_to: assignee, assigned_at: assignee ? new Date().toISOString() : null,
  }).eq('id', p.ticketId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'support.assign', 'ticket', p.ticketId, { assignee })
  revalidatePath(`/admin/support/${p.ticketId}`); revalidatePath('/admin/support')
  return { ok: true }
}

async function execSupportSetPriority(p: { ticketId: string; priority: string }, actorId: string): Promise<GateResult> {
  if (!SUPPORT_PRIOS.includes(p.priority)) return { ok: false, error: 'Invalid priority' }
  const { error } = await createAdminClient().from('support_tickets').update({ priority: p.priority }).eq('id', p.ticketId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'support.set_priority', 'ticket', p.ticketId, { priority: p.priority })
  revalidatePath(`/admin/support/${p.ticketId}`); revalidatePath('/admin/support')
  return { ok: true }
}

async function execSupportSetCategory(p: { ticketId: string; categoryId: string | null }, actorId: string): Promise<GateResult> {
  const db = createAdminClient()
  let cat: string | null = null
  if (p.categoryId) {
    const { data: c } = await db.from('support_categories').select('id').eq('id', p.categoryId).maybeSingle()
    if (!c) return { ok: false, error: 'Category not found' }
    cat = c.id
  }
  const { error } = await db.from('support_tickets').update({ category_id: cat }).eq('id', p.ticketId)
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'support.set_category', 'ticket', p.ticketId, { category: cat })
  revalidatePath(`/admin/support/${p.ticketId}`); revalidatePath('/admin/support')
  return { ok: true }
}

async function execSupportAddNote(p: { ticketId: string; body: string }, actorId: string): Promise<GateResult> {
  const body = (p.body || '').trim().slice(0, 8000)
  if (!body) return { ok: false, error: 'Note is empty' }
  const db = createAdminClient()
  const { data: t } = await db.from('support_tickets').select('id').eq('id', p.ticketId).maybeSingle()
  if (!t) return { ok: false, error: 'Ticket not found' }
  const { error } = await db.from('support_internal_notes').insert({ ticket_id: p.ticketId, author_id: actorId, body })
  if (error) return { ok: false, error: error.message }
  await audit(actorId, 'support.add_note', 'ticket', p.ticketId, {})
  revalidatePath(`/admin/support/${p.ticketId}`)
  return { ok: true }
}

async function execSupportSaveCategory(
  p: { id?: string; slug?: string; name?: string; description?: string; icon?: string; sortOrder?: number; isActive?: boolean },
  actorId: string,
): Promise<GateResult> {
  const db = createAdminClient()
  const name = (p.name || '').trim().slice(0, 80)
  const description = (p.description || '').trim().slice(0, 300)
  const icon = (p.icon || '').trim().slice(0, 8) || null
  const sortOrder = Number.isFinite(p.sortOrder) ? Number(p.sortOrder) : 0
  const isActive = p.isActive !== false

  if (p.id) {
    // merge the English name/description so seeded localized values survive an edit
    const { data: existing } = await db.from('support_categories').select('name_i18n, description_i18n').eq('id', p.id).maybeSingle()
    if (!existing) return { ok: false, error: 'Category not found' }
    if (!name) return { ok: false, error: 'A name is required' }
    const nameI18n = { ...((existing.name_i18n as Record<string, string>) || {}), en: name }
    const descI18n = { ...((existing.description_i18n as Record<string, string>) || {}), en: description }
    const { error } = await db.from('support_categories').update({
      name_i18n: nameI18n, description_i18n: descI18n, icon, sort_order: sortOrder, is_active: isActive,
    }).eq('id', p.id)
    if (error) return { ok: false, error: error.message }
    await audit(actorId, 'support.save_category', 'support_category', p.id, {})
  } else {
    const slug = (p.slug || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
    if (!slug) return { ok: false, error: 'A slug is required' }
    if (!name) return { ok: false, error: 'A name is required' }
    const { error } = await db.from('support_categories').insert({
      slug, name_i18n: { en: name }, description_i18n: { en: description }, icon, sort_order: sortOrder, is_active: isActive,
    })
    if (error) return { ok: false, error: error.code === '23505' ? 'That slug is already in use' : error.message }
    await audit(actorId, 'support.save_category', 'support_category', null, { slug })
  }
  revalidatePath('/admin/support/categories'); revalidatePath('/admin/support')
  return { ok: true }
}


/* ── marketplace: delivery disputes (marketplace.adjudicate) ── */
//
// Marketplace M4. Like the games verdicts, this calls a DATABASE function rather than writing the
// rows itself: `dispute_rule` resolves the dispute, moves the fulfilment, moves the escrow into the
// SAME `releasing`/`compensating` states an undisputed delivery reaches, mints the strike and notifies
// both sides — in one transaction. An UPDATE written here would be a second settlement path, in a
// second language, that nothing holds to the first.
//
// The payload carries the verdict and ids, never amounts. The split was snapshotted onto the escrow at
// draw and is re-read inside the function at execution time, which matters because an approval can be
// granted hours after it was requested and a queued payload must not be able to pin a stale number.
async function execRuleDispute(
  p: { disputeId: string; verdict: string; parcelReturned: boolean; note: string; postageSun?: number },
  actorId: string,
): Promise<GateResult> {
  const note = (p.note || '').trim().slice(0, 2000)
  // Checked here as well as in the function so an approver's click cannot fail on something the
  // requester could have fixed when they filed it.
  if (note.length < 10) return { ok: false, error: 'A verdict needs a written reason — somebody loses money here and is owed it.' }
  if (typeof p.parcelReturned !== 'boolean') {
    return { ok: false, error: 'Answer whether the parcel came back to the seller. That question decides the verdict.' }
  }

  const { data, error } = await createAdminClient().rpc('dispute_rule', {
    p_dispute_id: p.disputeId,
    p_arbiter: actorId,
    p_verdict: p.verdict,
    p_parcel_returned: p.parcelReturned,
    p_note: note,
    p_postage_sun: Math.max(0, Math.floor(Number(p.postageSun ?? 0))),
  })
  if (error) return { ok: false, error: error.message }
  // The function answers with a word rather than throwing, so an already-ruled dispute is a clear
  // sentence in the approval queue instead of a 500 that tells the approver nothing.
  if (typeof data !== 'string' || !data.startsWith('ruled:')) {
    return { ok: false, error: `Cannot rule on this dispute: ${data}` }
  }

  await audit(actorId, 'marketplace.rule_dispute', 'dispute', p.disputeId, {
    verdict: p.verdict, parcel_returned: p.parcelReturned, postage_sun: p.postageSun ?? 0,
  })
  revalidatePath('/admin/marketplace/disputes')
  revalidatePath(`/admin/marketplace/disputes/${p.disputeId}`)
  return { ok: true }
}

export const REGISTRY: Record<string, RegistryEntry> = {
  'marketplace.rule_dispute': {
    // Defaults to `approval` when granted, like every other money verdict here: this decides whether
    // an escrowed pot goes to the seller, to the winner, or back into a re-draw.
    capability: 'marketplace.adjudicate',
    // Spelled out in words rather than left as a verdict key. A second admin reading the queue is
    // being asked to agree with a decision about somebody's money, and "release_to_seller" is not a
    // sentence anybody should have to decode first.
    describe: (p) =>
      p.verdict === 'release_to_seller'
        ? `Rule a disputed delivery IN THE SELLER'S FAVOUR and release the escrow to them`
        : p.verdict === 'compensate_winner'
          ? `UPHOLD a disputed delivery — pay the winner the item's value and strike the seller`
          : `Rule that the parcel came BACK — the lottery is drawn again and nobody is paid yet`,
    target: (p) => ({ type: 'dispute', id: p.disputeId ?? null }),
    execute: execRuleDispute,
  },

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
  'support.reply': {
    capability: 'support.reply',
    describe: () => `Reply to a support ticket`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportReply,
  },
  'support.set_status': {
    capability: 'support.reply',
    describe: (p) => `Set ticket status to ${p.status}`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportSetStatus,
  },
  'support.assign': {
    capability: 'support.assign',
    describe: () => `Assign a support ticket`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportAssign,
  },
  'support.set_priority': {
    capability: 'support.assign',
    describe: (p) => `Set ticket priority to ${p.priority}`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportSetPriority,
  },
  'support.set_category': {
    capability: 'support.assign',
    describe: () => `Change a ticket’s category`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportSetCategory,
  },
  'support.add_note': {
    capability: 'support.notes',
    describe: () => `Add an internal note`,
    target: (p) => ({ type: 'ticket', id: p.ticketId }),
    execute: execSupportAddNote,
  },
  'support.save_category': {
    capability: 'support.categories',
    describe: (p) => (p.id ? `Update a support category` : `Create a support category`),
    execute: execSupportSaveCategory,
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
  'social.post_directory': {
    capability: 'broadcast.telegram',
    describe: () => 'Publish the founding-creator directory to the Telegram channel',
    execute: execSocialPostDirectory,
  },
  'telegram.post': {
    capability: 'broadcast.telegram',
    // The approver reviewing this in the queue is authorising something that cannot be unsent, so the
    // description carries the opening of the actual copy rather than just naming the action.
    describe: (p: TelegramPostPayload) => {
      const preview = (p.text || '').trim().replace(/\s+/g, ' ').slice(0, 80)
      return `Post to the Telegram channel${p.imageUrl ? ' (with image)' : ''}: “${preview}${preview.length >= 80 ? '…' : ''}”`
    },
    execute: execTelegramPost,
  },
  'user.message': {
    capability: 'users.message',
    describe: () => `Message a user`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execMessageUser,
  },

  /* ── users.edit ── */
  'user.update_profile': {
    capability: 'users.edit',
    describe: () => `Edit a user’s profile`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execUpdateProfile,
  },
  'user.update_username': {
    capability: 'users.edit',
    describe: (p) => `Change a user’s username to “${p.username}”`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execUpdateUsername,
  },
  'user.update_email': {
    capability: 'users.edit',
    describe: (p) => `Change a user’s email to “${p.email}”`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execUpdateEmail,
  },
  'user.set_password': {
    capability: 'users.edit',
    describe: () => `Set a user’s password`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSetPassword,
  },
  'user.send_password_reset': {
    capability: 'users.edit',
    describe: () => `Send a password-reset link`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSendPasswordReset,
  },

  /* ── users.role ── */
  'user.set_role': {
    capability: 'users.role',
    describe: (p) => `Set a user’s role to “${p.role}”`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSetRole,
  },

  /* ── users.points ── */
  'user.adjust_points': {
    capability: 'users.points',
    describe: (p) => `Adjust points by ${p.delta > 0 ? '+' : ''}${p.delta}`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execAdjustPoints,
  },

  /* ── users.creator_grants ── */
  'user.grant_plan': {
    capability: 'users.creator_grants',
    describe: (p) => `Gift the “${p.planCode}” creator plan for ${p.days} days`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execGrantPlan,
  },
  'user.grant_bonus': {
    capability: 'users.creator_grants',
    describe: (p) => `Gift ${p.extra} extra ${p.extra === 1 ? 'lottery' : 'lotteries'} for ${p.days} days`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execGrantBonus,
  },
  'user.revoke_bonus': {
    capability: 'users.creator_grants',
    describe: () => `Revoke a bonus-lottery gift`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execRevokeBonus,
  },

  /* ── users.moderate (allow/block only) ── */
  'user.set_status': {
    capability: 'users.moderate',
    describe: (p) => `Set a user’s status to “${p.status}”`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSetStatus,
  },
  'user.force_logout': {
    capability: 'users.moderate',
    describe: () => `Force-logout a user`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execForceLogout,
  },
  'user.terminate_session': {
    capability: 'users.moderate',
    describe: () => `End a user’s session`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execTerminateSession,
  },
  'user.terminate_all_sessions': {
    capability: 'users.moderate',
    describe: () => `End all of a user’s sessions`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execTerminateAllSessions,
  },

  /* ── users.funds ── */
  'user.set_withdrawal_disabled': {
    capability: 'users.funds',
    describe: (p) => `${p.disabled ? 'Disable' : 'Enable'} a user’s withdrawals`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSetWithdrawalDisabled,
  },
  'user.set_frozen': {
    capability: 'users.funds',
    describe: (p) => `Freeze ${p.amountUsdt} ${PLATFORM_NATIVE_SYMBOL} of a user’s balance`,
    target: (p) => ({ type: 'user', id: p.userId }),
    execute: execSetFrozen,
  },

  /* ── lotteries.lifecycle (on-chain) ── */
  'lottery.draw': {
    capability: 'lotteries.lifecycle',
    describe: () => `Force the on-chain draw + payouts`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execLotteryDraw,
  },
  'lottery.cancel': {
    capability: 'lotteries.lifecycle',
    describe: () => `Cancel a lottery`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execLotteryCancel,
  },

  /* ── finance.settings ── */
  'finance.generate_wallet': {
    capability: 'finance.settings',
    describe: (p) => `Generate a new ${
      p.role === 'pro' ? 'Pro'
        : p.role === 'platform_fee' ? 'platform-fee'
        : String(p.role ?? '').replace(/_wallet$/, '').replace(/_/g, ' ')} wallet`,
    execute: execGenerateWallet,
  },
  'finance.set_active_wallet': {
    capability: 'finance.settings',
    describe: (p) => `Set the active ${p.role === 'pro' ? 'Pro' : 'platform-fee'} wallet`,
    execute: execSetActiveWallet,
  },
  'finance.delete_wallet': {
    capability: 'finance.settings',
    describe: (p) => `Delete a ${p.role === 'pro' ? 'Pro' : 'platform-fee'} wallet`,
    execute: execDeleteWallet,
  },
  'finance.sweep': {
    capability: 'finance.settings',
    describe: (p) =>
      `Sweep ${p.amountUsdt != null ? p.amountUsdt + ' ' + PLATFORM_NATIVE_SYMBOL : 'the full balance'} ` +
      `from the ${ROLE_LABEL[(p.role ?? 'platform_fee') as SweepRole] ?? 'platform-fee'} wallet to cold storage`,
    execute: execSweepNow,
  },
  'finance.sweep_game': {
    capability: 'finance.settings',
    // Deliberately spells out the guarantee in the approval queue itself: an approver reading "sweep the
    // backgammon wallet" should not have to remember whether that can take a winner's stake.
    describe: (p) =>
      `Sweep ${p.amount != null ? p.amount + ' ' + PLATFORM_NATIVE_SYMBOL : 'the accrued rake'} ` +
      `from the ${String(p.game ?? 'game')} wallet (money owed to settling winners is excluded)`,
    execute: execSweepGameNow,
  },
  'finance.save_settings': {
    capability: 'finance.settings',
    describe: () => `Update finance settings`,
    execute: execSaveSettings,
  },
  'finance.save_fees': {
    capability: 'finance.fees',
    describe: (p: { input?: SaveFeesInput }) => {
      // The approval queue shows this sentence to the admin deciding. "Update fee settings" tells
      // them nothing they can judge — the numbers are the whole decision.
      const i = p?.input || {}
      const parts: string[] = []
      if (i.lottery) parts.push(`lottery ${i.lottery.platformPercent}/${i.lottery.creatorPercent}/${i.lottery.winnersPercent}`)
      if (i.productLottery) parts.push(`product ${i.productLottery.platformPercent}/${i.productLottery.creatorPercent}`)
      if (i.auction) parts.push(`auction ${i.auction.commissionPercent}%`)
      if (i.games) parts.push('games rake/tournament fees')
      return `Change the platform fee splits — ${parts.join(', ') || 'no change'}`
    },
    execute: execSaveFees,
  },

  /* ── draw control room (Phase 6) ── */
  'draw.force_reveal': {
    capability: 'lotteries.lifecycle',
    describe: () => `Force the live draw reveal / recover a stuck draw`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execDrawForceReveal,
  },
  'draw.retry_payouts': {
    capability: 'lotteries.lifecycle',
    describe: () => `Retry a draw’s pending prize payouts`,
    target: (p) => ({ type: 'lottery', id: p.lotteryId }),
    execute: execDrawRetryPayouts,
  },
  'draw.save_settings': {
    capability: 'lotteries.draw_config',
    describe: () => `Update the provably-fair draw settings`,
    execute: execDrawSaveSettings,
  },

  /* ── creators (creators.review) ── */
  'creator.approve_application': {
    capability: 'creators.review',
    describe: () => `Approve a creator application`,
    target: (p) => ({ type: 'user', id: p.userId ?? null }),
    execute: execCreatorApprove,
  },
  'creator.reject_application': {
    capability: 'creators.review',
    describe: () => `Reject a creator application`,
    target: (p) => ({ type: 'user', id: p.userId ?? null }),
    execute: execCreatorReject,
  },

  /* ── creators control room (creators.config) ── */
  'creator.save_plan': {
    capability: 'creators.config',
    describe: (p) => `Edit the “${p.code}” creator plan`,
    execute: execCreatorSavePlan,
  },
  'creator.save_config': {
    capability: 'creators.config',
    describe: (p) => `Update creator ${p.key === 'creator_intake' ? 'intake' : p.key === 'creator_invites' ? 'invite' : 'application'} policy`,
    execute: execCreatorSaveConfig,
  },
  'creator.save_media_kit': {
    capability: 'creators.config',
    describe: (p) => `Update the applicant media kit${p.asset === null ? ' (remove the download)' : p.asset ? ' (new download)' : ''}`,
    execute: execCreatorSaveMediaKit,
  },

  /* ── games: disputes and verdicts (games Phase 6) ── */
  'game.open_dispute': {
    // Parking a match costs nobody anything — the stakes simply stay held — so this sits under live
    // ops rather than under the money capability. It is the step that STOPS an ambiguous match from
    // being decided by the clock while a human looks at it.
    capability: 'games.moderate',
    describe: (p) => `Open a dispute on backgammon match ${String(p.matchId).slice(0, 8)}`,
    target: (p) => ({ type: 'game_match', id: p.matchId ?? null }),
    execute: execGameOpenDispute,
  },
  'game.void_match': {
    capability: 'games.moderate',
    describe: (p) => `Void backgammon match ${String(p.matchId).slice(0, 8)} and refund both players`,
    target: (p) => ({ type: 'game_match', id: p.matchId ?? null }),
    execute: execGameVoidMatch,
  },
  'game.award_match': {
    // Deciding who won a disputed staked match moves real TRX between two accounts, and the loser is
    // by definition someone who believes they were robbed. `games.adjudicate` defaults to the
    // `approval` state when granted, so this normally requires a second admin — the same treatment
    // every other money verdict here gets.
    capability: 'games.adjudicate',
    describe: (p) => `Award backgammon match ${String(p.matchId).slice(0, 8)} to a player and settle the pot`,
    target: (p) => ({ type: 'game_match', id: p.matchId ?? null }),
    execute: execGameAwardMatch,
  },

  /* ── games registry & visibility (games Phase 7) ── */
  'game.set_section_enabled': {
    capability: 'games.manage',
    // Spelled out rather than "update settings": an approver reading the queue is being asked whether
    // the entire Games section may go live, and that is not a sentence to leave to a key name.
    describe: (p) => (p.enabled ? 'TURN ON the Games section for everyone' : 'TURN OFF the Games section (hides it from everyone)'),
    execute: execGameSetSectionEnabled,
  },
  'game.save_settings': {
    capability: 'games.manage',
    // The cube is named outright rather than left inside the key list: "cubeEnabled" in a comma
    // separated string is not something a second admin should have to decode before agreeing that
    // every future match changes its rules.
    describe: (p) => {
      const keys = Object.keys(p.input || {})
      const cube = p.input?.cubeEnabled === undefined ? null
        : p.input.cubeEnabled ? 'turn the doubling cube ON' : 'turn the doubling cube OFF'
      return `Update the games clock / match / fair-play settings (${keys.join(', ') || 'no changes'})${cube ? ` — ${cube} for future matches` : ''}`
    },
    execute: execGameSaveSettings,
  },
  'game.save_registry': {
    capability: 'games.manage',
    describe: (p) => {
      const bits: string[] = []
      if (p.status !== undefined) bits.push(`status → ${p.status}`)
      if (p.hiddenForGroups !== undefined) bits.push(`hidden from: ${(p.hiddenForGroups || []).join(', ') || 'nobody'}`)
      if (p.minStakeSun !== undefined || p.maxStakeSun !== undefined) bits.push('stake bounds')
      if (p.rakeBps !== undefined) bits.push(`rake → ${(Number(p.rakeBps) / 100).toFixed(2)}%`)
      if (p.sortOrder !== undefined) bits.push('sort order')
      return `Edit the ${p.slug || 'game'} registry entry (${bits.join(' · ') || 'no changes'})`
    },
    target: (p) => ({ type: 'game', id: p.gameId ?? null }),
    execute: execGameSaveRegistry,
  },
}

export const registryEntry = (key: string): RegistryEntry | undefined => REGISTRY[key]
