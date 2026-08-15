import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'
import { getActiveNetwork } from '@/lib/admin/network'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import type { NetworkConfig } from '@/lib/network'
import { walletInternalKey, tronGridKey } from '@/lib/internal-key'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/* eslint-disable @typescript-eslint/no-explicit-any */

// This endpoint is heavy (Go balance + a native-tx pull + username/platform DB enrichment) and is polled
// by every viewer of a lottery page. Since the wallet address is identical for all of them, one
// short-lived cache entry + single-flight collapses that whole crowd into ~one upstream pass per TTL
// window. There is deliberately no ?refresh=1 bypass — see GET.
//
// Finding #24: this cache is keyed by a string a STRANGER supplies, on a route with no login. It used
// to grow forever (fixed in lib/ttl-cache.ts) and, worse, every distinct key bought the caller ~2
// upstream calls onto the key-holding signer. Bounding the cache alone would have left that
// amplification intact, so the key space is narrowed too — see assertLotteryWallet below.
const cache = createTtlCache<any>(15_000)

/** The address is not one this endpoint serves. Distinct from "we could not check". */
class UnknownWallet extends Error {}
/** We could not establish whether it is a lottery wallet — so we do not act as if it were. */
class WalletCheckFailed extends Error {}

/**
 * The gate for #24: an address only reaches the signer if it really is some lottery's wallet.
 *
 * Deliberately inside the cache loader, which is what makes it cheap AND makes it stick:
 *   * a hit (the real, polled lottery address) costs nothing — it was validated when it was stored;
 *   * a junk key throws, so NOTHING is cached for it — junk cannot occupy a slot at all, let alone
 *     evict the entries real viewers depend on;
 *   * a junk key costs one indexed lookup and no upstream call, which is the whole point.
 *
 * `limit(1)` + an array check rather than .maybeSingle(): asking "does at least one exist?" cannot be
 * upset by a duplicate the way a single-row expectation can. The error is returned, never swallowed —
 * a failed check is not "not a wallet", and it is certainly not "go ahead".
 */
async function assertLotteryWallet(address: string): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from('lotteries').select('id').eq('lottery_wallet_address', address).limit(1)
  if (error) throw new WalletCheckFailed(error.message)
  if (!data || data.length === 0) throw new UnknownWallet()
  // Returned, not discarded: the gift lookup below scopes itself by lottery, and this call has already
  // paid for the row that names it.
  return String(data[0].id)
}

