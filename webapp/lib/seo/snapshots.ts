import 'server-only'
import { cache } from 'react'
import { createClient } from '@supabase/supabase-js'
import { nativeSymbolForNetwork } from '@/lib/chains'
import { PRODUCT_PRIZE_EMBED, type ProductPrizeRow, type SellerReputation } from '@/lib/marketplace/public'
import { getSellerReputation } from '@/lib/marketplace/public-read'

/**
 * Server-only public snapshots for the SEO/SSR page wrappers (Phase 2).
 *
 * These feed `generateMetadata` + the server-rendered above-the-fold blocks on
 * /lottery/[id], /u/[username] and /verify/[id]. They read Supabase DIRECTLY with the
 * service-role key (same pattern as app/sitemap.ts) rather than hop through the .NET API,
 * so the RLS rule stays explicit here and there is no internal HTTP round-trip.
 *
 * ⚠️ SERVER-ONLY. `import 'server-only'` makes a client bundle that pulls this in fail to
 * build; the service-role key (a non-NEXT_PUBLIC_ env var) is also `undefined` in the browser.
 *
 * Every reader is wrapped in React `cache()` so `generateMetadata` and the page body — two
 * calls in the same request — hit the DB once, not twice.
 */
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

// The draw's secret half — MUST mirror app/api/lottery-detail/route.ts. SealAsync writes these a
// full countdown before the reveal, and the beacon block is public ~60s in, so exposing them before
// `completed` lets anyone recompute the winners early. Public BY DESIGN only after completion (that
// is what /verify recomputes from). Any future secret column on `lotteries` must be added here too.
const DRAW_SECRETS = ['server_seed', 'master_seed'] as const

/**
 * Native settlement symbol for a lottery's `network` (e.g. 'tron_mainnet' → 'TRX').
 *
 * Re-exported, not defined here: it moved to `lib/chains.ts` for marketplace P2, because
 * `lib/seo/jsonld.ts` needs it and that module must stay importable from a client bundle — a value
 * import from THIS file would have pulled `import 'server-only'` and the service-role key's client in
 * with it. The re-export keeps `SsrLotteryCard`'s existing import path working.
 */
export { nativeSymbolForNetwork }

export interface LotterySnapshot {
  id: string
  title: string
  description: string | null
  status: string
  type: string
  cover_image: string | null
  network: string | null
  winner_count: number
  total_collected: number | null
  target_amount: number | null
  hidden: boolean | null
  drawn_at: string | null
  creator: { username: string; display_name: string | null; avatar_url: string | null } | null
  /** Marketplace P1: the physical prize. Set exactly when this is a product lottery. */
  product_id: string | null
  /** Marketplace P2: that product, embedded. An OBJECT or null — `product_id` is a to-one FK. */
  product: ProductPrizeRow | null
  /** Marketplace P2: `seller_fulfilment_stats()` for the product's seller. null when not a product. */
  seller_reputation: SellerReputation | null
  // The full lotteries row + joins flow through to the client as `initial`; keep it open.
  [key: string]: unknown
}

/**
 * The public snapshot for /lottery/[id]. Returns null (→ 404) when the id is unknown, malformed
 * (a non-uuid like `/lottery/garbage` makes Postgres error → treated as absent), or a `draft`.
 *
 * The draft rule is exactly the anon half of RLS `lotteries_select`:
 *   (creator_id = auth.uid()) OR (status <> 'draft')
 * An SSR request is anonymous, so a draft is not anon-visible → 404. The create flow never links a
 * draft to this public URL (it lands on /dashboard?tab=manage), so this is not a regression.
 */
