'use client'

/**
 * MY CLOVER — the auction surface's browser half. Marketplace A2.
 *
 * Reads with a session attached (so the viewer's own position comes back), plus the two writes:
 * bidding and retracting. The anonymous, isomorphic read lives in `auctions.ts`.
 *
 * ── 🩸 There is NO realtime subscription here, and the plan said there would be ────────────────
 * The A2 brief said to copy `useDrawState`'s event-table + realtime shape and poll only for
 * anonymous spectators, noting that A1 had already set `REPLICA IDENTITY FULL` on the three auction
 * tables so this phase would not meet the filtered-UPDATE trap. `REPLICA IDENTITY FULL` is indeed
 * set — and it is necessary, not sufficient. **Read from the live database, 2026-08-21:**
 *
 *   * `anon` and `authenticated` hold **no grants at all** on `auctions`, `auction_bids` or
 *     `auction_ledger` — `service_role` only. A1 closed that door properly (rule 6: the closed door
 *     is the GRANT, not the policy).
 *   * RLS is enabled on all three and there are **zero policies**, so even a grant would read nothing.
 *   * None of the three is in the `supabase_realtime` publication, so no change is published at all.
 *
 * So a browser channel would deliver nothing to anybody, signed in or not — and it would fail
 * silently, which is the worst way for this to be wrong. Opening it up would need a grant, a policy
 * and a publication entry, and it would then punch a hole straight through the surface switch: a row
 * policy cannot see `marketplace_settings.auctions_enabled`, so a signed-in client could read an
 * auction from a surface the operator has switched off. That is exactly the trade the tournaments
 * phase refused for the same reason.
 *
 * **Therefore: poll, for everyone.** It is the slower answer and the only one that keeps a dark
 * surface dark. The cost is bounded by the cadence below, and the countdown — the part that has to
 * feel alive — ticks locally against the server's own clock without touching the network at all.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { AuctionBoard, AuctionPage } from './auctions'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/* ───────────────────────────── transport ───────────────────────────── */

async function accessToken(): Promise<string | null> {
  const { data: { session } } = await createClient().auth.getSession()
  return session?.access_token ?? null
}

