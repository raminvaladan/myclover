import { Suspense } from 'react'
import TournamentDetailClient from './TournamentDetailClient'

/**
 * /play/backgammon/tournaments/[id] — one tournament. Tournaments Phase 1.
 *
 * ⚠️ `params` is awaited, which is the ONE await this page may do: it resolves from the router, not
 * from a fetch. An `await` on data in a server page's body blank-screens its client sibling on this
 * stack — the async next-intl root layout never finishes streaming and there is no console error to
 * show for it. Everything else this page needs, the client asks for after mount.
 */

export const metadata = {
  title: 'Tournament · Backgammon · MY CLOVER',
  robots: { index: false, follow: false },
}

export default async function TournamentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <Suspense fallback={null}>
      <TournamentDetailClient id={id} />
    </Suspense>
  )
}
