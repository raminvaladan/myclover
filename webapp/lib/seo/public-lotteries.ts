import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'

/**
 * The public lottery grid — the single source of truth shared by `GET /api/lotteries`
 * (the client dashboard grid) and the server-rendered `/browse` page (SEO Phase 3).
 *
 * Reading it here, server-side with the service-role key, rather than having /browse
 * HTTP-hop through the API route, keeps the RLS rule explicit and avoids an internal
 * round-trip. Both callers share ONE `createTtlCache(20s, 'lotteries')` instance, so
 * the L2 Redis entry (`cache:lotteries:public-grid`) is warmed once across the web forks
 * and /browse + the client grid never double-query the DB.
 *
 * ⚠️ SERVER-ONLY. `import 'server-only'` makes any client bundle that pulls this in fail
 * to build; the service-role key (a non-NEXT_PUBLIC_ env var) is `undefined` in the browser.
 */
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

export interface PublicLottery {
  id: string
  title: string
  description: string | null
  status: string
  type: string
  ticket_price: number
  tickets_sold: number
  ends_at: string
  winner_count: number
  total_collected: number
  target_amount: number | null
  creator_id: string
  cover_image: string | null
  share_code: string | null
  pinned: boolean
  network: string | null
  token: string | null
  max_tickets: number | null
  creator_username: string | null
  /** Marketplace M1 — drives `/browse/[category]`. Null until a creator picks one (every lottery
   *  that existed before M1 has none, which is why the category pages must read as empty rather
   *  than broken when a category has no lotteries yet). */
  category_id: string | null
}

// Cached (P3/P4 + scale-topology P4): the public grid is identical for every visitor, so serve
// it from memory for 20s instead of querying the DB on every load. Single-flight collapses a burst
// of concurrent visitors into one query; the 'lotteries' namespace makes it SHARED via Redis L2
// across the clustered web instances when REDIS_URL is set. 20s keeps a freshly published/sold
// lottery visible quickly.
const cache = createTtlCache<PublicLottery[]>(20_000, 'lotteries')

/**
 * Every lottery that isn't a private draft, newest first (pinned on top).
 *
 * State the RULE (`status <> 'draft'`), never an allow-list of statuses: an enumerated list
 * silently goes stale the moment a status is added — exactly how `sealed`/`refunding` once fell
 * off this grid (same class of bug as the RLS `lotteries_select` enum-list rot). `hidden=false`
 * still hides admin-hidden lotteries. This is the anon-visible half of RLS `lotteries_select`.
 */
export async function getPublicLotteries(): Promise<PublicLottery[]> {
  return cache.get('public-grid', async () => {
    const { data, error } = await supabaseAdmin
      .from('lotteries')
      .select('id,title,description,status,type,ticket_price,tickets_sold,ends_at,winner_count,total_collected,target_amount,creator_id,cover_image,share_code,pinned,network,token,max_tickets,category_id,creator:users!creator_id(username)')
      .neq('status', 'draft')                                // everything except private drafts (sealed/refunding/drawing included)
      .eq('hidden', false)                                   // admin-hidden lotteries never show publicly
      .order('pinned', { ascending: false })                // pinned lotteries first
      .order('pinned_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(60)
    if (error) throw new Error(error.message)
    return (data ?? []).map((l: Record<string, unknown>) => {
      const c = l.creator as { username?: string } | { username?: string }[] | null
      const creator = Array.isArray(c) ? c[0] : c
      const rest = { ...l }
      delete rest.creator
      return { ...rest, creator_username: creator?.username ?? null } as PublicLottery
    })
  })
}
