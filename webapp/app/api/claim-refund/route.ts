import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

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

  // claim رو پیدا کن
  const { data: claim } = await supabaseAdmin
    .from('refund_claims')
    .select('*, lotteries(title, lottery_wallet_address, lottery_wallet_id)')
    .eq('id', claim_id)
    .eq('user_id', user.id)
    .eq('status', 'pending')
    .single()

  if (!claim) return NextResponse.json({ error: 'Claim not found or already processed' }, { status: 404 })

  const lottery = claim.lotteries as { title: string; lottery_wallet_address: string; lottery_wallet_id: string }
  if (!lottery?.lottery_wallet_address) {
    return NextResponse.json({ error: 'Lottery wallet not available' }, { status: 400 })
  }

  // wallet کاربر
  const { data: userWallet } = await supabaseAdmin
    .from('wallets').select('id, deposit_address')
    .eq('user_id', user.id).eq('is_active', true).single()

  if (!userWallet) return NextResponse.json({ error: 'User wallet not found' }, { status: 400 })

  // TRX balance چک کن
  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${userWallet.deposit_address}/balance`,
    { headers: { 'X-Internal-Key': WALLET_KEY } }
  )
  if (!balRes.ok) return NextResponse.json({ error: 'Failed to check TRX balance' }, { status: 500 })

  const bal = await balRes.json()
  if ((bal.trx_balance ?? 0) < 10) {
    return NextResponse.json({
      error: `Insufficient TRX. Need 10 TRX for fees. You have ${(bal.trx_balance ?? 0).toFixed(2)} TRX.`,
      needs_trx: true,
      trx_balance: bal.trx_balance,
    }, { status: 400 })
  }

  const refundAmountUsdt = claim.refund_amount / 1_000_000

  const transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/usdt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify({
      from_wallet_id: lottery.lottery_wallet_id,
      from_wallet_address: lottery.lottery_wallet_address,
      to_address: userWallet.deposit_address,
      amount_usdt: refundAmountUsdt,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()

  // claim completed
  await supabaseAdmin.from('refund_claims').update({
    status: 'completed',
    tx_hash: transfer.tx_hash,
    completed_at: new Date().toISOString(),
  }).eq('id', claim_id)

  // ── transaction اصلی رو refunded کن ─────────────────────────────────────
  if (claim.ticket_id) {
    const { data: ticket } = await supabaseAdmin
      .from('lottery_tickets').select('transaction_id').eq('id', claim.ticket_id).single()
    if (ticket?.transaction_id) {
      await supabaseAdmin.from('transactions')
        .update({ status: 'refunded', refunded_at: new Date().toISOString(), refund_tx_id: null, updated_at: new Date().toISOString() })
        .eq('id', ticket.transaction_id)
    }
  }

  // ── transaction جدید refund ثبت کن (در wallet کاربر نمایش داده میشه) ───
  const { data: userWalletFull } = await supabaseAdmin
    .from('wallets').select('id').eq('user_id', user.id).eq('is_active', true).single()

  if (userWalletFull) {
    await supabaseAdmin.from('transactions').insert({
      user_id: user.id,
      wallet_id: userWalletFull.id,
      type: 'refund',
      status: 'completed',
      amount: claim.refund_amount,
      currency: 'USDT',
      network: 'tron_nile',
      from_address: lottery.lottery_wallet_address,
      to_address: userWallet.deposit_address,
      tx_hash: transfer.tx_hash,
      lottery_id: claim.lottery_id,
      note: `↩️ Refund — ${lottery.title}`,
      confirmed_at: new Date().toISOString(),
    })
  }

  // ── TRX fee چک و ثبت ─────────────────────────────────────────────────────
  try {
    await new Promise(r => setTimeout(r, 2500))
    const balAfterRes = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${userWallet.deposit_address}/balance`,
      { headers: { 'X-Internal-Key': WALLET_KEY } }
    )
    if (balAfterRes.ok && userWalletFull) {
      const balAfter = await balAfterRes.json()
      const trxFee = (bal.trx_balance ?? 0) - (balAfter.trx_balance ?? 0)
      if (trxFee > 0.01 && trxFee < 50) {
        await supabaseAdmin.from('transactions').insert({
          user_id: user.id,
          wallet_id: userWalletFull.id,
          type: 'network_fee',
          status: 'completed',
          amount: Math.round(trxFee * 1_000_000),
          currency: 'TRX',
          network: 'tron_nile',
          from_address: userWallet.deposit_address,
          to_address: 'network',
          tx_hash: transfer.tx_hash,
          lottery_id: claim.lottery_id,
          note: `⚡ Network fee: ${trxFee.toFixed(4)} TRX — refund transfer`,
          confirmed_at: new Date().toISOString(),
        })
      }
    }
  } catch { /* fee log optional */ }

  // ── notification ─────────────────────────────────────────────────────────
  void supabaseAdmin.from('notifications').insert({
    user_id: user.id,
    type: 'lottery_refunded',
    title: '↩️ Refund Successful',
    body: `${refundAmountUsdt.toFixed(2)} USDT has been refunded to your wallet from "${lottery.title}".`,
    data: { lottery_id: claim.lottery_id, tx_hash: transfer.tx_hash, amount_usdt: refundAmountUsdt },
  })

  return NextResponse.json({ success: true, tx_hash: transfer.tx_hash, amount_usdt: refundAmountUsdt })
}