async function authed(path: string, init?: RequestInit): Promise<Response> {
  const token = await accessToken()
  return fetch(`${API}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  })
}

/** The API's error body is `{ statusCode, message, error }` — surface `message`, never raw JSON. */
async function errorFrom(res: Response): Promise<Error> {
  try {
    const parsed = JSON.parse(await res.text())
    const m = parsed?.message
    return new Error(Array.isArray(m) ? m.join(' ') : typeof m === 'string' ? m : `Request failed (${res.status})`)
  } catch {
    return new Error(`Request failed (${res.status})`)
  }
}

/**
 * The board, read WITH this viewer's session so `you` comes back populated.
 *
 * 404 is an ANSWER — no such auction, still a draft, or the surface is dark — and the API does not
 * distinguish them on purpose, so neither does this.
 */
export async function getAuctionBoard(id: string): Promise<AuctionBoard | null> {
  try {
    const res = await authed(`/api/v1/auctions/${id}`)
    return res.ok ? ((await res.json()) as AuctionBoard) : null
  } catch {
    return null
  }
}

/** What `claim_auction_bid` decided. `outcome` is a TOKEN, never a sentence to show a human. */
export interface BidOutcome {
  outcome: string
  bid_id: string | null
  /** What the board shows now. On `outbid_by_proxy` the bidder lost and this number still moved. */
  bid_sun: number
  available_sun: number
}

/**
 * Authorise up to `maxSun` on this auction.
 *
 * 🩸 `maxSun` is a CEILING, not the price. `claim_auction_bid` holds the whole authorisation, because
 * that is what the platform may be asked to capture — so a bidder who believes they are reserving the
 * visible number will be surprised by how much of their wallet is spoken for. The bid box says this in
 * words; see the `auctions.bidBox.*` strings.
 *
 * Every refusal comes back as a 200 with a token, because these are DECISIONS the engine returned
 * after doing real work, not errors — an `outbid_by_proxy` raises the board and writes a bid row.
 * P1b's scar is exactly this: signalling a decision by throwing rolls back the writes the decision
 * consists of. Genuine errors (no session, no wallet, no such auction) still throw.
 */
export async function placeBid(id: string, maxSun: number): Promise<BidOutcome> {
  const res = await authed(`/api/v1/auctions/${id}/bid`, {
    method: 'POST',
    body: JSON.stringify({ maxSun }),
  })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as BidOutcome
}

/** Withdraw a live bid. `too_late_to_retract` inside the anti-snipe window — `retract_bid` decides. */
export async function retractBid(id: string): Promise<{ outcome: string }> {
  const res = await authed(`/api/v1/auctions/${id}/retract`, { method: 'POST' })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { outcome: string }
}

/** What `auction_second_chance_respond` decided. `outcome` is a TOKEN, never a sentence. */
export interface SecondChanceOutcome {
  outcome: string
  amount_sun: number
  /** Populated on `insufficient` — what they actually have, so the panel can say the number. */
  available_sun: number
}

/**
 * Take the item, or turn it down, after the auction's winner failed to pay. Marketplace A4.
 *
 * 🩸 **Accepting SPENDS money.** This member was outbid and got their coin back the same second, so
 * nothing has been reserved for them since — the balance question is asked for the first time when
 * they press Accept, and `insufficient` is a perfectly ordinary answer. The offer STANDS after one:
 * their wallet may be funded ten minutes from now, and consuming the offer because somebody looked
 * at it while short would take the item away for the crime of checking.
 *
 * Every refusal is a 200 with a token, for P1b's reason — these are decisions the engine returned
 * after doing real work, not errors. Genuine errors (no session, no wallet) still throw.
 */
export async function respondToSecondChance(id: string, accept: boolean): Promise<SecondChanceOutcome> {
  const res = await authed(`/api/v1/auctions/${id}/second-chance`, {
    method: 'POST',
    body: JSON.stringify({ accept }),
  })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as SecondChanceOutcome
}

/* ───────────────────────────── A5 — Buy-It-Now ───────────────────────────── */

/** What `auction_buy_now` decided. `outcome` is a TOKEN, never a sentence. */
export interface BuyNowOutcome {
  outcome: string
  amount_sun: number
  /** Populated on `insufficient` — what they actually have, so the box can say the number. */
  available_sun: number
}

/**
 * Buy the item outright at the seller's asking price. Marketplace A5.
 *
 * 🩸 **No amount is sent, and that is the point.** The price is the seller's, on the auction row. A
 * client that could send an amount is a client that could send a different one, and a Buy-It-Now
 * whose price is negotiable is a bid.
 *
 * 🎯 **It is a CAPTURE, not a bid.** The server takes a hold, marks a bid `won`, sets the auction
 * `settling` and stops — A4's settlement sweeper collects on the next ten-second tick. So pressing
 * this ENDS the auction and owes money immediately; the copy in `BidBox` says so before the press.
 *
 * Every refusal is a 200 with a token — `buy_now_closed` (somebody bid, so the option is gone),
 * `board_moved:<bid>`, `insufficient`, `no_buy_now`, `own_auction`, `auction_ended`,
 * `below_settlement_floor:<floor>`. Genuine errors (no session, no wallet) still throw.
 */
export async function buyNow(id: string): Promise<BuyNowOutcome> {
  const res = await authed(`/api/v1/auctions/${id}/buy-now`, { method: 'POST' })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as BuyNowOutcome
}

/* ───────────────────────────── A5 — Q&A ───────────────────────────── */

/**
 * Ask the seller about a listing.
 *
 * 🩸 The question is PRIVATE until the seller answers it, and the asker is never named to anybody
 * but an operator. Both are enforced server-side; this function just carries the text.
 *
 * A moderation rejection is a 400 with the platform's existing comment sentence — the same rules the
 * lottery comment path enforces, read from the same settings row. `too_many_pending` comes back as a
 * token instead, because three unanswered questions is a decision rather than a fault.
 */
export async function askQuestion(id: string, body: string): Promise<{ outcome: string; question_id: string | null }> {
  const res = await authed(`/api/v1/auctions/${id}/questions`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { outcome: string; question_id: string | null }
}

/** The seller answers — and THAT is what publishes the question and the answer as a pair. */
export async function answerQuestion(questionId: string, body: string): Promise<{ outcome: string }> {
  const res = await authed(`/api/v1/auctions/questions/${questionId}/answer`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { outcome: string }
}

/** Decline to answer. It stays private for ever, and the asker is not told. */
export async function dismissQuestion(questionId: string): Promise<{ outcome: string }> {
  const res = await authed(`/api/v1/auctions/questions/${questionId}/dismiss`, { method: 'POST' })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { outcome: string }
}

/* ───────────────────────────── A5 — saved searches ───────────────────────────── */

/** One saved search, stored as PARTS. A URL would carry a locale prefix and break with the route. */
export interface SavedSearch {
  id: string
  label: string
  q: string | null
  category: string | null
  sort: string
  created_at: string
}

/** This member's saved searches, newest first. Returns [] on any failure — a bookmark list is not load-bearing. */
export async function listSavedSearches(): Promise<SavedSearch[]> {
  try {
    const res = await authed('/api/v1/auctions/saved-searches')
    if (!res.ok) return []
    return ((await res.json()) as { items: SavedSearch[] }).items ?? []
  } catch {
    return []
  }
}

/**
 * Save a search.
 *
 * Idempotent by the QUERY rather than the label: saving the same list twice renames the existing row
 * instead of growing a second identical one. It notifies nobody — see the migration for why "email me
 * when something matches" is deliberately absent rather than forgotten.
 */
export async function saveSearch(input: {
  label: string; q?: string | null; category?: string | null; sort?: string | null
}): Promise<{ id: string }> {
  const res = await authed('/api/v1/auctions/saved-searches', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { id: string }
}

/** Forget one. Scoped to its owner server-side, so an id from somewhere else deletes nothing. */
export async function deleteSavedSearch(id: string): Promise<void> {
  const res = await authed(`/api/v1/auctions/saved-searches/${id}`, { method: 'DELETE' })
  if (!res.ok) throw await errorFrom(res)
}

/**
 * The viewer's watchlist, read WITH their session. Marketplace A5.
 *
 * A3 shipped the `watching=true` filter on the list endpoint and never gave it a consumer; this is
 * it. Returns an empty page on any failure, exactly as `listPublicAuctions` does, because a dark
 * surface and an unreachable API should both render the ordinary empty state.
 */
export async function listWatchlist(): Promise<AuctionPage> {
  const empty: AuctionPage = { total: 0, page: 1, page_size: 24, items: [], now: '' }
  try {
    const res = await authed('/api/v1/auctions?watching=true&pageSize=48')
    return res.ok ? ((await res.json()) as AuctionPage) : empty
  } catch {
    return empty
  }
}

/**
 * The viewer's OWN listings — what makes `/my-auctions` answer "did my auction go up?".
 *
 * Read through the same public list endpoint with its A5 `seller=` filter, by username, for the
 * reason that filter exists at all: the `auctions_enabled` switch lives inside that one query, and a
 * second "my listings" reader would have had to restate it. The consequence is honest and stated in
 * the UI: this is what the PUBLIC sees under that name — `scheduled` and `live` — so a listing that
 * has ended leaves this list the moment it stops taking bids. The seller's history of ended and sold
 * items is a different reader with a different switch question, and is not this one.
 *
 * Newest first, not ending-soonest: a seller who just pressed "List it" is looking for the one at
 * the top.
 */
export async function listMyListings(username: string): Promise<AuctionPage> {
  const empty: AuctionPage = { total: 0, page: 1, page_size: 24, items: [], now: '' }
  if (!username.trim()) return empty
  try {
    const qs = new URLSearchParams({ seller: username.trim(), sort: 'newest', pageSize: '48' })
    const res = await authed(`/api/v1/auctions?${qs}`)
    return res.ok ? ((await res.json()) as AuctionPage) : empty
  } catch {
    return empty
  }
}

export interface Affordability {
  available_sun: number
  hold_sun: number
  fee_buffer_sun: number
  network: string
}

/**
 * What this viewer may authorise here. Asked when the bid box opens and after a bid lands — never on
 * a timer, because it reads the chain over HTTP.
 *
 * Returns null when it cannot be determined (no wallet on this network, the wallet service is down).
 * 🩸 That is NOT the same as zero, and the bid box must not render it as "you have 0 available": an
 * outage would then read as "you are broke", which is a lie about somebody's own money.
 */
export async function getAffordability(id: string): Promise<Affordability | null> {
  try {
    const res = await authed(`/api/v1/auctions/${id}/affordability`)
    return res.ok ? ((await res.json()) as Affordability) : null
  } catch {
    return null
  }
}

/* ───────────────────────────── A3 — listing an auction ───────────────────────────── */

export interface CreateAuctionInput {
  productId: string
  startPriceSun: number
  reservePriceSun: number | null
  bidIncrementSun: number
  durationHours: number
  startsAt?: string
  /**
   * A5. `null` = no instant purchase, which is the default and the norm. The API refuses one below
   * the opening price OR below the reserve, and `auctions_buy_now_sane` refuses it again as a CHECK
   * — a Buy-It-Now under the reserve would sell the item instantly at a price the seller had just
   * said they would not accept.
   */
  buyNowPriceSun?: number | null
}

/**
 * Open an auction over a product the caller already created.
 *
 * Creator-gated on the server; a non-creator gets 403 with a sentence, which the wizard shows rather
 * than translating away — the answer "only verified creators can list an auction" is the real one.
 */
export async function createAuction(input: CreateAuctionInput): Promise<{ id: string }> {
  const res = await authed('/api/v1/auctions', { method: 'POST', body: JSON.stringify(input) })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { id: string }
}

/**
 * Watch or unwatch. Returns the server's count.
 *
 * 🩸 The count comes back from the server and is used verbatim, rather than the client incrementing
 * its own copy: two people watching the same auction in the same second would otherwise each render a
 * number that is one too low, and neither would ever correct itself.
 */
export async function setWatching(id: string, watching: boolean): Promise<{ watching: boolean; watch_count: number }> {
  const res = await authed(`/api/v1/auctions/${id}/watch`, { method: watching ? 'POST' : 'DELETE' })
  if (!res.ok) throw await errorFrom(res)
  return (await res.json()) as { watching: boolean; watch_count: number }
}

/* ───────────────────────────── the live feed ───────────────────────────── */

/**
 * How often to re-read, by what the auction is doing. The whole cadence policy, stated once.
 *
 * 🎯 The last minutes are the event. Everything before them moves at human speed — a bid every few
 * minutes at best — and a spectator page that hammered a finished auction for ever would be a
 * background cost paid by everyone who left a tab open, which is why an ended auction returns 0 and
 * stops asking entirely.
 */
const ENDGAME_MS = 2_000    // inside the anti-snipe window: bids land and the clock extends
const LIVE_MS = 5_000       // live, but not yet close
const SCHEDULED_MS = 20_000 // waiting to start
const SETTLING_MS = 10_000  // sold → settling: the sweeper ticks every 10s, so match it

function cadenceFor(a: AuctionBoard | null, msLeft: number): number {
  if (!a) return LIVE_MS
  if (a.status === 'scheduled') return SCHEDULED_MS
  if (a.status === 'settling' || a.status === 'ended') return SETTLING_MS
  if (a.status !== 'live') return 0
  // The auction's OWN anti-snipe window decides what "close" means — it is a per-auction snapshot,
  // not a global setting, so a listing with no anti-snipe still gets a sensible last minute.
  const endgame = Math.max(a.anti_snipe_seconds, 60) * 1000
  return msLeft <= endgame ? ENDGAME_MS : LIVE_MS
}

export interface LiveBoard {
  board: AuctionBoard | null
  loading: boolean
  /**
   * `Date.now()` minus the server's clock at the last read. Positive when this device runs fast.
   * Every deadline comparison on the page goes through it — a phone two minutes ahead would otherwise
   * show an auction as finished while it is still taking bids, and hide the bid box at the one moment
   * it matters.
   */
  skewMs: number
  /** Re-read now. Called after a bid or a retraction so the board never shows a stale price. */
  refresh: () => Promise<AuctionBoard | null>
}

/**
 * Keep one auction's board current.
 *
 * `initial` is the server-rendered read, so the page has a price before the first poll returns
 * rather than flashing a spinner over something a crawler could already see.
 */
export function useAuctionBoard(id: string, initial: AuctionBoard | null = null): LiveBoard {
  const [board, setBoard] = useState<AuctionBoard | null>(initial)
  const [loading, setLoading] = useState(initial === null)
  const [skewMs, setSkewMs] = useState(0)
  const alive = useRef(true)

  /**
   * Fold one read into state.
   *
   * 🩸 A failed read leaves the last good board in place rather than blanking the page. An auction
   * that vanished for a single poll (a restart, a blip) must not read as "this auction is gone" —
   * the only thing that legitimately shows nothing is a load that has not happened yet, and that is
   * what `loading` is for.
   */
  const apply = useCallback((next: AuctionBoard | null) => {
    if (next) {
      setBoard(next)
      setSkewMs(Date.now() - new Date(next.server_time).getTime())
    }
    setLoading(false)
  }, [])

  const refresh = useCallback(async (): Promise<AuctionBoard | null> => {
    const next = await getAuctionBoard(id)
    if (!alive.current) return null
    apply(next)
    return next
  }, [id, apply])

  // The first read is written out inline rather than as a call to `refresh`, and that is for the
  // linter rather than for the runtime: `react-hooks/set-state-in-effect` cannot see through a
  // memoized callback to tell that its setState happens in an async continuation, so calling
  // `refresh()` from an effect body reads to it as a synchronous cascade. The awaited IIFE is the
  // shape `PublicBracketClient` already uses, and it is the same work.
  useEffect(() => {
    alive.current = true
    void (async () => {
      const next = await getAuctionBoard(id)
      if (!alive.current) return
      apply(next)
    })()
    return () => { alive.current = false }
  }, [id, apply])

  // The poll. Re-armed on every board change, because the cadence depends on how much clock is left
  // — a single fixed interval would either idle through the endgame or hammer a museum piece.
  useEffect(() => {
    const msLeft = board ? new Date(board.ends_at).getTime() - (Date.now() - skewMs) : 0
    const every = cadenceFor(board, msLeft)
    if (!every) return
    const t = setInterval(() => void refresh(), every)
    return () => clearInterval(t)
  }, [board, skewMs, refresh])

  return { board, loading, skewMs, refresh }
}

/**
 * A clock that advances once a second, so a countdown can re-render without re-reading anything.
 *
 * Separate from the poll on purpose: the clock has to feel alive at about a frame a second, and the
 * network has no business being involved in that.
 *
 * 🩸 It returns a TIMESTAMP rather than a remaining duration, and that is not a style choice. The
 * obvious version — `return endsAt - Date.now()` straight out of the hook — calls an impure function
 * during render, which `react-hooks/purity` refuses: the value would then depend on *when React
 * happened to re-render* rather than on state, and two components reading the same countdown could
 * disagree within one frame. Holding "now" in state makes the render pure and the arithmetic the
 * caller's. This is the pattern `LotteryDetailClient` already uses.
 */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(t)
  }, [everyMs])
  return now
}

/** Milliseconds left until `iso`, judged against the SERVER's clock. Never negative. */
export function msRemaining(iso: string | null | undefined, nowMs: number, skewMs: number): number {
  if (!iso) return 0
  return Math.max(0, new Date(iso).getTime() - (nowMs - skewMs))
}
