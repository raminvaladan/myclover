import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'

// service role — landing stats aggregate across ALL rows (bypasses per-row RLS).
// Only non-sensitive, aggregate counts/sums are computed and returned — never any
// row-level user data.
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const SUN = 1_000_000
const toUsdt = (sun: number) => Math.round(sun / SUN)

interface Stats {
  creators: number
  lotteries: number
  tickets: number
  winners: number
  prizesPaid: number
  volume: number
}

// Cached (P4/P5 + scale-topology P4): the landing stats run several full-table `count: 'exact'`
// scans + two table reads. Caching the computed result for 5 minutes means those scans run
// at most once per window — CDN-independent (works on a self-hosted `next start` with no edge
// cache), and single-flight dedups a burst of landing hits into one computation. The 'stats'
// namespace makes the cache SHARED via Redis L2 across the clustered web instances when
// REDIS_URL is set (one warm copy, not one per instance). The counts are kept EXACT on purpose
// (the platform's positioning is transparency — live, real stats, never estimated/fake), so we
// reduce frequency rather than accuracy.
const cache = createTtlCache<Stats>(300_000, 'stats')

export async function GET() {
  try {
    const stats = await cache.get('landing', async () => {
      const [creators, lotteries, tickets, winnersRes, poolsRes] = await Promise.all([
        // every member is a creator on MY CLOVER
        supabaseAdmin.from('users').select('*', { count: 'exact', head: true }),
        // "launched" = everything that left draft (active / completed / refunded / …)
        supabaseAdmin.from('lotteries').select('*', { count: 'exact', head: true }).neq('status', 'draft'),
        supabaseAdmin.from('lottery_tickets').select('*', { count: 'exact', head: true }),
        // prizes actually settled to winners (confirmed on-chain — see paid_at below)
        supabaseAdmin.from('lottery_winners').select('prize_amount, paid_at'),
        // total USDT that has flowed through every prize pool
        supabaseAdmin.from('lotteries').select('total_collected'),
      ])

      const winners = winnersRes.data ?? []
      // paid_at ONLY — a tx_hash is not a payment. It used to be a fair proxy (the two were written
      // together), but a payout now carries its hash from the moment it is broadcast and only gets paid_at
      // once the chain confirms it. Counting the hash would put money that has not moved — and money that
      // reverted and is about to be re-sent — into a public "prizes paid" figure.
      const prizesPaidSun = winners.reduce(
        (sum, w) => sum + (w.paid_at ? Number(w.prize_amount || 0) : 0),
        0
      )
      const volumeSun = (poolsRes.data ?? []).reduce(
        (sum, l) => sum + Number(l.total_collected || 0),
        0
      )

      return {
        creators: creators.count ?? 0,
        lotteries: lotteries.count ?? 0,
        tickets: tickets.count ?? 0,
        winners: winners.length,
        prizesPaid: toUsdt(prizesPaidSun),
        volume: toUsdt(volumeSun),
      }
    })

    return NextResponse.json(stats, {
      headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
    })
  } catch {
    return NextResponse.json(
      { creators: 0, lotteries: 0, tickets: 0, winners: 0, prizesPaid: 0, volume: 0 },
      { status: 200 }
    )
  }
}
