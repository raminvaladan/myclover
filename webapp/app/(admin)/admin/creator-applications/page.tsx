import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { listPendingApplications, listDecidedApplications } from '@/lib/admin/creator-applications'
import CreatorApplicationsClient from './CreatorApplicationsClient'

export const dynamic = 'force-dynamic'

export default async function CreatorApplicationsPage() {
  const { access } = await requireCapability('creators.view')
  const canReview = canSee(access, 'creators.review')

  const [pending, decided] = await Promise.all([
    listPendingApplications(),
    listDecidedApplications(25),
  ])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Creator applications</h1>
          <p>Review Path-1 social-proof applications. Approving grants creator access.</p>
        </div>
      </header>

      <CreatorApplicationsClient canReview={canReview} pending={pending} decided={decided} />
    </>
  )
}
