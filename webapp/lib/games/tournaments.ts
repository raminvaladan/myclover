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
  /**
   * ISO 3166-1 alpha-2, or null for someone who never picked one (one user in fifteen today).
   *
   * The API ships the CODE and nothing else: `lib/countries.ts` turns it into a flag (the self-hosted
   * flag-icons sprite, because emoji flags do not render on Windows) and into a name in the reader's
   * own language via `Intl.DisplayNames`. A country name sent from the server would arrive in one
   * language and be shown to a reader of another.
   */
  country: string | null
}

export interface PrizeSlice { place: number; bps: number }

/**
 * The lottery ticket's lifecycle, name for name.
 *
 * `pending_payment` holds no seat — a payment that never happens cannot occupy a place in the field.
 * `confirming` DOES hold a seat but is not in the tournament: the coin has left, and the chain has
 * not yet called it final. `confirmed` is the only status that is IN.
 */
export type TournamentEntryStatus =
  | 'pending_payment' | 'confirming' | 'confirmed' | 'refunded' | 'withdrawn'

/**
 * 🩸 What a tournament payout ACTUALLY was.
 *
 * The kind comes from `game_ledger`, and it is the only place it can come from: a prize, a host fee
 * and a refund are all written as `tx_type = 'tournament_prize'`, so the transaction row genuinely
 * cannot tell them apart. Never label one of these from the transaction's type.
 */
export type TournamentPayoutKind =
  | 'tournament_prize' | 'tournament_creator_fee' | 'tournament_refund'

export interface TournamentPayout {
  kind: TournamentPayoutKind
  /** What was OWED, per the ledger. */
  amount_sun: number
  transaction_id: string | null
  tx_hash: string | null
  tx_status: string | null
  /**
   * What actually LEFT the game wallet — the booked amount less the network fee reserve burned to
   * send it. Different from `amount_sun` by that fee, always. Null until a transfer exists.
   */
  sent_sun: number | null
  network: string
  booked_at: string
  paid_at: string | null
}

/**
 * This viewer's own entry, and the money that moved for it. Entry-receipt Phase 1.
 *
 * ⚠️ `amount_sun` is read from the TRANSACTION, not from the tournament's advertised `buy_in_sun`.
 * They agree today. A receipt built on the advertised figure would keep agreeing right up until the
 * day they diverge, and would then be a false document about somebody's money — so anything that
 * shows what a player PAID must read this, and only this.
 *
 * It is null on a FREE entry, because nothing moved. That is why the object exists at all rather
 * than the row being dropped: "entered, paid nothing" and "not entered" are opposite answers.
 */
export interface TournamentEntryDetail {
  id: string
  tournament_id: string
  status: TournamentEntryStatus
  /** The draw's published position, 1-based. Null until the bracket has been drawn. */
  seed: number | null
  placement: number | null
  joined_at: string
  /** Null on a free entry, and null before the buy-in transaction exists. */
  amount_sun: number | null
  transaction_id: string | null
  tx_hash: string | null
  tx_status: string | null
  network: string | null
  paid_at: string | null
  /** Anything paid back out: a prize, a host fee, a refund. Empty until something is. */
  payouts: TournamentPayout[]
}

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
  /**
   * Three counts, three questions — they are not alternatives to pick from at random, and picking
   * the wrong one is how a player was shown a free seat and then refused it.
   *
   * - `entries_confirmed` — money PROVEN. What `SealAsync` builds the field from, so it answers
   *   `min_players`, the bracket size, the byes, and everything about the prize pool.
   * - `entries_held` — what `RegisterAsync` decides CAPACITY on (`confirming` + `confirmed`). Every
   *   "how full is it" — the meter, `n / capacity`, "is it full" — is this one.
   * - `entries_paying` — the difference, so a surface can name it out loud rather than leaving a
   *   number that moves for no visible reason.
   */
  entries_confirmed: number
  entries_held: number
  entries_paying: number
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
    entry_status: TournamentEntryStatus | null
    /**
     * The same entry, and the money behind it. Entry-receipt Phase 1. Null for a visitor, for a
     * non-entrant, and for anyone logged out. `entry_status` stays beside it because four surfaces
     * already read it.
     */
    entry: TournamentEntryDetail | null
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
  /** Phase 6: the pairing's own id — what the reschedule routes act on. */
  node_id: string
  round: number
  slot: number
  status: BracketNodeStatus
  match_id: string | null
  match_to: number
  /**
   * When this pairing may be seated.
   *
   * - **live**: the moment its round opened (a break between rounds may put it slightly ahead).
   * - **scheduled** (Phase 6): the APPOINTMENT — by default the round deadline, and movable EARLIER
   *   by mutual agreement of the two players. The board is not dealt until it arrives.
   */
  scheduled_at: string | null
  /** 🚨 The forfeit deadline: past this, a player who has not taken their seat walks over. */
  window_ends_at: string | null
  /** Phase 6, scheduled only: an earlier time one of the two has offered. Null when nothing stands. */
  proposed_start_at: string | null
  /** Who offered it. Compare against your own id to know whether you are waiting or deciding. */
  proposed_by: string | null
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