async function buildLotteryWallet(address: string, net: NetworkConfig, lotteryId: string) {
  // ── 1) Native balance + symbol from the Go wallet service (best-effort). Under native-coin-only the
  //    lottery pool IS the chain's native coin; the Go /balance response carries it in native_balance
  //    (and the back-compat usdt_balance key — both native now, see TronAdapter.Balance).
  let native_balance: number | null = null
  let native_symbol = ''
  try {
    const balRes = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': 'system' }, signal: AbortSignal.timeout(5000) }
    )
    if (balRes.ok) {
      const b = await balRes.json()
      const bal = b?.native_balance ?? b?.trx_balance ?? b?.usdt_balance
      if (typeof bal === 'number') native_balance = bal
      if (typeof b?.native_symbol === 'string' && b.native_symbol) native_symbol = b.native_symbol
    }
  } catch { /* wallet service down/unreachable — fall back to TronGrid below */ }

  // ── 2) Native (TRX) transactions from the Go service, which parses on-chain TransferContract txs and
  //    converts the hex addresses to base58. Under native-coin-only, deposits/prizes are NATIVE transfers
  //    (not TRC-20), so we no longer read the trc20 endpoint. Independent of the balance read above: a
  //    failure here just yields an empty list, so the page still renders the pool figure.
  let rawTxs: any[] = []
  try {
    const txRes = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/trx-transactions`,
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': 'system' }, signal: AbortSignal.timeout(8000) }
    )
    if (txRes.ok) rawTxs = (await txRes.json())?.data ?? []
  } catch { /* wallet service hiccup — return whatever else we have */ }

  // ── 3) Balance fallback: if the wallet service gave us nothing, read the native balance straight from
  //    TronGrid (the account's top-level `balance`, in sun) so the pool still shows.
  if (native_balance == null) {
    try {
      // TronGrid serves anonymous traffic at a lower quota, so a missing key costs rate limit, not the
      // feature — send the header only when there is a key rather than an empty one it would reject.
      const tgKey = tronGridKey()
      const accRes = await fetch(`${net.rpcUrl}/v1/accounts/${address}`,
        { headers: tgKey ? { 'TRON-PRO-API-KEY': tgKey } : {}, signal: AbortSignal.timeout(6000) })
      if (accRes.ok) {
        const acc = await accRes.json()
        const sun = acc?.data?.[0]?.balance
        if (typeof sun === 'number') native_balance = sun / 1_000_000
      }
    } catch { /* leave as null → 0 below */ }
  }
  if (native_balance == null) native_balance = 0
  if (!native_symbol) native_symbol = PLATFORM_NATIVE_SYMBOL

  // No transactions → return early with whatever balance we resolved.
  if (rawTxs.length === 0) {
    return { address, native_balance, native_symbol, unique_participants: 0, transactions: [], network: net.code }
  }

  // ── username lookup for every from/to address ──
  const allAddresses = [...new Set([
    ...rawTxs.map((tx: any) => tx.from as string),
    ...rawTxs.map((tx: any) => tx.to as string),
  ])].filter(Boolean)

  type CpUser = { username: string; display_name: string | null; avatar_url: string | null }
  let addressToUser: Record<string, CpUser> = {}
  try {
    const { data: wallets } = await supabaseAdmin
      .from('wallets')
      .select('deposit_address, users!inner(username, display_name, avatar_url)')
      .in('deposit_address', allAddresses)
    if (wallets) {
      const map: Record<string, CpUser> = {}
      for (const w of wallets) {
        const u = w.users as any
        if (u?.username) map[w.deposit_address] = { username: u.username, display_name: u.display_name ?? null, avatar_url: u.avatar_url ?? null }
      }
      addressToUser = map
    }
  } catch { /* username enrichment is optional */ }

  // ── which of these transfers bought a ticket FOR SOMEBODY ELSE ──
  //
  // On the chain a gift and an ordinary purchase are the identical transfer: coin leaves the payer's
  // wallet and arrives at the lottery's. So this card, built from the chain, cannot tell them apart —
  // and left alone it says "@payer bought a ticket", which for a gift is actively WRONG: it implies the
  // payer is a participant when they cannot win. Naming both parties does not weaken the transparency
  // claim this card exists to make; it is what makes the card true.
  //
  // Three narrow reads rather than one nested embed: PostgREST filtering across an embedded resource is
  // easy to get subtly wrong, and each of these is an indexed lookup on a key we already hold.
  //
  // Scoped by LOTTERY, not by a list of hashes. Filtering on `in(tx_hash, […])` would put one 64-char
  // hash per on-chain transfer into the request URI — a busy lottery's ledger runs to hundreds, which is
  // a multi-kilobyte query string and eventually a request nginx refuses. The lottery id is one value,
  // this endpoint already paid for it while validating the address, and it selects exactly the same rows.
  type Cp = { username: string; display_name: string | null; avatar_url: string | null }
  const hashToGiftRecipient: Record<string, Cp> = {}
  try {
    {
      const { data: txRows } = await supabaseAdmin
        .from('transactions').select('id, tx_hash')
        .eq('lottery_id', lotteryId)
        .eq('type', 'ticket_purchase')
        .not('tx_hash', 'is', null)
      if (txRows?.length) {
        const hashById: Record<string, string> = {}
        for (const r of txRows as any[]) hashById[r.id] = r.tx_hash
        // `purchased_by not null` IS the definition of a gift — one predicate, and it cannot drift.
        const { data: gifted } = await supabaseAdmin
          .from('lottery_tickets').select('transaction_id, user_id')
          .in('transaction_id', Object.keys(hashById))
          .not('purchased_by', 'is', null)
        if (gifted?.length) {
          const ownerIds = [...new Set((gifted as any[]).map((g) => g.user_id))]
          const { data: owners } = await supabaseAdmin
            .from('users').select('id, username, display_name, avatar_url').in('id', ownerIds)
          const ownerById: Record<string, Cp> = {}
          for (const u of (owners ?? []) as any[]) {
            if (u?.username) ownerById[u.id] = { username: u.username, display_name: u.display_name ?? null, avatar_url: u.avatar_url ?? null }
          }
          // A batch is one payment for one recipient, so the last write per hash is also the only one.
          for (const g of gifted as any[]) {
            const hash = hashById[g.transaction_id]
            const owner = ownerById[g.user_id]
            if (hash && owner) hashToGiftRecipient[hash] = owner
          }
        }
      }
    }
  } catch { /* gift enrichment is optional — the ledger still renders without it */ }

  // ── platform/system wallets (NULL user_id → never in the users join) ──
  const ROLE_LABEL: Record<string, string> = {
    platform_fee: 'Platform',
    gas: 'Platform Gas',
    cold_external: 'Treasury',
  }
  let addressToPlatform: Record<string, string> = {}
  try {
    const { data: pwallets } = await supabaseAdmin
      .from('platform_wallets')
      .select('address, role, label')
      .in('address', allAddresses)
    if (pwallets) {
      const map: Record<string, string> = {}
      for (const w of pwallets as any[]) {
        if (w.address) map[w.address] = w.label || ROLE_LABEL[w.role] || 'Platform'
      }
      addressToPlatform = map
    }
  } catch { /* platform label enrichment is optional */ }

  // format transactions — both incoming and outgoing. Amounts are the chain's native coin (from the Go
  // service: amount_trx human units, amount_sun smallest units).
  const transactions = rawTxs.map((tx: any) => {
    const isIncoming = tx.type === 'in'
    const counterpartyAddr = isIncoming ? tx.from : tx.to
    const cp = addressToUser[counterpartyAddr] ?? null
    // Only an INCOMING transfer can be a ticket purchase; a payout leaving the wallet never is. The
    // hash map could not match one anyway, but saying so here keeps the rule where it is read.
    const gift = isIncoming ? (hashToGiftRecipient[tx.tx_hash] ?? null) : null

    return {
      tx_hash: tx.tx_hash,
      from: tx.from,
      to: tx.to,
      amount_native: typeof tx.amount_trx === 'number' ? tx.amount_trx : Number(tx.amount_sun ?? 0) / 1_000_000,
      timestamp: tx.timestamp,
      direction: isIncoming ? 'in' : 'out',
      counterparty_address: counterpartyAddr,
      counterparty_username: cp?.username ?? null,
      counterparty_display_name: cp?.display_name ?? null,
      counterparty_avatar_url: cp?.avatar_url ?? null,
      is_platform_user: !!cp,
      counterparty_label: cp ? null : (addressToPlatform[counterpartyAddr] ?? null),
      sender_username: addressToUser[tx.from]?.username ?? null,
      // The person the ticket actually belongs to — the only one of the two who can win it.
      is_gift: !!gift,
      recipient_username: gift?.username ?? null,
      recipient_display_name: gift?.display_name ?? null,
      recipient_avatar_url: gift?.avatar_url ?? null,
    }
  })

  // unique incoming senders → participants
  const uniqueParticipants = new Set(
    rawTxs.filter((tx: any) => tx.type === 'in').map((tx: any) => tx.from)
  ).size

  return { address, native_balance, native_symbol, unique_participants: uniqueParticipants, transactions, network: net.code }
}

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })
  // Free, before anything can cost us: no chain this platform supports has an address longer than 44
  // characters, so this is a pure-CPU reject of the laziest floods — no database, no cache, no signer.
  if (address.length > 64) return NextResponse.json({ error: 'invalid address' }, { status: 400 })

  const net = await getActiveNetwork()
  // NO ?refresh=1 here, deliberately — it used to be honoured and nothing has ever passed it.
  //
  // It was the hole left over once the address is validated: `fresh` skips the cache, so a caller who
  // supplies a REAL lottery address — every one of which is published on the lottery page — gets a
  // guaranteed ~2 upstream calls onto the key-holding signer per request. Narrowing the key space does
  // nothing about that, because the key is legitimate; the bypass is the problem. Without it, this
  // endpoint costs at most one upstream pass per lottery per TTL window no matter how it is hammered,
  // which is the property #24 actually wants.
  //
  // If a live refresh is ever needed here, it needs a login and its own budget, not a query string
  // anyone can type.
  try {
    const data = await cache.get(`${net.code}:${address}`, async () => {
      const lotteryId = await assertLotteryWallet(address)
      return buildLotteryWallet(address, net, lotteryId)
    })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    if (e instanceof UnknownWallet)
      return NextResponse.json({ error: 'Not a lottery wallet' }, { status: 404 })
    // Fail closed. We could not verify the address, so we do not spend the signer on it — a 503 says
    // "ask again", which is true, rather than 404's "this will never work", which we do not know.
    console.error('lottery-wallet: could not verify address', e)
    return NextResponse.json({ error: 'Temporarily unavailable' }, { status: 503 })
  }
}
