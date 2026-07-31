'use client'

import { createClient } from '@/lib/supabase/client'

/**
 * The tournaments client. Tournaments Phase 1.
 *
 * Everything goes through the ASP.NET API rather than reading Supabase directly, for the reason the
 * rest of this section already records: the visibility rule (is the surface open, is this a draft,
 * may this viewer see it) is stated in the migration's RLS AND in `TournamentService`, and a third
 * copy in the browser is a third thing to keep in step. The API is the one that decides.
 *
 * ⚠️ Reading these tables from the browser would ALSO break on the column-scoped grants: Phase 0
 * granted `SELECT (…columns…)` and deliberately left `server_seed` out, so a `select('*')` fails
 * outright with "permission denied" rather than quietly returning the rest. That is the alarm
 * working as designed, and this file is how we never hear it.
 */

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/* ───────────────────────── shapes ───────────────────────── */

export interface TournamentUser {
  id: string
  username: string | null
  avatar_url: string | null
}

export interface PrizeSlice { place: number; bps: number }

export type TournamentStatus =
  | 'draft' | 'registration' | 'drawing' | 'running' | 'finished' | 'cancelled'

export interface Tournament {
  id: string
  game_slug: string
  title: string
  description: string | null
  cover_image_url: string | null
  share_code: string
  type: 'live' | 'scheduled'
  status: TournamentStatus
  creator: TournamentUser | null
  buy_in_sun: number
  is_free: boolean
  network: string
  prize_pool_sun: number
  prize_split: PrizeSlice[]
  creator_fee_bps: number
  rake_bps: number
  capacity: number
  min_players: number
  bracket_size: number | null
  entries_confirmed: number
  match_lengths: Record<string, number>
  cube_enabled: boolean
  speed: string
  registration_closes_at: string | null
  starts_at: string | null
  round_window_hours: number | null
  drawn_at: string | null
  finished_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  draw_commitment: string | null
  created_at: string
  /** This caller's relationship to it, resolved server-side so no client has to derive it. */
  viewer: {
    is_creator: boolean
    /** null when they are not in it. `confirmed` is the only status that is IN the tournament. */
    entry_status: 'pending_payment' | 'confirming' | 'confirmed' | 'refunded' | 'withdrawn' | null
    /**
     * The round this viewer owes, if any. Phase 3: the engine opens a round without anybody pressing
     * anything and puts a presence window on it, so the page has to be able to say "you are up".
     * null for a visitor, for a host, and for anyone whose tournament is over.
     */
    next_match: TournamentNextMatch | null
  }
}

export type BracketNodeStatus =
  | 'pending' | 'ready' | 'in_progress' | 'finished' | 'walkover' | 'bye' | 'void'

/** The viewer's own live node. `match_id` is null until the board exists. */
export interface TournamentNextMatch {
  round: number
  slot: number
  status: BracketNodeStatus
  match_id: string | null
  match_to: number
  /** When the round opened. Before it, the pairing is waiting on a break between rounds. */
  scheduled_at: string | null
  /** 🚨 The forfeit deadline: past this, a player who has not taken their seat walks over. */
  window_ends_at: string | null
  opponent: TournamentUser | null
}

/** One node of the bracket. Scores come from the board and are null until there is one. */
export interface BracketNode {
  slot: number
  status: BracketNodeStatus
  match_id: string | null
  match_to: number
  walkover_reason: string | null
  scheduled_at: string | null
  window_ends_at: string | null
  started_at: string | null
  finished_at: string | null
  winner: string | null
  player_a: TournamentUser | null
  player_b: TournamentUser | null
  score_a: number | null
  score_b: number | null
}

export interface BracketRound {
  round: number
  nodes: BracketNode[]
}

export interface TournamentBracket {
  tournament_id: string
  bracket_size: number | null
  rounds: BracketRound[]
}

export interface TournamentList {
  /** False when the surface is dark for this viewer. The page says so instead of showing an empty list. */
  open: boolean
  total: number
  tournaments: Tournament[]
}

export interface TournamentEntry {
  user: TournamentUser
  status: string
  seed: number | null
  placement: number | null
  joined_at: string
}

/** What a creator may choose from — a projection of the allow-lists the server enforces. */
export interface TournamentOptions {
  can_host: boolean
  enabled: boolean
  capacities: number[]
  /** 🚨 0 until Phase 4 can pay a prize out. The form disables the buy-in rather than let it be typed. */
  max_buy_in_sun: number
  paid_tournaments_open: boolean
  rake_bps: number
  max_creator_fee_bps: number
  registration_min_minutes: number
  registration_max_days: number
  prize_splits: Record<string, PrizeSlice[]>
  max_paid_places: Record<string, number>
  speed_presets: { name: string; per_move_seconds: number; reserve_seconds: number }[]
  match_lengths: number[]
}

