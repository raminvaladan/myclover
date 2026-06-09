import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { getActiveNetwork } from '@/lib/admin/network'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const MIN_TRX = 3

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { claim_id } = await req.json()
  if (!claim_id) return NextResponse.json({ error: 'claim_id required' }, { status: 400 })

  // claim رو بگیر
  const { data: claim } = await supabaseAdmin
    .from('prize_claims')
    .select('*, lottery:lotteries(lottery_wallet_id, lottery_wallet_address, title)')
    .eq('id', claim_id)
    .eq('user_id', user.id)
    .eq('status', 'pending')
    .single()

  if (!claim) return NextResponse.json({ error: 'Claim not found or already claimed' }, { status: 404 })

  // wallet کاربر
  const { data: wallet } = await supabaseAdmin
    .from('wallets')
    .select('id, deposit_address')
    .eq('user_id', user.id)
    .eq('is_active', true)
    .single()

  if (!wallet) return NextResponse.json({ error: 'Wallet not found' }, { status: 400 })

  // TRX balance چک کن
  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY } }
  )
  const bal = balRes.ok ? await balRes.json() : { trx_balance: 0 }

  if (bal.trx_balance < MIN_TRX) {
    return NextResponse.json({
      error: `Insufficient TRX. You have ${bal.trx_balance.toFixed(2)} TRX, need at least ${MIN_TRX} TRX for network fee.`
    }, { status: 400 })
  }

  // transfer USDT از lottery wallet به کاربر
  const lottery = claim.lottery as any
  const transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/usdt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify({
      from_wallet_id: lottery.lottery_wallet_id,
      from_wallet_address: lottery.lottery_wallet_address,
      to_address: wallet.deposit_address,
      amount_usdt: claim.prize_amount / 1_000_000,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()

  // claim رو claimed کن
  await supabaseAdmin.from('prize_claims').update({
    status: 'claimed',
    claimed_at: new Date().toISOString(),
    tx_hash: transfer.tx_hash,
  }).eq('id', claim_id)

  // lottery_winners آپدیت کن
  await supabaseAdmin.from('lottery_winners').update({
    tx_hash: transfer.tx_hash,
    paid_at: new Date().toISOString(),
  }).eq('lottery_id', claim.lottery_id).eq('user_id', user.id)

  // balance آپدیت
  // transaction ثبت
  const net = await getActiveNetwork() // stamp the row with the platform's active TRON network
  await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'prize',
    status: 'completed',
    amount: claim.prize_amount,
    currency: 'USDT',
    network: net.dbValue,
    from_address: lottery.lottery_wallet_address,
    to_address: wallet.deposit_address,
    tx_hash: transfer.tx_hash,
    lottery_id: claim.lottery_id,
    note: `🏆 Prize claimed — ${lottery.title}`,
    confirmed_at: new Date().toISOString(),
  })

  // TRX fee ثبت
  await new Promise(r => setTimeout(r, 2000))
  const balAfterRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY } }
  )
  if (balAfterRes.ok) {
    const balAfter = await balAfterRes.json()
    const trxFee = bal.trx_balance - balAfter.trx_balance
    if (trxFee > 0.01 && trxFee < 50) {
      await supabaseAdmin.from('transactions').insert({
        user_id: user.id,
        wallet_id: wallet.id,
        type: 'network_fee',
        status: 'completed',
        amount: Math.round(trxFee * 1_000_000),
        currency: 'TRX',
        network: net.dbValue,
        from_address: wallet.deposit_address,
        to_address: 'network',
        tx_hash: transfer.tx_hash,
        lottery_id: claim.lottery_id,
        note: `⚡ Network fee: ${trxFee.toFixed(4)} TRX — prize claim`,
        confirmed_at: new Date().toISOString(),
      })
    }
  }

  return NextResponse.json({ success: true, tx_hash: transfer.tx_hash })
}

