import ReplayClient from './ReplayClient'

/**
 * /play/backgammon/history/[id] — watch a finished match again. Games Phase 9.
 *
 * ⚠️ Nothing is awaited in the body — same rule as every other page in this section.
 *
 * `noindex`, and that is not a hedge: this is the ENTERTAINMENT view of a match, reached from a
 * player's own history. The canonical, public, indexable rendering of the very same transcript is
 * /verify/game/[id], and two indexable pages over one record would be competing with each other.
 */

type Params = { params: Promise<{ id: string }> }

export const metadata = {
  title: 'Match replay · MY CLOVER',
  robots: { index: false, follow: false },
}

export default async function BackgammonReplayPage({ params }: Params) {
  const { id } = await params
  return <ReplayClient id={id} />
}
