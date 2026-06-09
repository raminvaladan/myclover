'use server'

import { revalidatePath } from 'next/cache'
import { getAdminContext } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { SYSTEM_ACCOUNT_ID } from './constants'
import { sanitizePermissions, type PermState } from './capabilities'
import { searchPromotableUsers, type PromotableUser } from './access'

/**
 * MY CLOVER — Admin Access hub write actions (Phase 1).
 *
 * Every export is OWNER-ONLY (managing who can administer the platform is non-delegable). Each
 * performs its write with the service-role client and records an `audit_logs` entry. The capability
 * catalog (capabilities.ts) is the source of truth; `sanitizePermissions` drops unknown/owner-only
 * keys and normalizes states before anything is stored.
 */

export type ActionResult = { ok: true; count?: number } | { ok: false; error: string }

async function audit(adminId: string, action: string, targetId: string | null, metadata: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: adminId, action, resource: 'admin', resource_id: targetId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

/** Resolve the caller and assert they are the platform owner. */
async function requireOwner(): Promise<{ ownerId: string } | { error: string }> {
  const { admin, access } = await getAdminContext()
  if (!access.isOwner) return { error: 'Only the platform owner can manage admins' }
  return { ownerId: admin.id }
}

function refresh(userId?: string) {
  revalidatePath('/admin/access')
  revalidatePath('/admin/users')
  if (userId) revalidatePath(`/admin/users/${userId}`)
}

/* ───────────────── search (for the add-admin picker) ───────────────── */

export type SearchResult = { ok: true; users: PromotableUser[] } | { ok: false; error: string }

export async function searchUsersForPromotion(query: string): Promise<SearchResult> {
  // NB: requireOwner() stays OUTSIDE the try — requireAdmin() signals auth failures by throwing a
  // redirect, which must propagate to Next.js, not be swallowed into an error result.
  const owner = await requireOwner()
  if ('error' in owner) return { ok: false, error: owner.error }
  try {
    const users = await searchPromotableUsers(query)
    return { ok: true, users }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Search failed' }
  }
}

/* ───────────────── set permissions ───────────────── */

export async function setAdminPermissions(
  userId: string,
  permissions: Record<string, PermState>,
  note?: string,
): Promise<ActionResult> {
  const owner = await requireOwner()
  if ('error' in owner) return { ok: false, error: owner.error }
  if (userId === SYSTEM_ACCOUNT_ID) return { ok: false, error: 'That account cannot be managed' }
  if (userId === owner.ownerId) return { ok: false, error: 'The owner always has full access' }

  const db = createAdminClient()
  const { data: target } = await db.from('users').select('id, role').eq('id', userId).single()
  if (!target) return { ok: false, error: 'User not found' }
  if (target.role !== 'admin') return { ok: false, error: 'That user is not an admin' }

  // never reassign ownership or demote the owner through this path
  const { data: existing } = await db.from('admin_access').select('is_owner').eq('user_id', userId).maybeSingle()
  if (existing?.is_owner) return { ok: false, error: 'The owner’s access cannot be edited' }

  const clean = sanitizePermissions(permissions)
  const { error } = await db.from('admin_access').upsert({
    user_id: userId,
    is_owner: false,
    permissions: clean,
    note: note?.trim() || null,
    granted_by: owner.ownerId,
  })
  if (error) return { ok: false, error: error.message }

  await audit(owner.ownerId, 'access.grant', userId, { permissions: clean })
  refresh(userId)
  return { ok: true }
}

/* ───────────────── add admin ───────────────── */

export async function addAdmin(
  userId: string,
  permissions: Record<string, PermState>,
  note?: string,
): Promise<ActionResult> {
  const owner = await requireOwner()
  if ('error' in owner) return { ok: false, error: owner.error }
  if (userId === SYSTEM_ACCOUNT_ID) return { ok: false, error: 'That account cannot be made an admin' }

  const db = createAdminClient()
  const { data: target } = await db.from('users').select('id, role').eq('id', userId).single()
  if (!target) return { ok: false, error: 'User not found' }
  if (target.role === 'admin') return { ok: false, error: 'That user is already an admin' }

  const { error: roleErr } = await db.from('users').update({ role: 'admin' }).eq('id', userId)
  if (roleErr) return { ok: false, error: roleErr.message }

  const clean = sanitizePermissions(permissions)
  const { error } = await db.from('admin_access').upsert({
    user_id: userId,
    is_owner: false,
    permissions: clean,
    note: note?.trim() || null,
    granted_by: owner.ownerId,
  })
  if (error) return { ok: false, error: error.message }

  await audit(owner.ownerId, 'admin.add', userId, { permissions: clean })
  refresh(userId)
  return { ok: true }
}

/* ───────────────── remove admin ───────────────── */

export async function removeAdmin(userId: string): Promise<ActionResult> {
  const owner = await requireOwner()
  if ('error' in owner) return { ok: false, error: owner.error }
  if (userId === SYSTEM_ACCOUNT_ID) return { ok: false, error: 'That account cannot be managed' }
  if (userId === owner.ownerId) return { ok: false, error: 'You cannot remove yourself' }

  const db = createAdminClient()
  const { data: existing } = await db.from('admin_access').select('is_owner').eq('user_id', userId).maybeSingle()
  if (existing?.is_owner) return { ok: false, error: 'The platform owner cannot be removed' }

  // demote first (loses /admin access on the next request — requireAdmin re-checks role in the DB)
  const { error: roleErr } = await db.from('users').update({ role: 'user' }).eq('id', userId)
  if (roleErr) return { ok: false, error: roleErr.message }
  await db.from('admin_access').delete().eq('user_id', userId)

  await audit(owner.ownerId, 'admin.remove', userId, {})
  refresh(userId)
  return { ok: true }
}
