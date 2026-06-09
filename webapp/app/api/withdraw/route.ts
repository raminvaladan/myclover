import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { getActiveNetwork } from '@/lib/admin/network'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const MIN_WITHDRAWAL = 1
const MIN_TRX_FOR_FEE = 10      // USDT (TRC-20) transfer needs TRX gas
const TRX_FEE_BUFFER = 2        // keep this much TRX aside for a TRX transfer's own fee

export async function POST(req: NextRequest) {
  const supabaseAdmin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )

  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  // asset: 'USDT' (default, back-compat) | 'TRX'; amount (or legacy amount_usdt)
  const asset: 'USDT' | 'TRX' = body.asset === 'TRX' ? 'TRX' : 'USDT'
  const network: string = body.network || 'tron'
  const to_address: string = body.to_address
  const amount = Number(body.amount ?? body.amount_usdt)

  if (network !== 'tron')
    return NextResponse.json({ error: 'Only the TRON network is supported right now' }, { status: 400 })
  if (!to_address || typeof to_address !== 'string')
    return NextResponse.json({ error: 'Destination address is required' }, { status: 400 })
  if (!to_address.startsWith('T') || to_address.length !== 34)
    return NextResponse.json({ error: 'Invalid TRON address (must start with T, 34 characters)' }, { status: 400 })
  if (!amount || isNaN(amount) || amount < MIN_WITHDRAWAL)
    return NextResponse.json({ error: `Minimum withdrawal is ${MIN_WITHDRAWAL} ${asset}` }, { status: 400 })

  const { data: wallet } = await supabaseAdmin
    .from('wallets').select('id, deposit_address')
    .eq('user_id', user.id).eq('is_active', true).single()

  if (!wallet)
    return NextResponse.json({ error: 'Wallet not found' }, { status: 400 })
  if (to_address === wallet.deposit_address)
    return NextResponse.json({ error: 'Cannot withdraw to your own deposit address' }, { status: 400 })

  // ── admin controls: account status / withdrawal lock (frozen hold checked below) ──
  const { data: acct } = await supabaseAdmin
    .from('users').select('status, withdrawal_disabled, frozen_amount')
    .eq('id', user.id).single()
  if (acct?.status === 'banned' || acct?.status === 'suspended')
    return NextResponse.json({ error: 'Withdrawals are disabled on this account. Please contact support.' }, { status: 403 })
  if (acct?.withdrawal_disabled)
    return NextResponse.json({ error: 'Withdrawals are temporarily disabled on your account.' }, { status: 403 })

  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
  )
  if (!balRes.ok)
    return NextResponse.json({ error: 'Failed to check balance' }, { status: 500 })

  const balance = await balRes.json()
  const trxBefore: number = balance.trx_balance

  // ── balance / gas guards per asset ──
  if (asset === 'USDT') {
    // frozen hold: admin can lock part of the balance; only the rest is withdrawable
    const frozenUsdt = Number(acct?.frozen_amount || 0) / 1_000_000
    const availableUsdt = Math.max(0, balance.usdt_balance - frozenUsdt)
    if (availableUsdt < amount)
      return NextResponse.json({ error: frozenUsdt > 0
        ? `Insufficient available USDT — ${frozenUsdt.toFixed(2)} USDT is frozen. You can withdraw up to ${availableUsdt.toFixed(2)} USDT`
        : `Insufficient USDT. You have ${balance.usdt_balance.toFixed(2)} USDT` }, { status: 400 })
    if (balance.trx_balance < MIN_TRX_FOR_FEE)
      return NextResponse.json({ error: `Insufficient TRX for gas. Need ${MIN_TRX_FOR_FEE} TRX, have ${balance.trx_balance.toFixed(2)}` }, { status: 400 })
  } else {
    if (balance.trx_balance < amount + TRX_FEE_BUFFER)
      return NextResponse.json({ error: `Insufficient TRX. Keep ~${TRX_FEE_BUFFER} TRX for the network fee — you have ${balance.trx_balance.toFixed(2)}` }, { status: 400 })
  }

  // ── on-chain transfer ──
  const endpoint = asset === 'USDT' ? '/api/v1/transfer/usdt' : '/api/v1/transfer/trx'
  const transferBody = asset === 'USDT'
    ? { from_wallet_id: wallet.id, from_wallet_address: wallet.deposit_address, to_address, amount_usdt: amount }
    : { from_wallet_id: wallet.id, from_wallet_address: wallet.deposit_address, to_address, amount_sun: Math.round(amount * 1_000_000) }

  const transferRes = await fetch(`${WALLET_SERVICE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify(transferBody),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()
  const amountSun = Math.round(amount * 1_000_000)
  const balanceBeforeSun = Math.round((asset === 'USDT' ? balance.usdt_balance : balance.trx_balance) * 1_000_000)
  const net = await getActiveNetwork() // stamp the row with the platform's active TRON network

  await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'withdrawal',
    status: 'completed',
    amount: amountSun,
    currency: asset,
    network: net.dbValue,
    from_address: wallet.deposit_address,
    to_address,
    tx_hash: transfer.tx_hash,
    balance_before: balanceBeforeSun,
    balance_after: balanceBeforeSun - amountSun,
    note: `Withdrawal to ${to_address.slice(0, 10)}...${to_address.slice(-6)}`,
    confirmed_at: new Date().toISOString(),
  })

  // ── network fee (settled from the TRX balance delta) ──
  let feeTrx: number | null = null
  await new Promise(r => setTimeout(r, 2000))
  const balAfterRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
  )
  if (balAfterRes.ok) {
    const balAfter = await balAfterRes.json()
    const trxDelta = trxBefore - balAfter.trx_balance
    // for a TRX withdrawal the amount itself left the wallet too — subtract it
    const fee = asset === 'USDT' ? trxDelta : trxDelta - amount
    if (fee > 0.01 && fee < 50) {
      feeTrx = fee
      await supabaseAdmin.from('transactions').insert({
        user_id: user.id,
        wallet_id: wallet.id,
        type: 'network_fee',
        status: 'completed',
        amount: Math.round(fee * 1_000_000),
        currency: 'TRX',
        network: net.dbValue,
        from_address: wallet.deposit_address,
        to_address: 'network',
        tx_hash: transfer.tx_hash + '_fee',
        note: `⚡ Network fee: ${fee.toFixed(4)} TRX — withdrawal`,
        confirmed_at: new Date().toISOString(),
      })
    }
  }

  // ── Notification ──
  void supabaseAdmin.from('notifications').insert({
    user_id: user.id,
    type: 'withdrawal',
    title: '↑ Withdrawal Sent',
    body: `${amount.toFixed(2)} ${asset} sent to ${to_address.slice(0, 8)}...${to_address.slice(-6)}`,
    data: { asset, amount, to_address, tx_hash: transfer.tx_hash },
  })

  return NextResponse.json({
    success: true,
    tx_hash: transfer.tx_hash,
    asset,
    amount,
    to_address,
    from_address: wallet.deposit_address,
    fee_trx: feeTrx,
    network: net.code, // 'nile' | 'mainnet' — lets the receipt link to the right explorer
  })
}
