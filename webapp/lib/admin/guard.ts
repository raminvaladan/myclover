import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { type AccessSnapshot, type PermState, can } from './capabilities'
import { SYSTEM_ACCOUNT_ID } from './constants'

export interface AdminUser {
  id: string
  email: string | null
  username: string | null
  display_name: string | null
  avatar_url: string | null
  role: 'user' | 'creator' | 'admin'
}

/** An admin plus their resolved capability grants (owner ⇒ full access). */
export interface AdminContext {
  admin: AdminUser
  access: AccessSnapshot
}

/**
 * Gate for every admin route/action. Resolves the signed-in user from the SSR
 * cookie session, then confirms their `users.role === 'admin'` via the service-role
 * client. Redirects away on failure (so callers can treat the return as "is admin").
 *
 * Defense-in-depth: middleware.ts also blocks unauthenticated access to /admin at
 * the edge — this is the authoritative role check.
 */
export async function requireAdmin(): Promise<AdminUser> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()
  const { data: profile } = await admin
    .from('users')
    .select('id, email, username, display_name, avatar_url, role')
    .eq('id', user.id)
    .single()

  if (!profile || profile.role !== 'admin') redirect('/dashboard')

  // 🚨 The platform's SYSTEM account (`000…001`) carries `role = 'admin'`, and this is the one place
  // that decides admin-panel entry from `role` alone — so it is the one place that has to say no.
  //
  // That row is a bookkeeping counterparty: every platform fee, residual sweep and treasury sweep
  // books its `transactions` row against it so those movements stay out of user-facing feeds. It has
  // no `auth.users` row, no password and no `admin_access` grants, and `ensure_system_user()`'s own
  // comment calls its admin role "inert" because capabilities are gated by `admin_access`.
  //
  // That reasoning is *almost* right, and the gap is exactly here: capabilities are gated by
  // `admin_access`, but ENTRY is gated by this function, on `role`. `public.users` has no foreign key
  // to `auth.users`, so nothing in the schema prevents an auth identity being created for that id
  // later — by a restore, a migration, or someone signing up in a way that reuses it. The day that
  // happens, "inert" silently becomes a way into the panel.
  //
  // So it is refused by ID, not by role: the guarantee then holds no matter what the row's role says,
  // and survives any future clean-slate that re-seeds it. Everything else already treats this account
  // as unmanageable (see `lib/admin/access.ts` and `access-actions.ts`) — this closes the entrance.
  if (profile.id === SYSTEM_ACCOUNT_ID) redirect('/dashboard')

  return profile as AdminUser
}

/**
 * requireAdmin() + the admin's capability grants. The owner flag and the permissions map come
 * from `admin_access` (read with the service-role client). An admin with no row defaults to
 * least privilege (empty map ⇒ everything blocked). Owner ⇒ full access regardless of the map.
 *
 * Use this in the admin layout (to drive sidebar visibility) and wherever a Server Action needs
 * the caller's grants to decide allow / approval / block.
 */
export async function getAdminContext(): Promise<AdminContext> {
  const admin = await requireAdmin()
  const { data } = await createAdminClient()
    .from('admin_access')
    .select('is_owner, permissions')
    .eq('user_id', admin.id)
    .maybeSingle()

  const access: AccessSnapshot = {
    isOwner: !!data?.is_owner,
    permissions: (data?.permissions as Record<string, PermState>) || {},
  }
  return { admin, access }
}

/**
 * Gate an admin PAGE on a capability: the owner always passes, otherwise the capability must be
 * `allow` (a page you can't even view). Redirects to /admin on failure. Returns the context so the
 * page can reuse it. (Server Actions enforce allow/approval/block via the gate, not this helper.)
 */
export async function requireCapability(capKey: string): Promise<AdminContext> {
  const ctx = await getAdminContext()
  if (!can(ctx.access, capKey)) redirect('/admin')
  return ctx
}
