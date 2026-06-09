import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'
import { getActiveNetwork } from '@/lib/admin/network'
import type { NetworkConfig } from '@/lib/network'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const TRON_KEY = process.env.TRON_PRO_API_KEY || '035e88c1-ff8c-4f77-a858-2dc1382314d7'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/* eslint-disable @typescript-eslint/no-explicit-any */

// This endpoint is heavy (Go balance + a TronGrid tx pull + username/platform DB
// enrichment) and is polled by every viewer of a lottery page. Since the wallet address
// is identical for all of them, one short-lived cache entry + single-flight collapses
// that whole crowd into ~one upstream pass per TTL window. Pass ?refresh=1 to bypass.
const cache = createTtlCache<any>(15_000)

async function buildLotteryWallet(address: string, net: NetworkConfig) {
  // ── 1) Balance from the Go wallet service (best-effort).
  let usdt_balance: number | null = null
  try {
    const balRes = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': 'system' }, signal: AbortSignal.timeout(5000) }
    )
    if (balRes.ok) {
      const b = await balRes.json()
      if (typeof b?.usdt_balance === 'number') usdt_balance = b.usdt_balance
    }
  } catch { /* wallet service down/unreachable — fall back to TronGrid below */ }

  // ── 2) Transactions from TronGrid (independent of the Go service).
  let rawTxs: any[] = []
  try {
    const txRes = await fetch(
      `${net.rpcUrl}/v1/accounts/${address}/transactions/trc20?contract_address=${net.usdtContract}&limit=50&order_by=block_timestamp,desc`,
      { headers: { 'TRON-PRO-API-KEY': TRON_KEY }, signal: AbortSignal.timeout(8000) }
    )
    if (txRes.ok) rawTxs = (await txRes.json())?.data ?? []
  } catch { /* TronGrid hiccup — return whatever else we have */ }

  // ── 3) Balance fallback: if the wallet service gave us nothing, read the
  //    USDT TRC-20 balance straight from TronGrid so it still shows.
  if (usdt_balance == null) {
    try {
      const accRes = await fetch(`${net.rpcUrl}/v1/accounts/${address}`,
        { headers: { 'TRON-PRO-API-KEY': TRON_KEY }, signal: AbortSignal.timeout(6000) })
      if (accRes.ok) {
        const acc = await accRes.json()
        const trc20: any[] = acc?.data?.[0]?.trc20 ?? []
        const entry = trc20.find((m: any) => net.usdtContract in m)
        if (entry) usdt_balance = parseInt(entry[net.usdtContract] || '0') / 1_000_000
      }
    } catch { /* leave as null → 0 below */ }
  }
  if (usdt_balance == null) usdt_balance = 0

  // No transactions → return early with whatever balance we resolved.
  if (rawTxs.length === 0) {
    return { address, usdt_balance, unique_participants: 0, transactions: [], network: net.code }
  }

  // ── username lookup for every from/to address ──
  const allAddresses = [...new Set([
    ...rawTxs.map((tx: any) => tx.from as string),
    ...rawTxs.map((tx: any) => tx.to as string),
  ])]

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

  // format transactions — both incoming and outgoing
  const transactions = rawTxs.map((tx: any) => {
    const isIncoming = tx.to === address
    const counterpartyAddr = isIncoming ? tx.from : tx.to
    const cp = addressToUser[counterpartyAddr] ?? null

    return {
      tx_hash: tx.transaction_id,
      from: tx.from,
      to: tx.to,
      amount_usdt: parseInt(tx.value || '0') / 1_000_000,
      timestamp: tx.block_timestamp,
      direction: isIncoming ? 'in' : 'out',
      counterparty_address: counterpartyAddr,
      counterparty_username: cp?.username ?? null,
      counterparty_display_name: cp?.display_name ?? null,
      counterparty_avatar_url: cp?.avatar_url ?? null,
      is_platform_user: !!cp,
      counterparty_label: cp ? null : (addressToPlatform[counterpartyAddr] ?? null),
      sender_username: addressToUser[tx.from]?.username ?? null,
    }
  })

  // unique incoming senders → participants
  const uniqueParticipants = new Set(
    rawTxs.filter((tx: any) => tx.to === address).map((tx: any) => tx.from)
  ).size

  return { address, usdt_balance, unique_participants: uniqueParticipants, transactions, network: net.code }
}

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })

  const net = await getActiveNetwork()
  const fresh = req.nextUrl.searchParams.get('refresh') === '1'
  const data = await cache.get(`${net.code}:${address}`, () => buildLotteryWallet(address, net), fresh)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
}
