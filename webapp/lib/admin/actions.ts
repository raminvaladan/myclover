'use server'

import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient as createServerClient } from '@/lib/supabase/server'

/**
 * MY CLOVER — admin user-management write actions.
 *
 * Every export is a Server Action gated by requireAdmin() (redirects non-admins),
 * performs its write with the service-role client (RLS bypassed), and records an
 * entry in `audit_logs` (actor = admin, resource = 'user', resource_id = target).
 * The public `profiles` projection + `user_public_profiles` view stay correct
 * automatically via existing DB triggers, so we only ever write `users` /
 * `subscriptions` / auth.
 */

export type ActionResult = { ok: true; link?: string; count?: number } | { ok: false; error: string }

const BUCKET = 'avatars'
const AVATAR_MAX = 2 * 1024 * 1024
const AVATAR_MIME = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']

async function audit(adminId: string, action: string, targetId: string, metadata: Record<string, unknown> = {}, resource = 'user') {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: adminId, action, resource, resource_id: targetId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

function refresh(userId: string) {
  revalidatePath(`/admin/users/${userId}`)
  revalidatePath('/admin/users')
}

function refreshLottery(lotteryId: string) {
  revalidatePath(`/admin/lotteries/${lotteryId}`)
  revalidatePath('/admin/lotteries')
}

/* ───────────────── profile ───────────────── */

export async function adminUpdateProfile(
  userId: string,
  fields: { display_name?: string | null; bio?: string | null }
): Promise<ActionResult> {
  const admin = await requireAdmin()
  const patch: Record<string, unknown> = {}
  if (fields.display_name !== undefined) patch.display_name = fields.display_name?.trim() || null
  if (fields.bio !== undefined) patch.bio = fields.bio?.trim() || null
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }

  const { error } = await createAdminClient().from('users').update(patch).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.profile_update', userId, patch)
  refresh(userId)
  return { ok: true }
}

export async function adminUpdateUsername(userId: string, usernameRaw: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const username = usernameRaw.trim().toLowerCase()
  if (!/^[a-z0-9_]{3,30}$/.test(username))
    return { ok: false, error: 'Username must be 3–30 chars: a–z, 0–9, underscore' }

  const db = createAdminClient()
  // bypass the 30-day cooldown trigger: clear the timestamp first (this UPDATE
  // doesn't touch `username` so trg_username_cooldown doesn't fire), then rename.
  await db.from('users').update({ username_changed_at: null }).eq('id', userId)
  const { error } = await db.from('users').update({ username }).eq('id', userId)
  if (error) {
    if (error.code === '23505') return { ok: false, error: 'That username is already taken' }
    return { ok: false, error: error.message }
  }
  await audit(admin.id, 'user.username_change', userId, { username })
  refresh(userId)
  return { ok: true }
}

export async function adminUpdateEmail(userId: string, emailRaw: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const email = emailRaw.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'Invalid email address' }

  const db = createAdminClient()
  // auth is the source of truth; mark confirmed so the user isn't locked out
  const { error: authErr } = await db.auth.admin.updateUserById(userId, { email, email_confirm: true })
  if (authErr) return { ok: false, error: authErr.message }
  const { error } = await db.from('users').update({ email }).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.email_change', userId, { email })
  refresh(userId)
  return { ok: true }
}

export async function adminSetPassword(userId: string, password: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!password || password.length < 8) return { ok: false, error: 'Password must be at least 8 characters' }

  const { error } = await createAdminClient().auth.admin.updateUserById(userId, { password })
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.password_set', userId, {})
  return { ok: true }
}

export async function adminSendPasswordReset(userId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const db = createAdminClient()
  const { data: u } = await db.from('users').select('email').eq('id', userId).single()
  if (!u?.email) return { ok: false, error: 'User has no email on file' }

  const { data, error } = await db.auth.admin.generateLink({ type: 'recovery', email: u.email })
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.password_reset_link', userId, {})
  return { ok: true, link: data.properties?.action_link }
}

