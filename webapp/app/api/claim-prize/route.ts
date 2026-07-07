import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// Native-coin-only prize claim. The prize is paid from the lottery wallet to the winner in the chain's
// NATIVE coin. prize_claims.prize_amount is already stored in NATIVE smallest units (DrawService records
// native), so it is sent verbatim as amount_smallest. Native-coin-only: the recipient needs NO native to
// RECEIVE — the sending lottery wallet (funded with gas at draw time) pays the burn — so there is no
// recipient-balance gate. If the lottery wallet is short on gas the transfer fails and the claim is
// released back to 'pending' so it can be retried later.
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { claim_id } = await req.json()
  if (!claim_id) return NextResponse.json({ error: 'claim_id required' }, { status: 400 })

  // 1) Atomically CLAIM the row (pending → claiming). A concurrent request / double-click cannot also
  //    match status='pending', so the prize can be paid AT MOST ONCE.
  const { data: claimed, error: claimErr } = await supabaseAdmin
    .from('prize_claims')
    .update({ status: 'claiming', claimed_at: new Date().toISOString() })
    .eq('id', claim_id)
    .eq('user_id', user.id)
    .eq('status', 'pending')
    .select('id, lottery_id, prize_amount')
    .single()

  if (claimErr || !claimed) return NextResponse.json({ error: 'Claim not found or already being claimed' }, { status: 404 })

  // release the claim back to 'pending' so the user can retry (used on any pre-transfer failure)
  const release = async () => {
    await supabaseAdmin.from('prize_claims').update({ status: 'pending', claimed_at: null }).eq('id', claim_id)
  }

  const { data: lottery } = await supabaseAdmin
    .from('lotteries').select('lottery_wallet_id, lottery_wallet_address, title, network')
    .eq('id', claimed.lottery_id).single()

  // The prize settles in the LOTTERY's native coin, so pay it to the winner's wallet ON THAT CHAIN.
  // Users hold one wallet per network (multi-chain), so scope by the lottery's network — an unscoped
  // .single() would throw "multiple rows" and fail every claim for multi-wallet users.
  const { data: wallet } = await supabaseAdmin
    .from('wallets').select('id, deposit_address')
    .eq('user_id', user.id).eq('network', lottery?.network ?? '').eq('is_active', true).maybeSingle()

  if (!lottery || !lottery.lottery_wallet_id || !wallet) {
    await release()
    return NextResponse.json({ error: 'Wallet not ready — try again shortly' }, { status: 400 })
  }

  const network = lottery.network || ''

  // The lottery chain's native settlement coin (for the ledger stamp).
  const { data: chain } = await supabaseAdmin
    .from('chains').select('native_symbol').eq('code', network).single()
  const nativeSymbol = chain?.native_symbol || 'TRX'

  // 2) Send the NATIVE prize (amount_smallest = native smallest-unit integer) from the lottery wallet.
  const transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/trx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify({
      from_wallet_id: lottery.lottery_wallet_id,
      from_wallet_address: lottery.lottery_wallet_address,
      to_address: wallet.deposit_address,
      amount_smallest: String(claimed.prize_amount),
      network,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    await release()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()

  // 3) Finalize — the money has moved, so from here we never release. (A DB blip leaving the row in
  //    'claiming' with the tx sent is a reconcile case, not a double-pay: it can't be re-claimed.)
  await supabaseAdmin.from('prize_claims').update({
    status: 'claimed',
    claimed_at: new Date().toISOString(),
    tx_hash: transfer.tx_hash,
  }).eq('id', claim_id)

  await supabaseAdmin.from('lottery_winners').update({
    tx_hash: transfer.tx_hash,
    paid_at: new Date().toISOString(),
  }).eq('lottery_id', claimed.lottery_id).eq('user_id', user.id)

  // ledger — stamped with the lottery's OWN native coin + network (native-coin-only)
  await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'prize',
    status: 'completed',
    amount: claimed.prize_amount,
    currency: nativeSymbol,
    network: network || null,
    from_address: lottery.lottery_wallet_address,
    to_address: wallet.deposit_address,
    tx_hash: transfer.tx_hash,
    lottery_id: claimed.lottery_id,
    note: `🏆 Prize claimed — ${lottery.title}`,
    confirmed_at: new Date().toISOString(),
  })

  return NextResponse.json({ success: true, tx_hash: transfer.tx_hash })
}
