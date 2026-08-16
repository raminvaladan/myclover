import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — the fee console's data layer. SERVER-ONLY (service-role).
 *
 * ── One console, two homes, and that is on purpose (marketplace F1) ──────────────────────────────
 * Every split the platform takes is EDITED here, but it is not all STORED here:
 *
 *   `platform_settings.fee_settings` — lottery, product lottery, auction. New in F1.
 *   `platform_settings.games_settings` — the match rake and the tournament rake/creator fee.
 *      These stay exactly where they are. `TournamentSettings.From()` already reads them with its
 *      own bounds and fail-closed fallbacks, and moving them would mean two places to look for one
 *      number — which is how they end up disagreeing.
 *
 * So this module reads both and presents one shape. The console is the single place an operator
 * *changes* a fee; it is not a second place the platform *keeps* one.
 *
 * 🎯 Everything here is read at ENTITY CREATION and snapshotted onto the row. Nothing in this file
 * is consulted at settlement — `DrawService` reads the lottery's own columns. That is what makes
 * these knobs safe: a change cannot reach anything already sold.
 */

export interface LotteryFees {
  platformPercent: number
  creatorPercent: number
  winnersPercent: number
  referralBoostPercent: number
}
export interface ProductLotteryFees {
  platformPercent: number
  creatorPercent: number
}
export interface AuctionFees {
  commissionPercent: number
}
export interface GamesFees {
  /** Match rake, basis points. `games_settings.default_rake_bps`. */
  matchRakeBps: number
  /** Tournament rake, basis points. `games_settings.tournaments.rake_bps`. */
  tournamentRakeBps: number
  /** The host's fixed share of a tournament. `games_settings.tournaments.creator_fee_bps`. */
  tournamentCreatorFeeBps: number
  /** The ceiling the above is read THROUGH — see the warning in `FeeSettings`. */
  tournamentMaxCreatorFeeBps: number
}

export interface FeeSettings {
  lottery: LotteryFees
  productLottery: ProductLotteryFees
  auction: AuctionFees
  games: GamesFees
  updatedAt: string | null
  gamesUpdatedAt: string | null
}

/** Defaults mirror the migration's seed; used only when a key is missing or malformed. */
export const FEE_DEFAULTS: Omit<FeeSettings, 'updatedAt' | 'gamesUpdatedAt'> = {
  lottery: { platformPercent: 10, creatorPercent: 10, winnersPercent: 80, referralBoostPercent: 10 },
  productLottery: { platformPercent: 10, creatorPercent: 90 },
  auction: { commissionPercent: 10 },
  games: { matchRakeBps: 1000, tournamentRakeBps: 1000, tournamentCreatorFeeBps: 1000, tournamentMaxCreatorFeeBps: 1000 },
}

/** bps outside 0..2000 is a typo, not an instruction — the same bound `TournamentSettings` applies. */
export const MAX_BPS = 2000

const numOr = (v: unknown, fallback: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

/** Narrow an unknown jsonb value to a readable object. Anything else (null, array, scalar) reads as
 *  empty, so a malformed settings row degrades to the defaults instead of throwing. */
type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : {})

export async function getFeeSettings(): Promise<FeeSettings> {
  const db = createAdminClient()
  const { data } = await db
    .from('platform_settings')
    .select('key, value, updated_at')
    .in('key', ['fee_settings', 'games_settings'])

  const rows = (data || []) as { key: string; value: unknown; updated_at: string | null }[]
  const fee = rows.find((r) => r.key === 'fee_settings')
  const games = rows.find((r) => r.key === 'games_settings')

  const f = obj(fee?.value)
  const g = obj(games?.value)
  const lot = obj(f.lottery)
  const prod = obj(f.product_lottery)
  const auc = obj(f.auction)
  const t = obj(g.tournaments)
  const d = FEE_DEFAULTS

  return {
    lottery: {
      platformPercent: numOr(lot.platform_percent, d.lottery.platformPercent),
      creatorPercent: numOr(lot.creator_percent, d.lottery.creatorPercent),
      winnersPercent: numOr(lot.winners_percent, d.lottery.winnersPercent),
      referralBoostPercent: numOr(lot.referral_boost_percent, d.lottery.referralBoostPercent),
    },
    productLottery: {
      platformPercent: numOr(prod.platform_percent, d.productLottery.platformPercent),
      creatorPercent: numOr(prod.creator_percent, d.productLottery.creatorPercent),
    },
    auction: {
      commissionPercent: numOr(auc.commission_percent, d.auction.commissionPercent),
    },
    games: {
      matchRakeBps: numOr(g.default_rake_bps, d.games.matchRakeBps),
      tournamentRakeBps: numOr(t.rake_bps, d.games.tournamentRakeBps),
      tournamentCreatorFeeBps: numOr(t.creator_fee_bps, d.games.tournamentCreatorFeeBps),
      tournamentMaxCreatorFeeBps: numOr(t.max_creator_fee_bps, d.games.tournamentMaxCreatorFeeBps),
    },
    updatedAt: fee?.updated_at ?? null,
    gamesUpdatedAt: games?.updated_at ?? null,
  }
}

/**
 * How many entities currently carry each split — the console shows this so an operator can see, in
 * the same glance, that changing a number does NOT reach them. A fee knob with no visible blast
 * radius invites the assumption that it has one.
 */
export async function getFeeExposure(): Promise<{ lotteriesAtCurrentSplit: number; lotteriesTotal: number }> {
  const db = createAdminClient()
  const s = await getFeeSettings()
  const [{ count: total }, { count: atCurrent }] = await Promise.all([
    db.from('lotteries').select('id', { count: 'exact', head: true }),
    db.from('lotteries').select('id', { count: 'exact', head: true })
      .eq('platform_fee_percent', s.lottery.platformPercent)
      .eq('creator_fee_percent', s.lottery.creatorPercent)
      .eq('winners_percent', s.lottery.winnersPercent),
  ])
  return { lotteriesAtCurrentSplit: atCurrent || 0, lotteriesTotal: total || 0 }
}
