import { redirect } from 'next/navigation'
import { getAdminContext } from '@/lib/admin/guard'
import { canSee, stateOf } from '@/lib/admin/capabilities'
import { getTelegramGroups } from '@/lib/admin/social'
import GroupsClient from './GroupsClient'

export const dynamic = 'force-dynamic'

/**
 * /admin/social/groups — the groups the bot administers, and whether it tidies their join/leave notices.
 *
 * Telegram has no setting for "stop announcing that someone joined". The notice is a service message in
 * the history and only an admin can delete it, so a bot with delete rights is the only way — which is
 * why this page exists and why it needs the update poller switched on to do anything.
 */
export default async function AdminSocialGroupsPage() {
  const { access } = await getAdminContext()
  if (!canSee(access, 'broadcast.telegram')) redirect('/admin')

  return (
    <GroupsClient
      snapshot={await getTelegramGroups()}
      canEdit={stateOf(access, 'broadcast.telegram') === 'allow'}
    />
  )
}
