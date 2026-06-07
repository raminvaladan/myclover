import { requireAdmin } from '@/lib/admin/guard'
import AdminSidebar from './AdminSidebar'
import './admin.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

// Admin pages are per-request, gated, and must never be statically cached.
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Admin · MY CLOVER', robots: { index: false, follow: false } }

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin() // redirects non-admins; safe to render below
  return (
    <div className="adm">
      <AdminSidebar admin={admin} />
      <main className="adm-main">{children}</main>
    </div>
  )
}
