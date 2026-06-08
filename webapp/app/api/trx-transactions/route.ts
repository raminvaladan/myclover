import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createTtlCache } from '@/lib/ttl-cache'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

type TrxResp = { data: unknown[] }

// TRX activity changes less often than balance; cache per-address and let the dashboard
// pass ?refresh=1 when a new tx is detected so the list updates live without hammering
// the wallet service on every render/poll.
const cache = createTtlCache<TrxResp>(12_000)

async function fetchTrx(address: string): Promise<TrxResp> {
  try {
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/trx-transactions`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': 'system' }, signal: AbortSignal.timeout(8000) }
    )
    if (!res.ok) return { data: [] }
    const data = await res.json()
    return { data: Array.isArray(data?.data) ? data.data : [] }
  } catch {
    return { data: [] }
  }
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })

  const fresh = req.nextUrl.searchParams.get('refresh') === '1'
  const data = await cache.get(address, () => fetchTrx(address), fresh)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
}
