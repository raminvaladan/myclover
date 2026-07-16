'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin, getAdminContext } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { imageExtension } from '@/lib/upload'
import { can } from './capabilities'
import { gateAction } from './gate'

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

export type ActionResult = { ok: true; link?: string; count?: number; pending?: boolean } | { ok: false; error: string }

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

/* ───────────────── profile ───────────────── */

// users.edit — approvable. Logic + validation live in the registry executors (registry.ts) so they
// run at execute time, never against a stale queued payload. These public actions are thin wrappers.

export async function adminUpdateProfile(
  userId: string,
  fields: { display_name?: string | null; bio?: string | null }
): Promise<ActionResult> {
  return gateAction('user.update_profile', { userId, fields })
}

export async function adminUpdateUsername(userId: string, usernameRaw: string): Promise<ActionResult> {
  return gateAction('user.update_username', { userId, username: usernameRaw })
}

export async function adminUpdateEmail(userId: string, emailRaw: string): Promise<ActionResult> {
  return gateAction('user.update_email', { userId, email: emailRaw })
}

export async function adminSetPassword(userId: string, password: string): Promise<ActionResult> {
  return gateAction('user.set_password', { userId, password })
}

export async function adminSendPasswordReset(userId: string): Promise<ActionResult> {
  return gateAction('user.send_password_reset', { userId })
}

// users.edit but NON-approvable: a File/FormData payload can't be JSON-queued, so this is allow-only
// (the admin needs `users.edit = allow`, or owner; an approval-level admin must ask an allow-level one).
export async function adminUploadAvatar(formData: FormData): Promise<ActionResult> {
  const { admin, access } = await getAdminContext()
  if (!can(access, 'users.edit')) return { ok: false, error: 'You don’t have permission to edit users.' }
  const userId = String(formData.get('userId') || '')
  const file = formData.get('file')
  if (!userId) return { ok: false, error: 'Missing user' }
  if (!(file instanceof File)) return { ok: false, error: 'No file' }
  if (file.size > AVATAR_MAX) return { ok: false, error: 'Image must be up to 2 MB' }
  if (!AVATAR_MIME.includes(file.type)) return { ok: false, error: 'Use PNG, JPG, WEBP or GIF' }

  const db = createAdminClient()
  const ext = imageExtension(file.name)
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

/* ───────────────── role / points / creator packages ───────────────── */

// users.role / users.points / users.creator_grants — approvable, wired through the gate. Promotion to
// 'admin' is blocked in the executor (it's owner-only, done from the Admin Access hub).

export async function adminSetRole(userId: string, role: 'user' | 'creator' | 'admin'): Promise<ActionResult> {
  return gateAction('user.set_role', { userId, role })
}

export async function adminAdjustPoints(userId: string, delta: number, note?: string): Promise<ActionResult> {
  return gateAction('user.adjust_points', { userId, delta, note })
}

/**
 * Gift a creator a plan package free for `days` (raises their monthly cap, which resets each calendar
 * month). Supersedes any active plan. Creator-only — enforced in the executor at execute time.
 */
export async function adminGrantCreatorPlan(userId: string, planCode: string, days: number, note?: string): Promise<ActionResult> {
  return gateAction('user.grant_plan', { userId, planCode, days, note })
}

/**
 * Gift a creator `extra` one-off bonus lotteries, usable within `days`. Spent only once their monthly
 * cap is exhausted, so a gift is never silently absorbed by quota they already had.
 */
export async function adminGrantCreatorBonus(userId: string, extra: number, days: number, note?: string): Promise<ActionResult> {
  return gateAction('user.grant_bonus', { userId, extra, days, note })
}

/** Take back the UNSPENT remainder of a bonus gift; already-hosted lotteries are unaffected. */
export async function adminRevokeCreatorBonus(userId: string, grantId: string): Promise<ActionResult> {
  return gateAction('user.revoke_bonus', { userId, grantId })
}

/* ───────────────── moderation / money controls ───────────────── */

// users.moderate — incident response (allow/block only; the gate collapses 'approval' → 'block').
// users.funds — approvable. All logic + self-guards live in the registry executors.

export async function adminSetStatus(
  userId: string,
  status: 'active' | 'suspended' | 'banned'
): Promise<ActionResult> {
  return gateAction('user.set_status', { userId, status })
}

export async function adminSetWithdrawalDisabled(userId: string, disabled: boolean): Promise<ActionResult> {
  return gateAction('user.set_withdrawal_disabled', { userId, disabled })
}

export async function adminSetFrozen(userId: string, amountUsdt: number): Promise<ActionResult> {
  return gateAction('user.set_frozen', { userId, amountUsdt })
}

export async function adminForceLogout(userId: string): Promise<ActionResult> {
  return gateAction('user.force_logout', { userId })
}

/** Terminate a single login session/device. */
export async function adminTerminateSession(userId: string, sessionId: string): Promise<ActionResult> {
  return gateAction('user.terminate_session', { userId, sessionId })
}

/** Terminate ALL of a user's sessions/devices at once. */
export async function adminTerminateAllSessions(userId: string): Promise<ActionResult> {
  return gateAction('user.terminate_all_sessions', { userId })
}

/* ───────────────── messaging ───────────────── */

export interface AdminMessage { id: string; body: string; mine: boolean; sender: string; createdAt: string; deleted: boolean }
export type MessagesResult = { ok: true; messages: AdminMessage[] } | { ok: false; error: string }

const oneOf = <T,>(v: T | T[] | null): T | null => Array.isArray(v) ? v[0] ?? null : v ?? null

/** Send a message from the admin to a user (find-or-create the 1:1 conversation). */
export async function adminMessageUser(userId: string, bodyRaw: string): Promise<ActionResult> {
  return gateAction('user.message', { userId, body: bodyRaw })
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
  return gateAction('lottery.edit', { lotteryId, creatorId, fields })
}

export async function adminSetLotteryPinned(lotteryId: string, pinned: boolean): Promise<ActionResult> {
  return gateAction('lottery.set_pinned', { lotteryId, pinned })
}

export async function adminSetLotteryHidden(lotteryId: string, hidden: boolean): Promise<ActionResult> {
  return gateAction('lottery.set_hidden', { lotteryId, hidden })
}

/* ── lifecycle (on-chain) ── lotteries.lifecycle, approvable; the executor calls the NestJS engine
   (which is itself CapabilityGuard-protected — a direct call by an approval-level admin is 403). ── */

/** Force the provably-fair draw + on-chain payouts now (reuses the backend engine). */
export async function adminDrawLottery(lotteryId: string): Promise<ActionResult> {
  return gateAction('lottery.draw', { lotteryId })
}

/** Cancel a draft / empty lottery (engine refuses if it has participants). */
export async function adminCancelLottery(lotteryId: string): Promise<ActionResult> {
  return gateAction('lottery.cancel', { lotteryId })
}

/* ── comment moderation ── */

export async function adminSetCommentDeleted(commentId: string, lotteryId: string, deleted: boolean): Promise<ActionResult> {
  return gateAction('comment.set_deleted_in_lottery', { commentId, lotteryId, deleted })
}

/* ───────────────── broadcast / announcements ───────────────── */

export async function adminBroadcast(
  titleRaw: string,
  bodyRaw: string,
  audience: 'all' | 'active' | 'creators' | 'plan'
): Promise<ActionResult> {
  return gateAction('broadcast.send', { title: titleRaw, body: bodyRaw, audience })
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
