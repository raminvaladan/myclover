import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'

// service role — can read creator usernames (users RLS is own-row only).
// Only safe, public fields are selected/returned (no emails, no referral_code).
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// Public grid = every lottery that isn't a private draft. State the RULE (`status <> 'draft'`), never an
// allow-list of statuses: an enumerated list silently goes stale the moment a status is added — that is
// exactly how `sealed` and `refunding` fell off this grid and vanished from browse (same class of bug as
// the RLS `lotteries_select` enum-list rot). `hidden=false` still hides admin-hidden lotteries.

// Cached (P3/P4 + scale-topology P4): the public grid is identical for every visitor, so serve
// it from memory for 20s instead of querying the DB on every page load. This is CDN-independent
// (works on a self-hosted `next start` with no edge cache), and single-flight collapses a
// burst of concurrent visitors into one query. The 'lotteries' namespace makes the cache SHARED
// via Redis L2 across the clustered web instances when REDIS_URL is set. The Cache-Control
// header still lets any CDN in front cache it too. 20s keeps a freshly published/sold lottery
// visible quickly.
type PublicLottery = Record<string, unknown> & { creator_username: string | null }
const cache = createTtlCache<PublicLottery[]>(20_000, 'lotteries')

export async function GET() {
  try {
    const lotteries = await cache.get('public-grid', async () => {
      const { data, error } = await supabaseAdmin
        .from('lotteries')
        .select('id,title,description,status,type,ticket_price,tickets_sold,ends_at,winner_count,total_collected,target_amount,creator_id,cover_image,share_code,pinned,network,token,max_tickets,creator:users!creator_id(username)')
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
        return { ...rest, creator_username: creator?.username ?? null }
      })
    })

    return NextResponse.json(
      { lotteries },
      { headers: { 'Cache-Control': 'public, s-maxage=20, stale-while-revalidate=60' } }
    )
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
