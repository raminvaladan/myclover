/**
 * MY CLOVER — an auction, as anybody may read it. Marketplace A2. Isomorphic (server + browser).
 *
 * ── Why every read goes through the API and never through Supabase ──────────────────────────────
 * The same reason `lib/games/tournaments-public.ts` writes out at length, and here it is a
 * correctness question rather than a style one. Whether an auction may be shown has TWO clauses:
 *
 *   1. is this row past `draft` (or mine)?     — a row fact, which RLS could state
 *   2. is the auction SURFACE switched on?     — `marketplace_settings.auctions_enabled`
 *
 * Clause 2 lives in a settings row that no row policy knows about. A reader that went to `auctions`
 * directly would satisfy RLS and still publish an auction from a surface the operator has switched
 * off. `AuctionBoardService` is the only reader that applies both, so everything here goes through
 * it — which is also why **there is no branch in this file that could show a dark auction**. It
 * cannot see one: 404 is the ANSWER, not a failure.
 *
 * ── 🩸 No caching, at all ───────────────────────────────────────────────────────────────────────
 * `nextjs-cached-read-outlives-source` is the scar, and an auction is the worst possible thing to
 * cache: its price changes every few seconds, its clock is the whole product, and a cached copy that
 * survived the surface being switched off would go on publishing a dark auction, indexed. Tournaments
 * measured exactly that — once a page had been fetched successfully it kept serving that copy
 * indefinitely after the API began answering 404, and a cache-busting query string did not shake it
 * loose. So: `no-store`, everywhere, deliberately.
 *
 * ── What is NOT here ────────────────────────────────────────────────────────────────────────────
 * Bidding and retracting need a session, so they live in `auctions-client.ts` behind `'use client'`.
 * This file is what a crawler and a logged-out human get, and it carries no credentials at all.
 */

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/* ───────────────────────────── shapes ───────────────────────────── */

/** One line on the public price board. There is no `bidder_id` here, and there never will be. */
export interface AuctionBid {
  /**
   * The bidder's anonymous handle for THIS auction — 1 for whoever bid first, 2 for the next new
   * bidder, and so on. Stable across polls, meaningless anywhere else. See `AuctionBoardService` for
   * why the price board is public and the people on it are not.
   */
  seq: number
  /** What the board showed after this bid landed. Never anybody's authorised maximum. */
  amount_sun: number
  status: 'active' | 'outbid' | 'retracted' | 'won' | 'lost'
  kind: 'manual' | 'proxy'
  created_at: string
  is_you: boolean
}

export interface AuctionSeller {
  username: string | null
  display_name: string | null
  avatar_url: string | null
  /** ISO 3166-1 alpha-2. `lib/countries.ts` turns it into a flag and a name in the reader's language. */
  country: string | null
  is_you: boolean
}

/** `seller_fulfilment_stats()`, live since M4. `in_flight` is busy, not suspect. */
export interface AuctionReputation {
  delivered: number
  failed: number
  disputed_lost: number
  strikes: number
  in_flight: number
}

export interface AuctionProduct {
  id: string
  title: string
  description: string | null
  condition: string | null
  estimated_value_sun: number | null
  ships_worldwide: boolean
  ships_to: string[] | null
  cash_alternative: boolean
  images: { id: string; url: string; width: number | null; height: number | null }[]
  category: { id: string; slug: string; name: string; name_i18n: Record<string, string> | null; icon: string | null } | null
}

/** This viewer's own position. Every field degrades to the public answer when nobody is signed in. */
export interface AuctionYou {
  signed_in: boolean
  is_seller: boolean
  /** Are they the standing top bidder — the one person whose coin is actually reserved. */
  is_top: boolean
  /** Their OWN authorised ceiling. Served to them and to nobody else; null when they have no live bid. */
  max_sun: number | null
  /** What is reserved out of their wallet against this auction, right now. */
  hold_sun: number
  /**
   * 🩸 A PREDICTION of what `claim_auction_bid` will demand, for display only. The board can move
   * between the read and the bid — when it does, the server answers `too_low:<min>` and THAT number
   * is the truth. Never let this field win an argument with the token.
   */
  min_next_sun: number
  can_retract: boolean
  /** A3: this viewer's own bookmark, and only ever their own. */
  watching: boolean
  /**
   * A4: the item, offered to THIS viewer because the auction's winner could not pay.
   *
   * 🩸 Served only to the person being asked. An offer names an underbidder and the maximum they were
   * willing to pay, and A2 made bidders permanently anonymous exactly so that number stays private —
   * so this is a projection rule (`AuctionBoardService`), not something RLS could have done.
   *
   * Their coin is NOT reserved: only the top bidder ever held funds, so accepting spends money that
   * may no longer be there. `null` for everybody, always, except during their own live offer.
   */
  second_chance: { amount_sun: number; due_at: string } | null
}

export interface AuctionBoard {
  id: string
  status: 'draft' | 'scheduled' | 'live' | 'ended' | 'settling' | 'sold' | 'unsold' | 'cancelled'
  network: string
  starts_at: string
  ends_at: string
  ended_at: string | null
  anti_snipe_seconds: number
  extension_count: number
  start_price_sun: number
  bid_increment_sun: number
  current_bid_sun: number | null
  /** Whether a reserve exists — never its value. A reserve whose number is public is not a reserve. */
  has_reserve: boolean
  reserve_met: boolean
  bid_count: number
  bidder_count: number
  /** A3: how many people are watching. A COUNT and never a list. */
  watch_count: number
  seller: AuctionSeller
  reputation: AuctionReputation | null
  product: AuctionProduct
  bids: AuctionBid[]
  you: AuctionYou
  /** Named only to the seller, the winner and an admin. To everybody else: the price, and nothing more. */
  winner: { username?: string | null; display_name?: string | null; avatar_url?: string | null; amount_sun: number; is_you?: boolean } | null
  /**
   * The database's clock, at the moment of this read. The countdown corrects against it — a phone
   * whose clock is two minutes fast would otherwise show an auction as over while it is still taking
   * bids, and hide the bid box at the one moment it matters.
   */
  server_time: string
}

