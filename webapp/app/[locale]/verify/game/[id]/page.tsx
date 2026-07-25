import type { Metadata } from 'next'
import GameVerifyClient from './GameVerifyClient'

/**
 * /verify/game/[id] — the public, no-login page where anyone re-checks a finished match.
 * Games Phase 4.
 *
 * ⚠️ Nothing is awaited in the page BODY. A server page that fetches in its body keeps its client
 * sibling in the same streaming boundary, and this app's async next-intl root layout never finishes
 * hydrating it — a blank screen with no console error. `generateMetadata` is a different boundary and
 * may fetch; the body may not.
 *
 * ⚠️ Route shape: `/verify/game/[id]` is three segments, so it never collides with the draw verifier
 * at `/verify/[id]`. `/verify` is already in `localizedRoutes` in proxy.ts, so this page is public and
 * localized-by-URL for free.
 *
 * Copy is English-only for now — the Games section is dark and its 22-locale pass belongs to the
 * phase that opens it to the public.
 */

type Params = { params: Promise<{ locale: string; id: string }> }

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

interface Summary {
  gameSlug: string
  players: { a: { displayName: string | null; username: string | null } | null; b: { displayName: string | null; username: string | null } | null }
}

async function summaryOf(id: string): Promise<Summary | null> {
  try {
    const res = await fetch(`${API}/api/v1/games/matches/${id}/verify`, { cache: 'no-store' })
    return res.ok ? ((await res.json()) as Summary) : null
  } catch {
    return null
  }
}

const nameOf = (p: { displayName: string | null; username: string | null } | null | undefined) =>
  p?.displayName || p?.username || 'a player'

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { id } = await params
  const snap = await summaryOf(id)

  // An unknown or still-running match gets not-found metadata. The status stays 200 (this app's async
  // root layout streams the shell before notFound() could set a header) — noindex is what keeps it out
  // of the index regardless.
  if (!snap) return { title: 'Match not found', robots: { index: false, follow: false } }

  const title = `Verify match — ${nameOf(snap.players.a)} vs ${nameOf(snap.players.b)}`
  const description =
    'Independently re-check this backgammon match on MY CLOVER: recompute every dice roll from the published seeds and an on-chain TRON block, and replay every move against the rules — in your own browser.'

  return {
    title,
    description,
    openGraph: { title, description, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default async function VerifyGamePage({ params }: Params) {
  const { id } = await params
  return <GameVerifyClient id={id} />
}
