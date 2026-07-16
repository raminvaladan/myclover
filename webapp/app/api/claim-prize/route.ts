import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { walletInternalKey } from '@/lib/internal-key'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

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
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': walletInternalKey() },
    body: JSON.stringify({
      from_wallet_id: lottery.lottery_wallet_id,
      from_wallet_address: lottery.lottery_wallet_address,
      to_address: wallet.deposit_address,
      amount_smallest: String(claimed.prize_amount),
      network,
      // Opt in to the 202 "outcome unknown, here is the hash" answer — safe here (and ONLY in the payout
      // paths) because everything below records the hash as unconfirmed for the reconciler to resolve.
      accept_unconfirmed: true,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    await release()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()

  // The transfer is away. From here we NEVER release the claim: 'pending' again would mean a SECOND
  // transfer for a prize already on its way. A 2xx with no hash is the one exception — there is nothing to
  // reconcile against, so treat it as not sent.
  if (!transfer?.tx_hash) {
    await release()
    return NextResponse.json({ error: 'Transfer returned no hash — try again shortly' }, { status: 500 })
  }

  // 3) Record it as SENT, not as PAID.
  //
  //    The node accepting the broadcast is not the same fact as the winner having the money: the transfer
  //    can still revert in its block, or be dropped and never mined. Writing 'claimed' + paid_at now — as
  //    this did — is what let a failed payout read as a delivered one, locking the winner out of a prize
  //    that was still sitting in the lottery wallet.
  //
  //    So the row STAYS 'claiming' (already "in flight, hands off": it is not 'pending', so neither this
  //    endpoint nor the admin retry will send it again) with the hash recorded, and the worker's payout
  //    reconciler resolves it against the chain — stamping paid_at on success, or releasing the claim back
  //    to 'pending' if it reverted so a NEW transfer can be minted. A 202 here means Go lost the broadcast
  //    reply but knows the hash; that is the same unresolved state and needs no special handling.
  //
  //    ORDER MATTERS: the ledger row goes FIRST because it is the reconciler's only handle on this payout
  //    (it queries transactions where status='confirming' and tx_hash is not null). These three writes are
  //    not a transaction, so if this one fails the money is on-chain, the claim is stuck 'claiming', and
  //    NOTHING would ever look at it again — the exact silent strand this whole change exists to kill. So
  //    it is written first and its error is fatal to the response.
  const { error: ledgerErr } = await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'prize',
    status: 'confirming',
    amount: claimed.prize_amount,
    currency: nativeSymbol,
    network: network || null,
    from_address: lottery.lottery_wallet_address,
    to_address: wallet.deposit_address,
    tx_hash: transfer.tx_hash,
    lottery_id: claimed.lottery_id,
    note: `🏆 Prize claimed — ${lottery.title}`,
    confirmed_at: null,
  })
  if (ledgerErr) {
    // Money moved but nothing can reconcile it. Do NOT release (that pays twice) — surface it loudly with
    // the hash so it can be reconciled by hand.
    console.error('[claim-prize] prize SENT but ledger insert failed', { claim_id, tx_hash: transfer.tx_hash, error: ledgerErr.message })
    return NextResponse.json({
      error: 'Your prize was sent but could not be recorded. It is being reviewed — it will not be sent twice.',
      tx_hash: transfer.tx_hash,
    }, { status: 500 })
  }

  const { error: winnerErr } = await supabaseAdmin.from('lottery_winners').update({
    tx_hash: transfer.tx_hash,
    paid_at: null,
  }).eq('lottery_id', claimed.lottery_id).eq('user_id', user.id)
  if (winnerErr) console.error('[claim-prize] winner row not stamped', { claim_id, tx_hash: transfer.tx_hash, error: winnerErr.message })

  const { error: claimErr2 } = await supabaseAdmin.from('prize_claims').update({
    claimed_at: new Date().toISOString(),
    tx_hash: transfer.tx_hash,
  }).eq('id', claim_id)
  if (claimErr2) console.error('[claim-prize] claim row not stamped', { claim_id, tx_hash: transfer.tx_hash, error: claimErr2.message })

  return NextResponse.json({ success: true, tx_hash: transfer.tx_hash, status: 'confirming' })
}
