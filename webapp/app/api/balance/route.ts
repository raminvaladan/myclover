import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createTtlCache } from '@/lib/ttl-cache'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

type Balance = { usdt_balance: number; trx_balance: number }

// Balances are per-address, so the cache is shared across every user who looks at the
// same wallet. A short TTL keeps idle/polling reads cheap; the dashboard passes
// ?refresh=1 the instant a balance-changing tx is detected so a waiting user never sees
// a stale number (see dashboard realtime handler).
const cache = createTtlCache<Balance>(10_000)

async function fetchBalance(address: string): Promise<Balance> {
  try {
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': 'system' }, signal: AbortSignal.timeout(6000) }
    )
    if (!res.ok) return { usdt_balance: 0, trx_balance: 0 }
    const data = await res.json()
    return { usdt_balance: Number(data?.usdt_balance ?? 0), trx_balance: Number(data?.trx_balance ?? 0) }
  } catch {
    return { usdt_balance: 0, trx_balance: 0 }
  }
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })

  const fresh = req.nextUrl.searchParams.get('refresh') === '1'
  const data = await cache.get(address, () => fetchBalance(address), fresh)
  // no-store: the browser always asks us, and the server-side cache above does the
  // real work — so ?refresh=1 is honoured immediately and never served a stale CDN copy.
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
}
