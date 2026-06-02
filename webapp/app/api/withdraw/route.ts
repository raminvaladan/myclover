import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const MIN_WITHDRAWAL = 1
const MIN_TRX_FOR_FEE = 10

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { to_address, amount_usdt } = body

  if (!to_address || typeof to_address !== 'string')
    return NextResponse.json({ error: 'Destination address is required' }, { status: 400 })
  if (!to_address.startsWith('T') || to_address.length !== 34)
    return NextResponse.json({ error: 'Invalid TRON address (must start with T, 34 characters)' }, { status: 400 })
  if (!amount_usdt || amount_usdt < MIN_WITHDRAWAL)
    return NextResponse.json({ error: `Minimum withdrawal is ${MIN_WITHDRAWAL} USDT` }, { status: 400 })

  const { data: wallet } = await supabaseAdmin
    .from('wallets').select('id, deposit_address')
    .eq('user_id', user.id).eq('is_active', true).single()

  if (!wallet)
    return NextResponse.json({ error: 'Wallet not found' }, { status: 400 })
  if (to_address === wallet.deposit_address)
    return NextResponse.json({ error: 'Cannot withdraw to your own deposit address' }, { status: 400 })

  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
  )
  if (!balRes.ok)
    return NextResponse.json({ error: 'Failed to check balance' }, { status: 500 })

  const balance = await balRes.json()

  if (balance.usdt_balance < amount_usdt)
    return NextResponse.json({ error: `Insufficient USDT. You have ${balance.usdt_balance.toFixed(2)} USDT` }, { status: 400 })
  if (balance.trx_balance < MIN_TRX_FOR_FEE)
    return NextResponse.json({ error: `Insufficient TRX for fee. Need ${MIN_TRX_FOR_FEE} TRX, have ${balance.trx_balance.toFixed(2)}` }, { status: 400 })

  const trxBefore = balance.trx_balance

  const transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/usdt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify({
      from_wallet_id: wallet.id,
      from_wallet_address: wallet.deposit_address,
      to_address,
      amount_usdt,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()
  const amountSun = Math.round(amount_usdt * 1_000_000)
  const balanceBeforeSun = Math.round(balance.usdt_balance * 1_000_000)

  await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'withdrawal',
    status: 'completed',
    amount: amountSun,
    currency: 'USDT',
    network: 'tron_nile',
    from_address: wallet.deposit_address,
    to_address,
    tx_hash: transfer.tx_hash,
    balance_before: balanceBeforeSun,
    balance_after: balanceBeforeSun - amountSun,
    note: `Withdrawal to ${to_address.slice(0, 10)}...${to_address.slice(-6)}`,
    confirmed_at: new Date().toISOString(),
  })

  // TRX fee
  await new Promise(r => setTimeout(r, 2000))
  const balAfterRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
  )
  if (balAfterRes.ok) {
    const balAfter = await balAfterRes.json()
    const trxFee = trxBefore - balAfter.trx_balance
    if (trxFee > 0.01 && trxFee < 50) {
      await supabaseAdmin.from('transactions').insert({
        user_id: user.id,
        wallet_id: wallet.id,
        type: 'network_fee',
        status: 'completed',
        amount: Math.round(trxFee * 1_000_000),
        currency: 'TRX',
        network: 'tron_nile',
        from_address: wallet.deposit_address,
        to_address: 'network',
        tx_hash: transfer.tx_hash + '_fee',
        note: `⚡ Network fee: ${trxFee.toFixed(4)} TRX — withdrawal`,
        confirmed_at: new Date().toISOString(),
      })
    }
  }

  // ── Notification ─────────────────────────────────────────────────────────
  void supabaseAdmin.from('notifications').insert({
    user_id: user.id,
    type: 'withdrawal',
    title: '↑ Withdrawal Sent',
    body: `${amount_usdt.toFixed(2)} USDT sent to ${to_address.slice(0, 8)}...${to_address.slice(-6)}`,
    data: { amount_usdt, to_address, tx_hash: transfer.tx_hash },
  })
  // ─────────────────────────────────────────────────────────────────────────

  return NextResponse.json({
    success: true,
    tx_hash: transfer.tx_hash,
    amount_usdt,
    to_address,
    from_address: wallet.deposit_address,
  })
}