/**
 * One buy-in of this caller's, as the wallet history needs it — just enough to IDENTIFY the
 * tournament behind a `tournament_entry` transaction. The receipt itself is then built from the
 * tournament and the entry, through the same mapping the tournament page uses.
 */
export interface TournamentEntryRow {
  transaction_id: string
  tournament_id: string
  title: string
  share_code: string
  status: TournamentEntryStatus
  entered_at: string
}

/**
 * What the player owes a table, in order of consequence.
 *
 * Six, because they are six different sentences and one of them costs money. Collapsing them into
 * "you have something on" would put an appointment two days out and a forfeit clock with four
 * minutes left behind the same words — which is how a warning stops being read.
 *
 * - `resume` — a board is under way. Nothing outranks it.
 * - `seat_now` — 🚨 the board is dealt and the presence window is running. `at` is the forfeit
 *   deadline, and it is the only kind that may take over the screen.
 * - `appointment` — a scheduled pairing whose board is deliberately NOT dealt yet. `at` is when it
 *   will be.
 * - `waiting` — a live pairing between rounds: opponent known, no board. Informative.
 * - `in_play` — still in a running bracket whose next round is not paired yet. No clock.
 * - `enrolled` / `drawing` — signed up and nothing has started. `at` is the registration deadline
 *   for `enrolled`, and null while the draw runs.
 */
export type TableCallKind =
  | 'resume' | 'seat_now' | 'appointment' | 'waiting' | 'in_play' | 'enrolled' | 'drawing'

/** The one thing this player is expected at. See `tournamentApi.myCall`. */
export interface TableCall {
  kind: TableCallKind
  tournament_id: string
  title: string
  share_code: string
  slug: string
  round: number | null
  node_id: string | null
  match_id: string | null
  match_to: number | null
  /**
   * ONE time field, whichever clock this kind has: a forfeit deadline, an appointment, or a
   * registration close. Null when the kind has no clock. A client choosing between three nullable
   * timestamps is a client with three chances to render the wrong one.
   */
  at: string | null
  opponent: { username: string; avatar_url: string | null } | null
}

/**
 * One tournament payout of this caller's, as the wallet history needs it: the transaction it was
 * carried by, and what it ACTUALLY was. See `tournamentApi.myTournamentTransactions`.
 */
export interface TournamentPayoutRow {
  transaction_id: string
  kind: TournamentPayoutKind
  tournament_id: string
  title: string
  share_code: string
  /** What the ledger booked. The transaction's own `amount` is what was sent, less the network fee. */
  amount_sun: number
  network: string
  booked_at: string
}

/** One country that actually hosts something, and how many. The filter's options come from here. */
export interface CountryFacet { code: string; count: number }

/**
 * One row of the leaderboard. Every field but `rank` and `is_me` is a tally of finished tournaments.
 *
 * 🚨 `prize_sun` is what the tournament AWARDED, read from the entry rather than from a confirmed
 * transaction — a prize still retrying on chain was still won, and a board that waited for the
 * payout to settle would demote a champion for an infrastructure delay.
 */
export interface TopPlayer {
  rank: number
  user: TournamentUser
  /** Confirmed entries in tournaments that reached `finished`. Cancelled ones count for nobody. */
  played: number
  titles: number
  podiums: number
  prize_sun: number
  /** True for the reader's own row, so the page can point at it without a second request. */
  is_me: boolean
}

export interface TopPlayerList { players: TopPlayer[] }

