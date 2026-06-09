import { requireCapability } from '@/lib/admin/guard'
import { listAdmins } from '@/lib/admin/access'
import AccessClient from './AccessClient'

export const dynamic = 'force-dynamic'

export default async function AccessPage() {
  // owner-only — access.manage is a non-delegable, owner-only capability
  await requireCapability('access.manage')
  const admins = await listAdmins()

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Admin access</h1>
          <p>Choose what each admin can do — and what needs your approval.</p>
        </div>
      </header>

      <AccessClient initialAdmins={admins} />
    </>
  )
}