export async function adminUploadAvatar(formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin()
  const userId = String(formData.get('userId') || '')
  const file = formData.get('file')
  if (!userId) return { ok: false, error: 'Missing user' }
  if (!(file instanceof File)) return { ok: false, error: 'No file' }
  if (file.size > AVATAR_MAX) return { ok: false, error: 'Image must be up to 2 MB' }
  if (!AVATAR_MIME.includes(file.type)) return { ok: false, error: 'Use PNG, JPG, WEBP or GIF' }

  const db = createAdminClient()
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const path = `${userId}/avatar.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())
  const { error: upErr } = await db.storage.from(BUCKET).upload(path, buffer, {
    upsert: true, cacheControl: '3600', contentType: file.type,
  })
  if (upErr) return { ok: false, error: upErr.message }
  const { data: pub } = db.storage.from(BUCKET).getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`
  const { error } = await db.from('users').update({ avatar_url: url }).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.avatar_change', userId, {})
  refresh(userId)
  return { ok: true }
}

/* ───────────────── role / points / pro ───────────────── */

export async function adminSetRole(userId: string, role: 'user' | 'creator' | 'admin'): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!['user', 'creator', 'admin'].includes(role)) return { ok: false, error: 'Invalid role' }
  if (userId === admin.id && role !== 'admin') return { ok: false, error: 'You cannot remove your own admin role' }

  const db = createAdminClient()
  const patch: Record<string, unknown> = { role }
  if (role === 'creator') {
    const { data: cur } = await db.from('users').select('creator_verified_at').eq('id', userId).single()
    if (cur && !cur.creator_verified_at) patch.creator_verified_at = new Date().toISOString()
  }
  const { error } = await db.from('users').update(patch).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.role_change', userId, { role })
  refresh(userId)
  return { ok: true }
}

export async function adminAdjustPoints(userId: string, delta: number, note?: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!Number.isInteger(delta) || delta === 0) return { ok: false, error: 'Enter a non-zero whole number' }

  const db = createAdminClient()
  const { data: u } = await db.from('users').select('points').eq('id', userId).single()
  if (!u) return { ok: false, error: 'User not found' }
  const next = Math.max(0, Number(u.points || 0) + delta)
  const { error } = await db.from('users').update({ points: next }).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await db.from('point_transactions').insert({
    user_id: userId, points: delta, type: 'admin_adjust',
    note: note?.trim() || `Admin adjustment (${delta > 0 ? '+' : ''}${delta})`,
  })
  await audit(admin.id, 'user.points_adjust', userId, { delta, balance: next, note: note?.trim() || null })
  refresh(userId)
  return { ok: true }
}

export async function adminSetPro(userId: string, action: 'grant' | 'revoke', days = 30): Promise<ActionResult> {
  const admin = await requireAdmin()
  const db = createAdminClient()

  if (action === 'grant') {
    const d = Math.max(1, Math.min(3650, Math.round(days)))
    const expires = new Date(Date.now() + d * 86_400_000).toISOString()
    const { error } = await db.from('subscriptions').insert({
      user_id: userId, plan: 'pro', status: 'active',
      started_at: new Date().toISOString(), expires_at: expires, price_usdt: 0,
    })
    if (error) return { ok: false, error: error.message }
    await audit(admin.id, 'user.pro_grant', userId, { days: d, expires })
  } else {
    const { error } = await db.from('subscriptions').update({ status: 'cancelled' }).eq('user_id', userId).eq('status', 'active')
    if (error) return { ok: false, error: error.message }
    await audit(admin.id, 'user.pro_revoke', userId, {})
  }
  refresh(userId)
  return { ok: true }
}

/* ───────────────── moderation / money controls ───────────────── */

