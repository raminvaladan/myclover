import { getAdminContext } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { redirect } from 'next/navigation'
import BoardPreviewClient from './BoardPreviewClient'

// Admin pages are per-request and never statically cached (matches the rest of the panel).
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Board preview · Admin · MY CLOVER', robots: { index: false, follow: false } }

/**
 * The Phase 2 review surface for the backgammon table.
 *
 * It lives under /admin rather than in the dashboard for three reasons: /admin is already protected
 * by the proxy AND gated on a capability, so no route table needs changing; the Games section is
 * still dark, so nothing about it should be reachable by a player; and Phase 7 builds /admin/games
 * anyway, so this is an early tenant rather than a page that will need moving.
 *
 * There is deliberately no game here — no server, no clock, no stakes. It renders positions from the
 * engine's own canonical fixtures, which is the point: if the board can draw every position the C#
 * engine produced and animate every move it recorded, then Phase 3 has nothing left to invent.
 */
export default async function BoardPreviewPage() {
  const { access } = await getAdminContext()
  if (!canSee(access, 'games.view')) redirect('/admin')

  return <BoardPreviewClient />
}
