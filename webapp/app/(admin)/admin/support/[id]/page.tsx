import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { can } from '@/lib/admin/capabilities'
import { getTicketDetail, listSupportCategoriesAdmin, listAdmins } from '@/lib/admin/support'
import TicketControl from './TicketControl'

export const dynamic = 'force-dynamic'

export default async function AdminTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { admin, access } = await requireCapability('support.view')
  const { id } = await params

  const [detail, categories, admins] = await Promise.all([
    getTicketDetail(id),
    listSupportCategoriesAdmin(),
    listAdmins(),
  ])

  if (!detail) {
    return (
      <>
        <header className="adm-head"><div><h1>Support</h1></div></header>
        <div className="adm-panel">
          <div className="adm-empty">This ticket could not be found. <Link href="/admin/support" className="adm-tlink">Back to the queue</Link></div>
        </div>
      </>
    )
  }

  const caps = {
    reply: can(access, 'support.reply'),
    assign: can(access, 'support.assign'),
    notes: can(access, 'support.notes'),
  }
  const me = { id: admin.id, name: admin.display_name || admin.username || 'Admin' }

  return (
    <TicketControl
      detail={detail}
      categories={categories.filter((c) => c.isActive || c.id === detail.categoryId).map((c) => ({ id: c.id, name: c.name }))}
      admins={admins}
      me={me}
      caps={caps}
    />
  )
}
