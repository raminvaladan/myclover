import { Suspense } from 'react'
import PlayHubClient from './PlayHubClient'

/**
 * /play — the Games hub for a signed-in player.
 *
 * ── Why this page exists ─────────────────────────────────────────────────────────────────────────
 * Until now the app's Games menu entry pointed straight at `/play/backgammon`, which was correct for
 * exactly as long as there was one game. A section that is about to hold several needs a room you
 * arrive in and choose from — otherwise the second game has nowhere to be, and the menu has to pick a
 * favourite. So: this lists every game the API says this viewer may see, and each card leads to that
 * game's own lobby, where the stake and the opponent are chosen.
 *
 * ⚠️ Nothing is awaited in this body. A server page that fetches in its body blank-screens its client
 * sibling on this stack — the async next-intl root layout never finishes streaming it, with no console
 * error to show for it. `/play/backgammon` carries the same warning for the same reason.
 *
 * ⚠️ `/play`, not `/games`. `/games` is the PUBLIC marketing prefix and is in `localizedRoutes`, which
 * `proxy.ts` matches by prefix and returns on BEFORE the auth check — an authed page under it would be
 * served with no guard. `/play` is in `protectedRoutes` and stays there.
 */

export const metadata = {
  title: 'Games · MY CLOVER',
  robots: { index: false, follow: false },
}

export default function PlayHubPage() {
  return (
    <Suspense fallback={null}>
      <PlayHubClient />
    </Suspense>
  )
}