/* ───────────────────────────── transport ───────────────────────────── */

/**
 * One auction, with no credentials attached — what a crawler and a logged-out visitor see.
 *
 * `null` covers "no such auction", "still a draft" and "the surface is dark" without distinguishing
 * them, because the API deliberately does not distinguish them either: telling them apart would turn
 * the endpoint into an oracle for which auction ids exist.
 */
export async function getPublicAuction(id: string): Promise<AuctionBoard | null> {
  try {
    const res = await fetch(`${API}/api/v1/auctions/${id}`, { cache: 'no-store' })
    return res.ok ? ((await res.json()) as AuctionBoard) : null
  } catch {
    // The API being unreachable must not 500 a public page — the posture `app/sitemap.ts` uses.
    return null
  }
}

/* ───────────────────────────── A3 — the public list ───────────────────────────── */

/** One card. Deliberately less than a board: one image, the price, the clock, the counts. */
export interface AuctionCard {
  id: string
  status: AuctionBoard['status']
  starts_at: string
  ends_at: string
  start_price_sun: number
  current_bid_sun: number | null
  bid_increment_sun: number
  has_reserve: boolean
  reserve_met: boolean
  bid_count: number
  watch_count: number
  watching: boolean
  title: string
  image: string | null
  category: { slug: string; name: string; name_i18n: Record<string, string> | null; icon: string | null } | null
  seller: { username: string | null; display_name: string | null } | null
}

export interface AuctionPage {
  total: number
  page: number
  page_size: number
  items: AuctionCard[]
  /** The server's clock at the moment of this read — every card counts down from the same instant. */
  now: string
}

export type AuctionSort = 'ending' | 'new' | 'price' | 'price_high'

/** The sorts the list offers, as NAMES. Never a column — see `AuctionBoardService.ListJsonAsync`. */
export const AUCTION_SORTS: AuctionSort[] = ['ending', 'new', 'price', 'price_high']

const EMPTY_PAGE: AuctionPage = { total: 0, page: 1, page_size: 24, items: [], now: '' }

/**
 * The public list, with no credentials attached.
 *
 * 🩸 While the surface is dark this returns an EMPTY page rather than null, and that is the same
 * decision the API makes: a section nobody has opened looks, from outside, exactly like a section
 * with nothing in it. The page then renders its ordinary empty state instead of a special case, and
 * the sitemap correctly advertises nothing.
 */
export async function listPublicAuctions(opts: {
  category?: string
  q?: string
  sort?: AuctionSort
  page?: number
  pageSize?: number
} = {}): Promise<AuctionPage> {
  const qs = new URLSearchParams()
  if (opts.category) qs.set('category', opts.category)
  if (opts.q) qs.set('q', opts.q)
  if (opts.sort) qs.set('sort', opts.sort)
  if (opts.page) qs.set('page', String(opts.page))
  if (opts.pageSize) qs.set('pageSize', String(opts.pageSize))

  try {
    const res = await fetch(`${API}/api/v1/auctions?${qs}`, { cache: 'no-store' })
    return res.ok ? ((await res.json()) as AuctionPage) : EMPTY_PAGE
  } catch {
    // The API being unreachable must not 500 a public page — the posture `app/sitemap.ts` uses.
    return EMPTY_PAGE
  }
}

/* ───────────────────────────── display helpers ───────────────────────────── */

/** sun → a human number. The platform's one conversion, matching `trxLabel` in the games section. */
export function coinLabel(sun: number | null | undefined, locale?: string): string {
  return ((sun ?? 0) / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 6 })
}

/**
 * A typed amount → sun, or null when it is not a number this platform can hold.
 *
 * 🩸 It never rewrites what was typed — see `numeric-input-must-not-rewrite`. The caller keeps the
 * raw string and asks this whether it is valid yet; a field that reformats mid-keystroke eats the
 * decimal point the moment somebody types "1.".
 *
 * Parsed in the INTEGER domain rather than by multiplying a float: `0.1 * 1e6` is 100000.00000000001,
 * and a bid is money.
 */
export function parseCoinToSun(raw: string): number | null {
  const s = raw.trim()
  if (!s || !/^\d*\.?\d*$/.test(s) || s === '.') return null
  const [whole, frac = ''] = s.split('.')
  if (frac.length > 6) return null
  const sun = Number(whole || '0') * 1_000_000 + Number((frac + '000000').slice(0, 6))
  return Number.isSafeInteger(sun) && sun > 0 ? sun : null
}

/**
 * Is this auction still taking bids, judged against the SERVER's clock rather than the reader's?
 *
 * `skewMs` is `Date.now() - server_time` at the last read. An auction ends when the database says it
 * does, and the anti-snipe extension means `ends_at` moves — so a client that trusted its own clock
 * would hide the bid box during exactly the seconds an extension exists to keep open.
 */
export function isBiddable(a: AuctionBoard, skewMs: number): boolean {
  return a.status === 'live' && new Date(a.ends_at).getTime() > Date.now() - skewMs
}
