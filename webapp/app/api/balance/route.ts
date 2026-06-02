import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })

  try {
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
    )
    if (!res.ok) return NextResponse.json({ usdt_balance: 0, trx_balance: 0 })
    const data = await res.json()
    // cache 30 ثانیه — API call کمتر به blockchain
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 's-maxage=30, stale-while-revalidate=60' }
    })
  } catch {
    return NextResponse.json({ usdt_balance: 0, trx_balance: 0 })
  }
}
