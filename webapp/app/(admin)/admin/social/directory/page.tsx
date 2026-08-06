import { redirect } from 'next/navigation'
import { getAdminContext } from '@/lib/admin/guard'
import { canSee, stateOf } from '@/lib/admin/capabilities'
import { getSocialSnapshot } from '@/lib/admin/social'
import DirectoryClient from './DirectoryClient'

export const dynamic = 'force-dynamic'

/**
 * /admin/social/directory — the founding-creator channel list, its per-country cap, and the recurring
 * Telegram roundup composed from it.
 *
 * The campaign promised approved founders a weekly feature in the channel. This is the machinery behind
 * that promise: the list, the count that keeps the five-per-country cap honest, and the timer that
 * publishes without anyone having to remember.
 */
export default async function AdminSocialDirectoryPage() {
  // canSee, not requireCapability: an approval-level admin must be able to reach the page to queue a
  // publish request — that is their half of the approval flow.
  const { access } = await getAdminContext()
  if (!canSee(access, 'broadcast.telegram')) redirect('/admin')

  const snapshot = await getSocialSnapshot()

  return (
    <DirectoryClient
      snapshot={snapshot}
      canEdit={stateOf(access, 'broadcast.telegram') === 'allow'}
      needsApproval={stateOf(access, 'broadcast.telegram') === 'approval'}
    />
  )
}
