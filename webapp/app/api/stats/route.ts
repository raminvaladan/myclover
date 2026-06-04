import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// service role — landing stats aggregate across ALL rows (bypasses per-row RLS).
// Only non-sensitive, aggregate counts/sums are computed and returned — never any
// row-level user data. Cached for 5 minutes so the public landing never hammers the DB.
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const SUN = 1_000_000
const toUsdt = (sun: number) => Math.round(sun / SUN)

export async function GET() {
  try {
    const [creators, lotteries, tickets, winnersRes, poolsRes] = await Promise.all([
      // every member is a creator on MY CLOVER
      supabaseAdmin.from('users').select('*', { count: 'exact', head: true }),
      // "launched" = everything that left draft (active / completed / refunded / …)
      supabaseAdmin.from('lotteries').select('*', { count: 'exact', head: true }).neq('status', 'draft'),
      supabaseAdmin.from('lottery_tickets').select('*', { count: 'exact', head: true }),
      // prizes actually settled to winners (paid on-chain)
      supabaseAdmin.from('lottery_winners').select('prize_amount, paid_at, tx_hash'),
      // total USDT that has flowed through every prize pool
      supabaseAdmin.from('lotteries').select('total_collected'),
    ])

    const winners = winnersRes.data ?? []
    const prizesPaidSun = winners.reduce(
      (sum, w) => sum + (w.paid_at || w.tx_hash ? Number(w.prize_amount || 0) : 0),
      0
    )
    const volumeSun = (poolsRes.data ?? []).reduce(
      (sum, l) => sum + Number(l.total_collected || 0),
      0
    )

    return NextResponse.json(
      {
        creators: creators.count ?? 0,
        lotteries: lotteries.count ?? 0,
        tickets: tickets.count ?? 0,
        winners: winners.length,
        prizesPaid: toUsdt(prizesPaidSun),
        volume: toUsdt(volumeSun),
      },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' } }
    )
  } catch {
    return NextResponse.json(
      { creators: 0, lotteries: 0, tickets: 0, winners: 0, prizesPaid: 0, volume: 0 },
      { status: 200 }
    )
  }
}