export interface TournamentList {
  /** False when the surface is dark for this viewer. The page says so instead of showing an empty list. */
  open: boolean
  /** How many match the CURRENT search + country filter — not how many exist. Drives "load more". */
  total: number
  /**
   * The countries with something to show, busiest first.
   *
   * 🎯 Computed from the set matching the SEARCH only, deliberately not narrowed by the country
   * filter itself — otherwise picking one country collapses the dropdown to that single option and
   * there is no way back except clearing it.
   */
  countries: CountryFacet[]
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
  /** Bracket sizes for the LIVE (one-sitting) type. */
  capacities: number[]
  /** Phase 6: bracket sizes for the SCHEDULED type — the one that reaches 1024. */
  scheduled_capacities: number[]
  /** Phase 6: the round windows a scheduled tournament may pick, in hours. */
  round_window_hours: number[]
  /** Phase 6: how long before an appointment both players are reminded. */
  reminder_lead_minutes: number
  /** 🚨 0 until Phase 4 can pay a prize out. The form disables the buy-in rather than let it be typed. */
  max_buy_in_sun: number
  paid_tournaments_open: boolean
  /** What the platform takes. 1000 bps = 10%, the same ten a lottery takes. */
  rake_bps: number
  /**
   * What the HOST takes, and it is stated rather than asked for — 2026-08-03. The wizard shows this
   * number; it does not offer a field to change it. See `TournamentSettings.CreatorFeeBps`.
   */
  creator_fee_bps: number
  /** The ceiling `creator_fee_bps` is read through. No longer a range a creator picks inside of. */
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
  /**
   * Phase 6. A NAME resolved server-side, like every other term — `live` (one sitting) or
   * `scheduled` (deadline rounds). Which capacities are on offer depends on it.
   */
  type?: 'live' | 'scheduled'
  /** Phase 6, scheduled only: 12, 24 or 48. Sending one on a live tournament is refused. */
  roundWindowHours?: number | null
  capacity: number
  minPlayers?: number | null
  buyInSun?: number
  /**
   * A preset NAME — `winner_takes_all` | `top_2` | `top_3` | `top_4`. Read only when `winners` is
   * absent; the wizard sends `winners` and leaves this off.
   */
  prizeSplit?: string
  /**
   * 🎯 The split the CREATOR drew, which is what hosting a lottery here has always meant: one entry
   * per paid place, `place` 1..n with no gaps, `bps` summing to exactly 10000. Wins over `prizeSplit`.
   *
   * ⚠️ Basis points, not percent — 33% is 3300. The conversion happens once, at submit, in the same
   * place TRX becomes sun.
   */
  winners?: PrizeSlice[]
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

/**
 * The same request, except that **404 is an ANSWER rather than a failure**.
 *
 * 🩸 A buy-in the chain reverts DELETES the entry row, so "there is no entry" is exactly how a
 * payment that did not go through is recorded. A caller that treated 404 as an error would show a
 * spinner forever on the one outcome it most needs to explain — so the status is resolved here, once,
 * instead of every caller parsing an error message to guess at it.
 */
async function requestOrNull<T>(path: string): Promise<T | null> {
  const token = await accessToken()
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (res.status === 404) return null
  const text = await res.text()
  if (!res.ok) throw new Error(errorMessage(text, res.status))
  return text ? (JSON.parse(text) as T) : null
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
  /**
   * One PAGE of tournaments, already searched and filtered by the server.
   *
   * 🚨 Never fetch the lot and filter here. The room is built to survive a growing table, and a
   * client-side filter has to download every row to do its job — the cost is the fetch, not the
   * loop. `q` matches title or host username; `country` is an ISO alpha-2 code.
   */
  list: (slug = 'backgammon', opts: {
    limit?: number; offset?: number; q?: string; country?: string; mine?: boolean
  } = {}) => {
    const p = new URLSearchParams({
      slug,
      limit: String(opts.limit ?? 12),
      offset: String(opts.offset ?? 0),
    })
    // Omitted rather than sent empty: the server treats a blank `q` as "no filter" anyway, but a
    // URL that carries `&q=` on every keystroke-cleared search is a different cache key for the
    // same question.
    if (opts.q?.trim()) p.set('q', opts.q.trim())
    if (opts.country) p.set('country', opts.country)
    // The "hosted by me" tab. A server-side filter for the same reason the search is one — a tab
    // that fetched the table and filtered it here would download every tournament to show a few.
    if (opts.mine) p.set('mine', 'true')
    return request<TournamentList>(`/api/v1/games/tournaments?${p.toString()}`)
  },

  /**
   * The leaderboard: who this section has actually produced.
   *
   * 🎯 Every column is a COUNT of something that happened — tournaments played, titles, podiums,
   * prize won — computed on the server from finished tournaments and the engine's own `placement`.
   * There is no rating and no formula, deliberately: a platform whose claim is "recompute it
   * yourself" cannot have one screen driven by a number nobody can check.
   */
  topPlayers: (slug = 'backgammon', limit = 20) =>
    request<TopPlayerList>(
      `/api/v1/games/tournaments/top-players?slug=${encodeURIComponent(slug)}&limit=${limit}`),

  /** By id or by share code — the server accepts either, so a share link needs no separate route. */
  get: (idOrCode: string) =>
    request<Tournament>(`/api/v1/games/tournaments/${encodeURIComponent(idOrCode)}`),

  entries: (id: string) =>
    request<{ tournament_id: string; entries: TournamentEntry[] }>(
      `/api/v1/games/tournaments/${id}/entries`),

  /**
   * YOUR entry alone — what the purchase modal polls while the coin is moving. Entry-receipt Phase 1.
   *
   * 🩸 **`null` means you have no entry, and that is a complete answer.** It is what a visitor gets,
   * and it is what a player whose buy-in reverted gets, because that path deletes the row. During a
   * purchase poll — where an entry demonstrably existed a moment ago — null therefore means the
   * payment did not go through, and nothing was charged.
   *
   * Deliberately not behind the dark-surface gate on the server: it is read while somebody's money is
   * in flight, and a section being switched off mid-payment must not be reported as a failed payment.
   */
  myEntry: (id: string) =>
    requestOrNull<TournamentEntryDetail>(`/api/v1/games/tournaments/${id}/entry`),

  /**
   * The tournament money behind this caller's wallet rows, both halves keyed by transaction id.
   *
   * 🩸 **`payouts` exists because `tx_type` lies.** A prize, a host fee and a refund are all written
   * as `tx_type = 'tournament_prize'`, so the wallet history — which labels rows by type — cannot
   * tell a cancelled tournament's refund from winnings. The kind comes from `game_ledger`, which is
   * the only place that knows.
   *
   * **`entries` exists because a transaction cannot name its tournament.** A `tournament_entry` row
   * carries no tournament id in any column or note, so without this the wallet history could not
   * open the receipt for the row a player is most likely to click.
   */
  myTournamentTransactions: () =>
    request<{ entries: TournamentEntryRow[]; payouts: TournamentPayoutRow[] }>(
      '/api/v1/games/tournaments/my-transactions'),

  /**
   * <b>Where this player is expected right now, across every tournament they are in — or null.</b>
   *
   * The only tournament read that can be made from a page which has nothing to do with tournaments,
   * and the whole reason it exists: a registrant closes the tab, comes back on the dashboard, and
   * something has to know that a board is dealt and a forfeit window is running. `viewer.next_match`
   * answers the same question but only for a tournament you have already opened — which is exactly
   * the page a lost player cannot find.
   *
   * 204 comes back as `null` through `request`'s empty-body path, and 204 is the common answer.
   */
  myCall: () => request<TableCall | null>('/api/v1/games/tournaments/my-call'),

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

  /**
   * Change a tournament that is still a DRAFT. Creator-only, and the server refuses it the moment
   * the tournament is published — the same terms lock the database enforces, stated once more where
   * a client can be told about it politely instead of by a trigger.
   *
   * The body is the SAME shape as create, deliberately: the server resolves both through one
   * validator, so a form that can create can edit with no second set of rules to keep in step.
   */
  updateDraft: (id: string, body: CreateTournamentBody) =>
    request<Tournament>(`/api/v1/games/tournaments/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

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

  /**
   * Mutual-agreement rescheduling for the SCHEDULED type. Tournaments Phase 6.
   *
   * A scheduled pairing's appointment defaults to the round deadline; these three move it EARLIER,
   * and only earlier — pushing a match back would let two players extend a round the rest of the
   * field is waiting on. All three are a PLAYER's press, never the host's, and the server refuses
   * anyone who is not one of the pairing's two with a 404 rather than a 403.
   */
  propose: (id: string, nodeId: string, startAt: string) =>
    post<TournamentSchedule>(`/api/v1/games/tournaments/${id}/nodes/${nodeId}/propose`, { startAt }),

  /** Accept the standing proposal. Only the player who did NOT make it may. */
  acceptProposal: (id: string, nodeId: string) =>
    post<TournamentSchedule>(`/api/v1/games/tournaments/${id}/nodes/${nodeId}/accept`),

  /** Withdraw your own proposal, or decline theirs. */
  declineProposal: (id: string, nodeId: string) =>
    post<TournamentSchedule>(`/api/v1/games/tournaments/${id}/nodes/${nodeId}/decline`),
}

/** What the three reschedule presses hand back — the node as the server now holds it. */
export interface TournamentSchedule {
  node_id: string
  round: number
  slot: number
  status: BracketNodeStatus
  scheduled_at: string | null
  window_ends_at: string | null
  proposed_start_at: string | null
  proposed_by: string | null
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