export const getLotterySnapshot = cache(async (id: string): Promise<LotterySnapshot | null> => {
  const { data, error } = await supabase
    .from('lotteries')
    .select(`
      *,
      creator:users!creator_id(username, display_name, avatar_url),
      category:lottery_categories(name, icon),
      ${PRODUCT_PRIZE_EMBED}
    `)
    .eq('id', id)
    .maybeSingle()

  if (error || !data) return null
  if (data.status === 'draft') return null

  // Withhold the seeds until the draw is public — identical rule to the API route.
  if (data.status !== 'completed') for (const k of DRAW_SECRETS) (data as Record<string, unknown>)[k] = null

  let winners: unknown[] = []
  if (data.status === 'completed' || data.status === 'drawing') {
    const { data: w } = await supabase
      .from('lottery_winners')
      .select('place, prize_amount, prize_percent, tx_hash, draw_pool, draw_seed, ticket:lottery_tickets!ticket_id(ticket_number, ticket_code), user:users!user_id(username, display_name, avatar_url)')
      .eq('lottery_id', id)
      .order('place')
    winners = w ?? []
  }

  // Marketplace P2 — the seller's fulfilment record, so the SSR hero and the JSON-LD can state it.
  // Only for a product lottery, and never fatal (getSellerReputation answers null on any failure).
  // The PRODUCT's seller_id, not the lottery's creator_id: the two are held equal by the .NET write
  // path, and a read that leans on somebody else's invariant breaks quietly when it changes.
  const sellerId = (data as { product?: { seller_id?: string } | null }).product?.seller_id
  const seller_reputation = sellerId ? await getSellerReputation(sellerId) : null

  return { ...(data as LotterySnapshot), winners, seller_reputation }
})

/** Human-readable pieces derived once, shared by generateMetadata and the SSR hero. */
export function lotteryMeta(snap: LotterySnapshot) {
  const pool = (Number(snap.total_collected) || 0) / 1_000_000
  const sym = nativeSymbolForNetwork(snap.network)
  const wc = Number(snap.winner_count) || 1
  const winnersLabel = `${wc} ${wc === 1 ? 'winner' : 'winners'}`
  const title = `${snap.title} — ${winnersLabel}${pool > 0 ? ` · ${pool.toFixed(2)} ${sym} pool` : ''}`
  return { pool, sym, wc, winnersLabel, title }
}

export interface ProfileSnapshotLottery {
  id: string
  title: string
  status: string
  cover_image: string | null
}
export interface ProfileSnapshot {
  id: string
  username: string
  display_name: string | null
  avatar_url: string | null
  bio: string | null
  role: string
  created_at: string
  hosted_lotteries: ProfileSnapshotLottery[]
}

/** The public snapshot for /u/[username]. Returns null (→ 404) for an unknown username. */
export const getProfileSnapshot = cache(async (username: string): Promise<ProfileSnapshot | null> => {
  const { data: user, error } = await supabase
    .from('users')
    .select('id, username, display_name, avatar_url, bio, role, created_at')
    .eq('username', username)
    .maybeSingle()

  if (error || !user) return null

  // Publicly-visible hosted lotteries (same rule as the sitemap: not a draft, not admin-hidden).
  const { data: lots } = await supabase
    .from('lotteries')
    .select('id, title, status, cover_image')
    .eq('creator_id', user.id)
    .neq('status', 'draft')
    .eq('hidden', false)
    .order('created_at', { ascending: false })
    .limit(50)

  return { ...(user as Omit<ProfileSnapshot, 'hosted_lotteries'>), hosted_lotteries: (lots ?? []) as ProfileSnapshotLottery[] }
})

export interface VerifySnapshot {
  id: string
  title: string
  status: string
  cover_image: string | null
  drawn_at: string | null
  /** true once the draw is public (completed) — i.e. the checker can actually run. */
  verifiable: boolean
}

/** The public snapshot for /verify/[id]. Null (→ 404) for an unknown id or a draft. */
export const getVerifySnapshot = cache(async (id: string): Promise<VerifySnapshot | null> => {
  const { data, error } = await supabase
    .from('lotteries')
    .select('id, title, status, cover_image, drawn_at')
    .eq('id', id)
    .maybeSingle()

  if (error || !data) return null
  if (data.status === 'draft') return null

  return { ...(data as Omit<VerifySnapshot, 'verifiable'>), verifiable: data.status === 'completed' }
})
