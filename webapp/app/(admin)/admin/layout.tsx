import { getAdminContext } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { canSee } from '@/lib/admin/capabilities'
import AdminSidebar from './AdminSidebar'
import './admin.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

// Admin pages are per-request, gated, and must never be statically cached.
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Admin · MY CLOVER', robots: { index: false, follow: false } }

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // redirects non-admins; also resolves the caller's capability grants for sidebar gating
  const { admin, access } = await getAdminContext()

  // Pending creator-application count for the sidebar badge. Read server-side with the service role:
  // creator_applications is RLS-locked to the browser (backend-served, like platform_settings), so the
  // client can't count it the way the alerts / approvals badges do. Refreshes on each admin navigation.
  let pendingApplications = 0
  if (canSee(access, 'creators.view')) {
    const { count } = await createAdminClient()
      .from('creator_applications')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'submitted')
    pendingApplications = count || 0
  }

  return (
    <div className="adm">
      <AdminSidebar admin={admin} access={access} pendingApplications={pendingApplications} />
      <main className="adm-main">{children}</main>
    </div>
  )
}
