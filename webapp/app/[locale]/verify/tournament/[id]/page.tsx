import type { Metadata } from 'next'
import TournamentVerifyClient from './TournamentVerifyClient'

/**
 * /verify/tournament/[id] — the public, no-login page where anyone re-checks a tournament's bracket
 * draw. Tournaments Phase 2.
 *
 * ⚠️ Nothing is awaited in the page BODY. A server page that fetches in its body keeps its client
 * sibling in the same streaming boundary, and this app's async next-intl root layout never finishes
 * hydrating it — a blank screen with no console error. `generateMetadata` is a different boundary and
 * may fetch; the body may not.
 *
 * ⚠️ Route shape: `/verify/tournament/[id]` is three segments, so it never collides with the lottery
 * draw verifier at `/verify/[id]` — the same arrangement `/verify/game/[id]` already uses. `/verify`
 * is in `localizedRoutes` in proxy.ts, so this page is public and localized-by-URL for free.
 *
 * Copy is English-only for now, like the match verifier: the tournament surface is dark, and its
 * 22-locale pass belongs to the phase that opens it to the public.
 */

type Params = { params: Promise<{ locale: string; id: string }> }

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

async function titleOf(id: string): Promise<string | null> {
  try {
    const res = await fetch(`${API}/api/v1/games/tournaments/${id}/verify`, { cache: 'no-store' })
    if (!res.ok) return null
    const doc = (await res.json()) as { title?: string }
    return doc.title ?? null
  } catch {
    return null
  }
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { id } = await params
  const title = await titleOf(id)

  return {
    title: title ? `Verify the draw · ${title} · MY CLOVER` : 'Verify a tournament draw · MY CLOVER',
    description:
      'Recompute a MY CLOVER tournament bracket from the published seed and the TRON block it was anchored to. Nothing here is taken on trust.',
    // Not indexed: one page per tournament is a lot of thin, near-identical URLs, and the value here
    // is that the page EXISTS and can be reached from the tournament, not that it ranks.
    robots: { index: false, follow: true },
  }
}

export default async function TournamentVerifyPage({ params }: Params) {
  const { id } = await params
  return <TournamentVerifyClient id={id} />
}