export async function adminSetStatus(
  userId: string,
  status: 'active' | 'suspended' | 'banned'
): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!['active', 'suspended', 'banned'].includes(status)) return { ok: false, error: 'Invalid status' }
  if (userId === admin.id) return { ok: false, error: 'You cannot change your own status' }

  const db = createAdminClient()
  const { error } = await db.from('users').update({ status }).eq('id', userId)
  if (error) return { ok: false, error: error.message }

  // GoTrue-level enforcement: a ban blocks login + token refresh outright and we
  // kick existing sessions immediately; going active lifts the ban. "suspended"
  // is app-level only (can still browse; blocked from withdrawing / transacting).
  try {
    if (status === 'banned') {
      await db.auth.admin.updateUserById(userId, { ban_duration: '876000h' })
      await db.rpc('admin_force_logout', { p_user: userId })
    } else if (status === 'active') {
      await db.auth.admin.updateUserById(userId, { ban_duration: 'none' })
    }
  } catch { /* status flag already saved; GoTrue sync is best-effort */ }

  await audit(admin.id, 'user.status_change', userId, { status })
  refresh(userId)
  return { ok: true }
}

export async function adminSetWithdrawalDisabled(userId: string, disabled: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient().from('users').update({ withdrawal_disabled: !!disabled }).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, disabled ? 'user.withdrawal_disable' : 'user.withdrawal_enable', userId, {})
  refresh(userId)
  return { ok: true }
}

export async function adminSetFrozen(userId: string, amountUsdt: number): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (isNaN(amountUsdt) || amountUsdt < 0) return { ok: false, error: 'Enter a non-negative amount' }
  const sun = Math.round(amountUsdt * 1_000_000)
  const { error } = await createAdminClient().from('users').update({ frozen_amount: sun }).eq('id', userId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.freeze_set', userId, { frozenUsdt: amountUsdt })
  refresh(userId)
  return { ok: true }
}

export async function adminForceLogout(userId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient().rpc('admin_force_logout', { p_user: userId })
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.force_logout', userId, {})
  refresh(userId)
  return { ok: true }
}

/** Terminate a single login session/device. */
export async function adminTerminateSession(userId: string, sessionId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient().rpc('admin_terminate_session', { p_session: sessionId })
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.session_terminate', userId, { sessionId })
  refresh(userId)
  return { ok: true }
}

/** Terminate ALL of a user's sessions/devices at once. */
export async function adminTerminateAllSessions(userId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient().rpc('admin_force_logout', { p_user: userId })
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'user.sessions_terminate_all', userId, {})
  refresh(userId)
  return { ok: true }
}

/* ───────────────── messaging ───────────────── */

export interface AdminMessage { id: string; body: string; mine: boolean; sender: string; createdAt: string; deleted: boolean }
export type MessagesResult = { ok: true; messages: AdminMessage[] } | { ok: false; error: string }

const oneOf = <T,>(v: T | T[] | null): T | null => Array.isArray(v) ? v[0] ?? null : v ?? null

/** Send a message from the admin to a user (find-or-create the 1:1 conversation). */
export async function adminMessageUser(userId: string, bodyRaw: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const body = bodyRaw.trim()
  if (!body) return { ok: false, error: 'Message is empty' }
  if (body.length > 2000) return { ok: false, error: 'Message too long (max 2000 chars)' }
  if (userId === admin.id) return { ok: false, error: 'Cannot message yourself' }

  const db = createAdminClient()
  const { data: existing } = await db.from('conversations').select('id')
    .or(`and(participant1.eq.${admin.id},participant2.eq.${userId}),and(participant1.eq.${userId},participant2.eq.${admin.id})`)
    .maybeSingle()

  let convId = existing?.id
  if (!convId) {
    const { data: created, error } = await db.from('conversations')
      .insert({ participant1: admin.id, participant2: userId }).select('id').single()
    if (error) return { ok: false, error: error.message }
    convId = created.id
  }

  const { error: msgErr } = await db.from('messages').insert({ conversation_id: convId, sender_id: admin.id, body })
  if (msgErr) return { ok: false, error: msgErr.message }
  await db.from('conversations').update({ last_message: body, last_message_at: new Date().toISOString() }).eq('id', convId)
  await audit(admin.id, 'user.message_sent', userId, { conversationId: convId })
  refresh(userId)
  return { ok: true }
}

