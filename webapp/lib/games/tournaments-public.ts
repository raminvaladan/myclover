import type { Tournament, TournamentBracket, TournamentEntry } from './tournaments'

/**
 * MY CLOVER — what a LOGGED-OUT visitor may be told about a tournament. Tournaments Phase 5.
 *
 * ── Why this reads the API and not the database ─────────────────────────────────────────────────
 * The same reason `lib/games/public.ts` gives for the games registry, and here it is not a style
 * preference but a correctness one. The visibility rule for a tournament has TWO clauses:
 *
 *   1. is this row past `draft` (or mine)?    — stated in RLS **and** in `TournamentService`'s SQL
 *   2. is the tournament SURFACE switched on? — stated ONLY in `TournamentService`'s SQL
 *
 * Clause 2 lives in `games_settings.tournaments.enabled`, which no row policy knows about. A reader
 * that went to `game_tournaments` directly would satisfy RLS and still serve a tournament from a
 * surface the operator has deliberately left dark. The API is the only reader that applies both — so
 * every public read goes through it with **no credentials at all**, which is exactly how a crawler
 * and a logged-out human arrive.
 *
 * Consequence worth stating plainly: **there is no branch in this file that could show a dark
 * tournament.** It cannot see one — a dark surface answers 404, and 404 is the ANSWER, not a failure.
 *
 * ── Why there is no realtime subscription anywhere in Phase 5 ───────────────────────────────────
 * 🩸 The Phase 3 migration applied `REPLICA IDENTITY FULL` to `game_tournament_matches`, which is
 * *necessary* for a filtered `postgres_changes` subscription but is not *sufficient*: Phase 0 granted
 * that table `SELECT … TO authenticated` only and its row policy is `TO authenticated` too, so an
 * anonymous channel would receive nothing at all. Granting `anon` would make it work — and would also
 * punch a hole straight through clause 2 above, because RLS cannot see the surface switch. So the
 * public page POLLS this API. It is the slower answer and the only one that keeps a dark surface
 * dark. See `docs/games-tournaments-plan.md` § Phase 5.
 *
 * ── Isomorphic on purpose ───────────────────────────────────────────────────────────────────────
 * The server pages and the browser's live polling call the SAME functions, so there is one transport
 * and one visibility story rather than two that can drift apart.
 *
 * ── 🩸 Why every read here is `no-store` ────────────────────────────────────────────────────────
 * This started as `next: { revalidate: 15 }` on the server pass — a few seconds of staleness on a
 * spectator page looked free. It is not. MEASURED against a running build: once a tournament had been
 * fetched successfully, the page kept serving that copy **indefinitely** after the API began
 * answering 404 for it — a cache-busting query string did not shake it loose, while a never-requested
 * id correctly rendered "not found". A failed revalidation does not evict the last good entry.
 *
 * That turns the one guarantee this file exists to provide inside out: switch the surface off, cancel
 * a tournament, hide it — and a cached page would go on publishing it, indexed, with `index, follow`
 * in its head. "A dark surface must look absent from outside" cannot be true and cached at the same
 * time, so the cache goes. The cost is one API call per render of a page that is already rendered per
 * request; `/verify/tournament/[id]` has always paid exactly that.
 */

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

const NO_STORE: RequestInit = { cache: 'no-store' }

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API}${path}`, NO_STORE)
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    // The API being unreachable must not 500 a public page — same posture as app/sitemap.ts.
    return null
  }
}

/** One tournament by id or share code, or null when a logged-out visitor may not see it. */
export function getPublicTournament(idOrCode: string): Promise<Tournament | null> {
  return getJson<Tournament>(`/api/v1/games/tournaments/${encodeURIComponent(idOrCode)}`)
}

/** The drawn tree. Null before the draw, and null for anything this visitor may not see. */
export function getPublicBracket(id: string): Promise<TournamentBracket | null> {
  return getJson<TournamentBracket>(`/api/v1/games/tournaments/${encodeURIComponent(id)}/bracket`)
}

/** The confirmed field, in seed order once the draw has run. Empty rather than null on failure. */
export async function getPublicEntries(id: string): Promise<TournamentEntry[]> {
  const doc = await getJson<{ entries: TournamentEntry[] }>(
    `/api/v1/games/tournaments/${encodeURIComponent(id)}/entries`)
  return doc?.entries ?? []
}

/**
 * Every tournament a logged-out visitor may see, open registration first. An empty array is what a
 * dark surface looks like from outside, and callers must treat it as "nothing to show" rather than as
 * an error — `app/sitemap.ts` and `/llms.txt` both depend on that being the honest answer.
 */
export async function listPublicTournaments(slug = 'backgammon', limit = 50): Promise<Tournament[]> {
  const doc = await getJson<{ open: boolean; tournaments: Tournament[] }>(
    `/api/v1/games/tournaments?slug=${encodeURIComponent(slug)}&limit=${limit}&offset=0`)
  if (!doc?.open) return []
  return doc.tournaments ?? []
}
