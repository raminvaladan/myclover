import { EMPTY_REGISTRY, type GameSummary, type GamesRegistry } from './registry'

/**
 * MY CLOVER — what a LOGGED-OUT visitor may be told about the Games section. Games Phase 8.
 *
 * ── Why this reads the API and not the database ─────────────────────────────────────────────────
 * The visibility rule ("is the section on, is this game hidden, is this viewer's group excluded") is
 * already stated in three places on purpose: the RLS policies, `GamesService`'s SQL, and
 * `lib/games/registry.ts` for rendering. Reading Supabase directly here would make a FOURTH, and the
 * fourth is the one that goes stale — so these calls go to `GET /api/v1/games*` with **no credentials
 * at all**, which is precisely how a crawler and a logged-out human arrive. The server resolves them
 * into the `guest` group and filters accordingly, and a game hidden from guests answers 404 rather
 * than 403, because "this exists but you can't have it" leaks the roadmap of a dark section.
 *
 * Consequence worth stating plainly: **there is no branch in this file that could accidentally show a
 * dark game.** It cannot see one.
 */

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/**
 * A short cache, not `no-store`. These pages are marketing surfaces served to crawlers and cold
 * visitors, so a few seconds of staleness on a lobby count is worth far more than a round trip per
 * request — and the switches that matter (section on/off, status) converge within the same window.
 */
const NEXT = { revalidate: 30 } as const

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: NEXT })
    // 404 is the ANSWER here, not a failure: it is what an invisible game looks like from outside.
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    // The API being unreachable must not 500 a public page — same posture as app/sitemap.ts.
    return null
  }
}

/** The registry as a guest sees it. An unreachable API degrades to "nothing to show", never a crash. */
export async function getPublicRegistry(): Promise<GamesRegistry> {
  return (await getJson<GamesRegistry>('/api/v1/games')) ?? EMPTY_REGISTRY
}

/** One game, or null when it does not exist / is not visible to a logged-out visitor. */
export async function getPublicGame(slug: string): Promise<GameSummary | null> {
  return getJson<GameSummary>(`/api/v1/games/${encodeURIComponent(slug)}`)
}

/**
 * Anonymized activity for the landing page. Counts and one match id, and the id belongs to a FINISHED
 * match whose verification page is public anyway — so the page can link a real proof instead of
 * describing one. Nobody is named; see `GamesService.GetLobbyJsonAsync`.
 */
export interface PublicLobby {
  slug: string
  open_challenges: number
  in_progress: number
  matches_24h: number
  players_24h: number
  matches_total: number
  latest_verifiable_match: string | null
}

export async function getPublicLobby(slug: string): Promise<PublicLobby | null> {
  return getJson<PublicLobby>(`/api/v1/games/${encodeURIComponent(slug)}/lobby`)
}