/** Read a full conversation thread (admin oversight of a user's DMs). */
export async function adminGetMessages(conversationId: string): Promise<MessagesResult> {
  const admin = await requireAdmin()
  const { data, error } = await createAdminClient().from('messages')
    .select('id, body, sender_id, created_at, deleted_at, sender:users!messages_sender_id_fkey(username, display_name)')
    .eq('conversation_id', conversationId).order('created_at', { ascending: true }).limit(300)
  if (error) return { ok: false, error: error.message }
  const messages: AdminMessage[] = (data || []).map((m: any) => {
    const s = oneOf(m.sender)
    return {
      id: m.id, body: m.deleted_at ? '(deleted)' : m.body, mine: m.sender_id === admin.id,
      sender: s?.display_name || s?.username || '—', createdAt: m.created_at, deleted: !!m.deleted_at,
    }
  })
  return { ok: true, messages }
}

/* ───────────────── lottery edit ───────────────── */

export async function adminUpdateLottery(
  lotteryId: string,
  creatorId: string,
  fields: { title?: string; description?: string | null; ticketPriceUsdt?: number; endsAt?: string | null }
): Promise<ActionResult> {
  const admin = await requireAdmin()
  const patch: Record<string, unknown> = {}

  if (fields.title !== undefined) {
    const t = fields.title.trim()
    if (!t) return { ok: false, error: 'Title cannot be empty' }
    patch.title = t
  }
  if (fields.description !== undefined) patch.description = fields.description?.trim() || null
  if (fields.ticketPriceUsdt !== undefined) {
    if (isNaN(fields.ticketPriceUsdt) || fields.ticketPriceUsdt < 0) return { ok: false, error: 'Invalid ticket price' }
    patch.ticket_price = Math.round(fields.ticketPriceUsdt * 1_000_000)
  }
  if (fields.endsAt !== undefined) {
    if (fields.endsAt === null || fields.endsAt === '') patch.ends_at = null
    else {
      const d = new Date(fields.endsAt)
      if (isNaN(d.getTime())) return { ok: false, error: 'Invalid date' }
      patch.ends_at = d.toISOString()
    }
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }

  const { error } = await createAdminClient().from('lotteries').update(patch).eq('id', lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'lottery.edit', lotteryId, patch, 'lottery')
  refresh(creatorId)
  refreshLottery(lotteryId)
  return { ok: true }
}

export async function adminSetLotteryPinned(lotteryId: string, pinned: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('lotteries')
    .update({ pinned, pinned_at: pinned ? new Date().toISOString() : null })
    .eq('id', lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, pinned ? 'lottery.pin' : 'lottery.unpin', lotteryId, {}, 'lottery')
  refreshLottery(lotteryId)
  return { ok: true }
}

export async function adminSetLotteryHidden(lotteryId: string, hidden: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient().from('lotteries').update({ hidden }).eq('id', lotteryId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, hidden ? 'lottery.hide' : 'lottery.unhide', lotteryId, {}, 'lottery')
  refreshLottery(lotteryId)
  return { ok: true }
}

/* ── lifecycle (on-chain, delegated to the NestJS engine via admin endpoints) ── */

