import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { walletInternalKey } from '@/lib/internal-key'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

// Generalized multi-chain balance: the settlement token + native gas coin, PLUS the legacy TRON
// keys (usdt_balance/trx_balance) so older callers keep working. The Go endpoint routes by the
// optional network+token query (registry adapter); omitted => the bound TRON network + USDT.
type Balance = {
  usdt_balance: number; trx_balance: number
  token_balance: number; token_symbol: string
  native_balance: number; native_symbol: string
}

// Marketplace M0. The chain's number is a CEILING, not the answer: this platform has no internal
// balance, so coin promised to a live match, frozen by an admin, or already on its way out in a
// signed withdrawal is still sitting in the wallet where the chain can see it. Every spend path
// subtracts that list (SQL `spendable_balance_parts`), so the dashboard has to as well — otherwise
// a user reads 100 TRX, is refused a 60 TRX ticket, and has no way to find out why.
//
// `null` means "we could not determine it" (no network given, not this user's wallet, or the chain
// read itself failed) and is NOT the same as zero — callers fall back to showing the plain balance.
type Spendable = {
  available: number | null
  held: number | null
  held_game: number | null
  held_withdrawal: number | null
  held_frozen: number | null
  /** Marketplace A1: reserved against a live auction bid. */
  held_auction: number | null
}
const UNKNOWN_SPENDABLE: Spendable = {
  available: null, held: null, held_game: null, held_withdrawal: null, held_frozen: null,
  held_auction: null,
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
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': 'system' }, signal: AbortSignal.timeout(6000) }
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

// `chains.native_decimals` for a chain code — needed to turn the human balance back into the sun the
// SQL function speaks. The registry changes about once per chain activation, so cache it for a while.
const decimalsCache = createTtlCache<number>(5 * 60_000)

/**
 * What of this balance is actually spendable, for the SESSION user.
 *
 * Two rules make this safe. The holds are looked up by `userId` from the session — NEVER by the
 * `?address=` parameter, which any caller can set to anyone's address. And the address must be
 * proven to be one of that user's own active wallets on this network, because "someone else's chain
 * balance minus MY holds" is not a meaningful number even though it leaks nothing. Fail either test
 * and the answer is `null`, not a guess.
 */
async function fetchSpendable(userId: string, address: string, network: string, nativeBalance: number): Promise<Spendable> {
  try {
    const db = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    )

    const { data: owned } = await db
      .from('wallets').select('id')
      .eq('user_id', userId).eq('network', network).eq('deposit_address', address)
      .eq('is_active', true).maybeSingle()
    if (!owned) return UNKNOWN_SPENDABLE

    const decimals = await decimalsCache.get(network, async () => {
      const { data } = await db.from('chains').select('native_decimals').eq('code', network).maybeSingle()
      return Number(data?.native_decimals ?? 6)
    })
    const scale = Math.pow(10, decimals)

    // The ONE subtraction list — the same function claim_withdrawal and every C# pre-check ask.
    // Adding a copy of the formula here is precisely what M0 exists to prevent.
    const { data: rows, error } = await db.rpc('spendable_balance_parts', {
      p_user_id: userId,
      p_network: network,
      p_chain_balance: Math.round(nativeBalance * scale),
    })
    if (error) return UNKNOWN_SPENDABLE
    const p = (rows as { available: number; in_flight: number; frozen: number; game_hold: number; auction_hold: number }[] | null)?.[0]
    if (!p) return UNKNOWN_SPENDABLE

    const game = Number(p.game_hold) / scale
    const inflight = Number(p.in_flight) / scale
    const frozen = Number(p.frozen) / scale
    // Marketplace A1. `available` above already has this subtracted — SQL does the arithmetic — but
    // `held` is the number that EXPLAINS the gap, and a breakdown that omits a hold leaves a member
    // looking at coin they cannot spend with nothing on screen accounting for it.
    const auction = Number(p.auction_hold ?? 0) / scale
    return {
      // Clamped for DISPLAY only. The arithmetic keeps the signed figure (a frozen account with a
      // live hold is genuinely underwater); a balance card is not the place to render that.
      available: Math.max(Number(p.available) / scale, 0),
      held: game + inflight + frozen + auction,
      held_game: game,
      held_auction: auction,
      held_withdrawal: inflight,
      held_frozen: frozen,
    }
  } catch {
    return UNKNOWN_SPENDABLE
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

  // Holds are deliberately NOT in that cache: it is keyed by address, and these figures belong to a
  // user. They are also the fast-moving half — a match starting must dim the spendable number now,
  // not in ten seconds — and the query behind them is a pair of indexed lookups.
  //
  // A blank native_symbol is fetchBalance's "the read failed" signal (see EMPTY). Subtracting real
  // holds from a placeholder zero would invent a scary, wrong number, so that case stays unknown.
  const spendable = network && data.native_symbol
    ? await fetchSpendable(user.id, address, network, data.native_balance)
    : UNKNOWN_SPENDABLE

  // no-store: the browser always asks us, and the server-side cache above does the
  // real work — so ?refresh=1 is honoured immediately and never served a stale CDN copy.
  return NextResponse.json({ ...data, ...spendable }, { headers: { 'Cache-Control': 'no-store' } })
}
