import HistoryClient from './HistoryClient'

/**
 * /play/backgammon/history — a player's own record. Games Phase 9.
 *
 * ⚠️ Nothing is awaited in this component's body, for the same reason as the table itself: a server
 * page that fetches in its body blank-screens its client sibling on this stack, because the async
 * next-intl root layout never finishes streaming it — and there is no console error to find. The
 * client asks for its own data after mount.
 *
 * `noindex` because it is one person's private record. The PUBLIC record of any single match already
 * exists, is anonymous-readable and is the thing worth indexing: /verify/game/[id].
 */

export const metadata = {
  title: 'Your backgammon matches · MY CLOVER',
  robots: { index: false, follow: false },
}

export default function BackgammonHistoryPage() {
  return <HistoryClient />
}
