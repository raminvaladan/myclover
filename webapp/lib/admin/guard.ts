import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

export interface AdminUser {
  id: string
  email: string | null
  username: string | null
  display_name: string | null
  avatar_url: string | null
  role: 'user' | 'creator' | 'admin'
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

  return profile as AdminUser
}
