import { Suspense } from 'react'
import TournamentsClient from './TournamentsClient'

/**
 * /play/backgammon/tournaments — the list, and the host's form. Tournaments Phase 1.
 *
 * ⚠️ The path is `/play`, NOT `/games`, for the guard the table already records: `proxy.ts` tests
 * `isLocalizedPublicPath` by PREFIX and returns before the auth check, so anything under `/games`
 * would be handed to the intl middleware and served with no guard at all.
 *
 * ⚠️ Nothing is awaited in this component's body. An `await` in a server page's body blank-screens
 * its client sibling on this stack — the async next-intl root layout never finishes streaming, with
 * no console error to show for it. Everything this page needs, it asks for after mount.
 */

export const metadata = {
  title: 'Tournaments · Backgammon · MY CLOVER',
  robots: { index: false, follow: false },
}

export default function TournamentsPage() {
  return (
    <Suspense fallback={null}>
      <TournamentsClient />
    </Suspense>
  )
}
