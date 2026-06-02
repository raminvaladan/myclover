import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const TRON_API = 'https://nile.trongrid.io'
const TRON_KEY = '035e88c1-ff8c-4f77-a858-2dc1382314d7'
const USDT_CONTRACT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get('address')
  if (!address) return NextResponse.json({ error: 'address required' }, { status: 400 })

  try {
    // balance از Go service
    const balRes = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': 'system' } }
    )
    const balance = balRes.ok ? await balRes.json() : { usdt_balance: 0 }

    // همه TRC20 transactions — هم ورودی هم خروجی
    const txRes = await fetch(
      `${TRON_API}/v1/accounts/${address}/transactions/trc20?contract_address=${USDT_CONTRACT}&limit=50&order_by=block_timestamp,desc`,
      { headers: { 'TRON-PRO-API-KEY': TRON_KEY } }
    )
    const txData = txRes.ok ? await txRes.json() : { data: [] }
    const rawTxs: any[] = txData.data ?? []

    if (rawTxs.length === 0) {
      return NextResponse.json({ address, usdt_balance: balance.usdt_balance, unique_participants: 0, transactions: [] })
    }

    // همه آدرس‌های from و to رو جمع کن برای username lookup
    const allAddresses = [...new Set([
      ...rawTxs.map((tx: any) => tx.from as string),
      ...rawTxs.map((tx: any) => tx.to as string),
    ])]

    // username lookup برای همه آدرس‌ها
    const { data: wallets } = await supabaseAdmin
      .from('wallets')
      .select('deposit_address, users!inner(username)')
      .in('deposit_address', allAddresses)

    const addressToUser: Record<string, string> = {}
    if (wallets) {
      for (const w of wallets) {
        const username = (w.users as any)?.username
        if (username) addressToUser[w.deposit_address] = username
      }
    }

    // format transactions — هم ورودی هم خروجی
    const transactions = rawTxs.map((tx: any) => {
      const isIncoming = tx.to === address
      const counterpartyAddr = isIncoming ? tx.from : tx.to
      const counterpartyUsername = addressToUser[counterpartyAddr] ?? null

      return {
        tx_hash: tx.transaction_id,
        from: tx.from,
        to: tx.to,
        amount_usdt: parseInt(tx.value || '0') / 1_000_000,
        timestamp: tx.block_timestamp,
        direction: isIncoming ? 'in' : 'out',
        counterparty_address: counterpartyAddr,
        counterparty_username: counterpartyUsername,
        is_platform_user: !!counterpartyUsername,
        // backward compat
        sender_username: addressToUser[tx.from] ?? null,
      }
    })

    // فقط ورودی‌ها برای participants
    const uniqueParticipants = new Set(
      rawTxs.filter((tx: any) => tx.to === address).map((tx: any) => tx.from)
    ).size

    return NextResponse.json({
      address,
      usdt_balance: balance.usdt_balance,
      unique_participants: uniqueParticipants,
      transactions,
    })
  } catch (e: unknown) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
