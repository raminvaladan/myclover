import { Suspense } from 'react'
import TournamentsHubClient from './TournamentsHubClient'

/**
 * /play/tournaments — the section's own room, across every game. Step 1: the empty shell.
 *
 * ── Why this is not `/tournaments` ───────────────────────────────────────────────────────────────
 * ⚠️ `/tournaments` is the PUBLIC bracket surface and is in `proxy.ts`'s `localizedRoutes`, which is
 * matched by PREFIX and returns BEFORE the auth check — an authed page under it would be served to
 * anybody, logged out, with no guard. That file says so in as many words, and it is not a rule this
 * page gets to reinterpret.
 *
 * 🚨 Nor can the fix be "add `/tournaments` to `protectedRoutes`": that list is tested with a plain
 * `pathname.startsWith(r)`, so a protected `/tournament(s)` prefix would also swallow the PUBLIC list
 * and put a login wall in front of the one page the whole section exists to be seen on. `/play` is
 * already protected, contains no public route, and is where this room's siblings live.
 *
 * The URL is an implementation detail of the guard. What the reader sees is a top-level Tournament
 * entry in the sidebar, which is the thing that was actually asked for.
 *
 * ── Why it is game-agnostic ──────────────────────────────────────────────────────────────────────
 * `/play/backgammon/tournaments` is backgammon's own room and stays exactly where it is. This one is
 * the section: it is meant to hold a tournament for any game the platform runs, which is why it sits
 * beside `/play/backgammon` rather than inside it.
 *
 * ⚠️ Nothing is awaited in this body. An `await` in a server page's body blank-screens its client
 * sibling on this stack — the async next-intl root layout never finishes streaming it, with no
 * console error to show for it. Everything this room needs, it asks for after mount.
 */

export const metadata = {
  title: 'Tournaments · MY CLOVER',
  robots: { index: false, follow: false },
}

export default function TournamentsHubPage() {
  return (
    <Suspense fallback={null}>
      <TournamentsHubClient />
    </Suspense>
  )
}