export interface CreateTournamentBody {
  slug: string
  title: string
  description?: string | null
  capacity: number
  minPlayers?: number | null
  buyInSun?: number
  creatorFeeBps?: number
  /** A NAME — `winner_takes_all` | `top_2` | `top_3` | `top_4`. Never basis points. */
  prizeSplit: string
  /** A NAME resolved against the platform's presets. Never a number of seconds. */
  speed?: string | null
  matchToDefault?: number | null
  matchToQuarter?: number | null
  matchToSemi?: number | null
  matchToFinal?: number | null
  registrationClosesAt: string
  startsAt?: string | null
}

/* ───────────────────────── transport ───────────────────────── */

async function accessToken(): Promise<string | null> {
  const { data: { session } } = await createClient().auth.getSession()
  return session?.access_token ?? null
}

/**
 * Reads are anonymous by design — a stranger may look at a tournament, exactly as they may look at a
 * lottery — so the token is attached when there is one and its absence is not an error.
 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await accessToken()
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(errorMessage(text, res.status))
  return text ? (JSON.parse(text) as T) : (null as T)
}

/** The API's error body is `{ statusCode, message, error }` — surface `message`, never raw JSON. */
function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body)
    const message = parsed?.message
    if (Array.isArray(message)) return message.join(' ')
    if (typeof message === 'string') return message
  } catch { /* not JSON */ }
  return `Request failed (${status}).`
}

const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })

/* ───────────────────────── the API ───────────────────────── */

export const tournamentApi = {
  list: (slug = 'backgammon', limit = 20, offset = 0) =>
    request<TournamentList>(
      `/api/v1/games/tournaments?slug=${encodeURIComponent(slug)}&limit=${limit}&offset=${offset}`),

  /** By id or by share code — the server accepts either, so a share link needs no separate route. */
  get: (idOrCode: string) =>
    request<Tournament>(`/api/v1/games/tournaments/${encodeURIComponent(idOrCode)}`),

  entries: (id: string) =>
    request<{ tournament_id: string; entries: TournamentEntry[] }>(
      `/api/v1/games/tournaments/${id}/entries`),

  /**
   * The bracket — every round, every node, with live scores. Phase 3.
   *
   * ⚠️ Read, never recomputed. `tournament-verify.ts` can derive the first round from the published
   * seed and that is what the verify page is FOR; a play page that did the same would be a second
   * opinion about who is playing whom, which is exactly what the cross-language fixture contract
   * exists to make unnecessary.
   */
  bracket: (id: string) =>
    request<TournamentBracket>(`/api/v1/games/tournaments/${id}/bracket`),

  options: () => request<TournamentOptions>('/api/v1/games/tournaments/options'),

  create: (body: CreateTournamentBody) => post<Tournament>('/api/v1/games/tournaments', body),

  /** Draft → registration. From here the DB freezes the advertised terms. */
  open: (id: string) => post<Tournament>(`/api/v1/games/tournaments/${id}/open`),

  /**
   * Close registration and commit. Below `min_players` this cancels and releases the field instead.
   * Separate from `draw` on purpose — the commitment must be published BEFORE the anchor block
   * exists, or the seed could be shopped against a hash the server can already see.
   */
  seal: (id: string) => post<unknown>(`/api/v1/games/tournaments/${id}/seal`),

  /**
   * Fold in the committed block and write the bracket. Refuses while that block is not yet final,
   * and says so — that refusal is the guarantee, not an inconvenience. Deterministic from values
   * already published, so whoever presses it cannot change the outcome.
   */
  draw: (id: string) => post<unknown>(`/api/v1/games/tournaments/${id}/draw`),

  register: (id: string) => post<Tournament>(`/api/v1/games/tournaments/${id}/register`),
  withdraw: (id: string) => post<Tournament>(`/api/v1/games/tournaments/${id}/withdraw`),
  cancel: (id: string, reason?: string) =>
    post<Tournament>(`/api/v1/games/tournaments/${id}/cancel`, { reason: reason ?? null }),
}

/* ───────────────────────── small shared helpers ───────────────────────── */

/**
 * The bracket a field of this size actually plays: the SMALLEST power of two ≥ entries, so nobody who
 * entered is turned away and `result − entries` of them get a first-round bye.
 *
 * ⚠️ A render helper ONLY. The real bracket is drawn server-side in Phase 2 from the provably-fair
 * permutation, and this must never become the thing that decides one — it exists so the page can say
 * "16-player bracket, 3 byes" while registration is still open.
 */
export function bracketSizeFor(entries: number): number {
  let b = 1
  while (b < entries) b *= 2
  return Math.max(2, b)
}

/** How many first-round byes a field of this size produces. Always fewer than half the bracket. */
export function byesFor(entries: number): number {
  return entries < 2 ? 0 : bracketSizeFor(entries) - entries
}

/** TRX from sun, for display. Money is never computed in the browser — this only prints it. */
export function trx(sun: number): string {
  return (sun / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 })
}