async function callBackendAdmin(path: string): Promise<ActionResult> {
  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in' }
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000'
  try {
    const res = await fetch(`${base}/api/v1/lottery/admin/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      cache: 'no-store',
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: body.message || body.error || `Engine error ${res.status}` }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Lottery engine unreachable' }
  }
}

/** Force the provably-fair draw + on-chain payouts now (reuses the backend engine). */
export async function adminDrawLottery(lotteryId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const r = await callBackendAdmin(`${lotteryId}/draw`)
  if (r.ok) { await audit(admin.id, 'lottery.force_draw', lotteryId, {}, 'lottery'); refreshLottery(lotteryId) }
  return r
}

/** Cancel a draft / empty lottery (engine refuses if it has participants). */
export async function adminCancelLottery(lotteryId: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const r = await callBackendAdmin(`${lotteryId}/cancel`)
  if (r.ok) { await audit(admin.id, 'lottery.cancel', lotteryId, {}, 'lottery'); refreshLottery(lotteryId) }
  return r
}

/* ── comment moderation ── */

export async function adminSetCommentDeleted(commentId: string, lotteryId: string, deleted: boolean): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('lottery_comments')
    .update({ deleted_at: deleted ? new Date().toISOString() : null })
    .eq('id', commentId)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, deleted ? 'comment.delete' : 'comment.restore', commentId, { lotteryId }, 'comment')
  refreshLottery(lotteryId)
  return { ok: true }
}

/* ───────────────── broadcast / announcements ───────────────── */

export async function adminBroadcast(
  titleRaw: string,
  bodyRaw: string,
  audience: 'all' | 'active' | 'creators' | 'pro'
): Promise<ActionResult> {
  const admin = await requireAdmin()
  const title = titleRaw.trim()
  const body = bodyRaw.trim()
  if (!title) return { ok: false, error: 'Title is required' }
  if (title.length > 120) return { ok: false, error: 'Title too long (max 120)' }
  if (!body) return { ok: false, error: 'Message is required' }
  if (body.length > 1000) return { ok: false, error: 'Message too long (max 1000)' }

  const db = createAdminClient()

  // resolve recipients by audience
  let recips: { id: string }[] | null = null
  let qErr: { message: string } | null = null
  if (audience === 'pro') {
    const r = await db.from('profiles').select('id').gt('pro_expires_at', new Date().toISOString())
    recips = r.data; qErr = r.error
  } else {
    let q = db.from('users').select('id')
    if (audience === 'active') q = q.eq('status', 'active')
    else if (audience === 'creators') q = q.eq('role', 'creator')
    const r = await q
    recips = r.data; qErr = r.error
  }
  if (qErr) return { ok: false, error: qErr.message }

  const ids = (recips || []).map((r) => r.id).filter((id) => id !== admin.id)
  if (ids.length === 0) return { ok: false, error: 'No recipients match that audience' }

  const broadcastId = randomUUID()
  const rows = ids.map((uid) => ({
    user_id: uid, type: 'admin_announcement' as const, title, body,
    data: { broadcast_id: broadcastId, audience, by: admin.id },
  }))

  // insert in chunks so a large audience doesn't exceed payload limits
  for (let i = 0; i < rows.length; i += 500) {
    const { error: insErr } = await db.from('notifications').insert(rows.slice(i, i + 500))
    if (insErr) return { ok: false, error: insErr.message }
  }

  await audit(admin.id, 'broadcast.send', broadcastId, { audience, count: ids.length, title }, 'broadcast')
  revalidatePath('/admin/broadcast')
  return { ok: true, count: ids.length }
}

/* ───────────────── admin alerts ───────────────── */
// System-generated alerts (admin_alerts) — acknowledge keeps an alert visible but marks
// it "seen"; resolve clears it. Both are audited. The feed also self-resolves conditions
// that clear (e.g. gas topped back up) from the backend / Go service.

function refreshAlerts() {
  revalidatePath('/admin/alerts')
  revalidatePath('/admin')
}

export async function adminAckAlert(id: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('admin_alerts')
    .update({ status: 'acknowledged', acknowledged_at: new Date().toISOString(), acknowledged_by: admin.id })
    .eq('id', id)
    .neq('status', 'resolved')
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'alert.acknowledge', id, {}, 'alert')
  refreshAlerts()
  return { ok: true }
}

export async function adminResolveAlert(id: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { error } = await createAdminClient()
    .from('admin_alerts')
    .update({ status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: admin.id })
    .eq('id', id)
  if (error) return { ok: false, error: error.message }
  await audit(admin.id, 'alert.resolve', id, {}, 'alert')
  refreshAlerts()
  return { ok: true }
}

export async function adminAckAllAlerts(): Promise<ActionResult> {
  const admin = await requireAdmin()
  const { data, error } = await createAdminClient()
    .from('admin_alerts')
    .update({ status: 'acknowledged', acknowledged_at: new Date().toISOString(), acknowledged_by: admin.id })
    .eq('status', 'open')
    .select('id')
  if (error) return { ok: false, error: error.message }
  const count = data?.length || 0
  await audit(admin.id, 'alert.acknowledge_all', 'bulk', { count }, 'alert')
  refreshAlerts()
  return { ok: true, count }
}
