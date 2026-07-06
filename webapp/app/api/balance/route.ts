import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createTtlCache } from '@/lib/ttl-cache'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

// Generalized multi-chain balance: the settlement token + native gas coin, PLUS the legacy TRON
// keys (usdt_balance/trx_balance) so older callers keep working. The Go endpoint routes by the
// optional network+token query (registry adapter); omitted => the bound TRON network + USDT.
type Balance = {
  usdt_balance: number; trx_balance: number
  token_balance: number; token_symbol: string
  native_balance: number; native_symbol: string
}

// Balances are per-(address, network, token), so the cache key includes all three. A short TTL
// keeps idle/polling reads cheap; the dashboard passes ?refresh=1 the instant a balance-changing
// tx is detected so a waiting user never sees a stale number (see dashboard realtime handler).
const cache = createTtlCache<Balance>(10_000)

// On an error/timeout we know the requested token but NOT the chain's native symbol, so leave
// native_symbol blank and let the caller fall back to its chains-registry value (never hardcode
// 'TRX', which would mislabel a Solana/BSC wallet's gas coin during a transient Go hiccup).
const EMPTY = (token = PLATFORM_NATIVE_SYMBOL): Balance => ({
  usdt_balance: 0, trx_balance: 0, token_balance: 0, token_symbol: token, native_balance: 0, native_symbol: '',
})

async function fetchBalance(address: string, network: string | null, token: string | null): Promise<Balance> {
  try {
    const qs = new URLSearchParams()
    if (network) qs.set('network', network)
    if (token) qs.set('token', token)
    const suffix = qs.toString() ? `?${qs}` : ''
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance${suffix}`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': 'system' }, signal: AbortSignal.timeout(6000) }
    )
    if (!res.ok) return EMPTY(token ?? PLATFORM_NATIVE_SYMBOL)
    const d = await res.json()
    return {
      usdt_balance: Number(d?.usdt_balance ?? 0),
      trx_balance: Number(d?.trx_balance ?? 0),
      token_balance: Number(d?.token_balance ?? d?.usdt_balance ?? 0),
      token_symbol: String(d?.token_symbol ?? token ?? PLATFORM_NATIVE_SYMBOL),
      native_balance: Number(d?.native_balance ?? d?.trx_balance ?? 0),
      // blank when Go omits it → caller resolves the gas symbol from the chains registry.
      native_symbol: String(d?.native_symbol ?? ''),
    }
  } catch {
    return EMPTY(token ?? PLATFORM_NATIVE_SYMBOL)
  }
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })
  const network = req.nextUrl.searchParams.get('network')
  const token = req.nextUrl.searchParams.get('token')

  const fresh = req.nextUrl.searchParams.get('refresh') === '1'
  const key = `${address}|${network ?? ''}|${token ?? ''}`
  const data = await cache.get(key, () => fetchBalance(address, network, token), fresh)
  // no-store: the browser always asks us, and the server-side cache above does the
  // real work — so ?refresh=1 is honoured immediately and never served a stale CDN copy.
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
}
