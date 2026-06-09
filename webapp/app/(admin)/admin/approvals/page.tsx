import { getAdminContext } from '@/lib/admin/guard'
import { can } from '@/lib/admin/capabilities'
import { listPendingRequests, listDecidedRequests, listMyRequests } from '@/lib/admin/requests'
import ApprovalsClient from './ApprovalsClient'

export const dynamic = 'force-dynamic'

export default async function ApprovalsPage() {
  // every admin can open this page — reviewers see the queue, everyone sees their own requests
  const { admin, access } = await getAdminContext()
  const isReviewer = can(access, 'access.approve')

  const [pending, decided, mine] = await Promise.all([
    isReviewer ? listPendingRequests() : Promise.resolve([]),
    isReviewer ? listDecidedRequests(20) : Promise.resolve([]),
    listMyRequests(admin.id, 20),
  ])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Approvals</h1>
          <p>
            {isReviewer
              ? 'Review actions other admins have submitted for your approval.'
              : 'Track the status of actions you’ve submitted for approval.'}
          </p>
        </div>
      </header>

      <ApprovalsClient isReviewer={isReviewer} pending={pending} decided={decided} mine={mine} />
    </>
  )
}
