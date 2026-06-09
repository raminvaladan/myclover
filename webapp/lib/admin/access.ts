import { createAdminClient } from '@/lib/supabase/admin'
import { SYSTEM_ACCOUNT_ID } from './constants'
import { type AccessSnapshot, type PermState, summarizeAccess } from './capabilities'

/**
 * MY CLOVER — admin ACCESS data layer (the Admin Access hub).
 *
 * SERVER-ONLY (service-role client, RLS bypassed). Lists the platform's admins joined with their
 * `admin_access` grants, and searches non-admin users for the "add admin" flow. The system fee
 * account (`SYSTEM_ACCOUNT_ID`) is excluded everywhere — it is not a human admin.
 */

export interface AdminListItem {
  id: string
  email: string | null
  username: string | null
  display_name: string | null
  avatar_url: string | null
  isOwner: boolean
  permissions: Record<string, PermState>
  summary: string
  hasAccessRow: boolean
  note: string | null
  lastLoginAt: string | null
  createdAt: string | null
}

export async function listAdmins(): Promise<AdminListItem[]> {
  const db = createAdminClient()

  const { data: users } = await db
    .from('users')
    .select('id, email, username, display_name, avatar_url, last_login_at, created_at')
    .eq('role', 'admin')
    .neq('id', SYSTEM_ACCOUNT_ID)
    .order('created_at', { ascending: true })

  const ids = (users || []).map((u) => u.id)
  const { data: access } = ids.length
    ? await db.from('admin_access').select('user_id, is_owner, permissions, note').in('user_id', ids)
    : { data: [] as any[] }

  const accById = new Map((access || []).map((a: any) => [a.user_id, a]))

  return (users || []).map((u: any) => {
    const a = accById.get(u.id)
    const snapshot: AccessSnapshot = {
      isOwner: !!a?.is_owner,
      permissions: (a?.permissions as Record<string, PermState>) || {},
    }
    return {
      id: u.id,
      email: u.email,
      username: u.username,
      display_name: u.display_name,
      avatar_url: u.avatar_url,
      isOwner: snapshot.isOwner,
      permissions: snapshot.permissions,
      summary: summarizeAccess(snapshot),
      hasAccessRow: !!a,
      note: a?.note ?? null,
      lastLoginAt: u.last_login_at ?? null,
      createdAt: u.created_at ?? null,
    }
  })
}

export interface PromotableUser {
  id: string
  username: string | null
  display_name: string | null
  email: string | null
  avatar_url: string | null
}

/**
 * Search non-admin, non-system users to promote to admin. Mirrors the user-list approach:
 * fetch a bounded set and filter in JS (the user base is small) so we never interpolate raw
 * input into a PostgREST filter string.
 */
export async function searchPromotableUsers(query: string): Promise<PromotableUser[]> {
  // tolerate a leading "@" (usernames are stored without it)
  const q = query.trim().toLowerCase().replace(/^@+/, '')
  if (q.length < 2) return []

  const db = createAdminClient()
  const { data, error } = await db
    .from('users')
    .select('id, username, display_name, email, avatar_url, role')
    .neq('role', 'admin')
    .neq('id', SYSTEM_ACCOUNT_ID)
    .limit(500)
  if (error) throw new Error(error.message) // surfaced as a visible error by the caller, not a silent []

  return ((data || []) as any[])
    .filter((u) =>
      (u.username || '').toLowerCase().includes(q) ||
      (u.display_name || '').toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q),
    )
    .slice(0, 8)
    .map((u) => ({
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      email: u.email,
      avatar_url: u.avatar_url,
    }))
}
