import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { listSupportCategoriesAdmin } from '@/lib/admin/support'
import CategoryManager from './CategoryManager'

export const dynamic = 'force-dynamic'

export default async function AdminSupportCategoriesPage() {
  const { access } = await requireCapability('support.view')
  const categories = await listSupportCategoriesAdmin()
  const canEdit = canSee(access, 'support.categories')

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Support categories</h1>
          <p>The categories users pick from when opening a ticket. Names are shown to users in their language.</p>
        </div>
        <Link href="/admin/support" className="adm-btn ghost">← Back to queue</Link>
      </header>

      <CategoryManager categories={categories} canEdit={canEdit} />
    </>
  )
}
