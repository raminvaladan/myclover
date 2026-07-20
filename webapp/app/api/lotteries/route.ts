import { NextResponse } from 'next/server'
import { getPublicLotteries } from '@/lib/seo/public-lotteries'

// The public grid = every lottery that isn't a private draft. The query + its 20s shared cache
// now live in lib/seo/public-lotteries.ts so this route and the server-rendered /browse page
// (SEO Phase 3) read the SAME data through the SAME cache — no duplicated query, no divergence.
// Only safe, public fields are selected/returned (no emails, no referral_code).
export async function GET() {
  try {
    const lotteries = await getPublicLotteries()
    return NextResponse.json(
      { lotteries },
      { headers: { 'Cache-Control': 'public, s-maxage=20, stale-while-revalidate=60' } }
    )
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
