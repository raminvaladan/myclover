import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import { requireAdmin } from '@/lib/admin/guard'
import AdminSidebar from './AdminSidebar'
import './admin.css'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-cormorant',
  display: 'swap',
})
const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-dmsans',
  display: 'swap',
})

// Admin pages are per-request, gated, and must never be statically cached.
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Admin · MY CLOVER', robots: { index: false, follow: false } }

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin() // redirects non-admins; safe to render below
  return (
    <div className={`adm ${cormorant.variable} ${dmSans.variable}`}>
      <AdminSidebar admin={admin} />
      <main className="adm-main">{children}</main>
    </div>
  )
}
