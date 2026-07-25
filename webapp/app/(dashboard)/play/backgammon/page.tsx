import { Suspense } from 'react'
import PlayBackgammonClient from './PlayBackgammonClient'

/**
 * /play/backgammon — the live table. Games Phase 3.
 *
 * ⚠️ The path is `/play`, NOT `/games`, and that is a guard rather than a preference. `proxy.ts` tests
 * `isLocalizedPublicPath` and RETURNS before it reaches the auth check, matching on prefix — so once
 * the marketing pages put `/games` in `localizedRoutes`, a route at `/games/backgammon` would be
 * handed to the intl middleware and served with no guard at all. Public `/lottery/[id]` versus authed
 * `/lotteries` is the same decision, already made once in this codebase. See the Phase 3 section of
 * docs/games-backgammon-plan.md.
 *
 * ⚠️ Nothing is awaited in this component's body. A server page that fetches in its body blank-screens
 * its client sibling on this stack — the async next-intl root layout never finishes streaming, with no
 * console error to show for it. Everything this page needs, it asks for from the client after mount.
 */

export const metadata = {
  title: 'Backgammon · MY CLOVER',
  robots: { index: false, follow: false },
}

export default function PlayBackgammonPage() {
  // Suspense because the client reads `?c=` (a shared challenge link) with useSearchParams, which opts
  // its subtree out of prerendering and fails the build without a boundary. The fallback is deliberately
  // empty: the table draws its own lobby the moment it mounts, and a skeleton would flash for one frame.
  return (
    <Suspense fallback={null}>
      <PlayBackgammonClient />
    </Suspense>
  )
}
