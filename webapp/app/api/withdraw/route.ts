import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { getActiveNetwork } from '@/lib/admin/network'
import { isValidAddress, type AddressFormat } from '@/lib/chains'
import { walletInternalKey } from '@/lib/internal-key'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const MIN_WITHDRAWAL = 1
// The transfer pays its own on-chain fee out of the same balance, so we hold a little aside — but only the
// REAL fee for THIS destination (asked of the chain via estimate-fee: 0 / ~0.27 / ~1.1 TRX for free
// bandwidth / a bandwidth burn / creating a brand-new recipient), plus a small margin for bandwidth that
// may be spent between the quote and the send. A flat 2 TRX used to strand most of a small balance —
// a user with 2.83 could withdraw only 0.83. If the chain can't be asked, fall back to a safe ceiling.
const FEE_MARGIN_NATIVE = 0.5
const FEE_FALLBACK_NATIVE = 1.5

// Bound the call to the signer. Both reasons matter, but the second is load-bearing:
//   * an unbounded fetch on the money path can hang a request — and its reservation — indefinitely;
//   * claim_withdrawal drops a reservation after p_settle_seconds (180s) on the argument that a TRON
//     transaction is provably mined-or-dead by then: its ~60s expiration, plus the time we might take
//     to reach the signer, plus margin. That argument only holds if the second term is BOUNDED. This
//     is that bound, and 60s matches the .NET worker's transfer timeout (transfers are slow).
const TRANSFER_TIMEOUT_MS = 60_000

/** One row of public.claim_withdrawal — see supabase/migrations/20260717130000_claim_withdrawal.sql. */
type ClaimRow = {
  claim_id: string | null
  outcome: 'ok' | 'insufficient' | 'account_blocked' | 'withdrawals_disabled' | 'no_account' | 'unsupported_network'
  available: number  // smallest units
  in_flight: number  // smallest units already signed for and not yet visible on-chain
}

// Native-coin-only withdrawal: the user sends the chain's NATIVE coin to an external address. A native
// transfer pays its own gas from the same balance, so there is no second (gas) asset to hold — the user
// just keeps a small buffer for the burn. The destination is validated against the chain's address format.
//
// ── Finding #11: this route used to be check-then-act, and the act moved money ──
// It read the chain balance over HTTP, compared, and asked the signer to send. Ten parallel requests
// read the SAME balance — the chain cannot have caught up in the milliseconds between them — so all ten
// passed and all ten were signed. The fix is the shape P0.6 (331949e) already proved on the payment
// path: WIN THE RIGHT TO MOVE THE MONEY WITH ONE CONDITIONAL WRITE, BEFORE MOVING IT. claim_withdrawal
// locks the user row, re-reads the admin controls from the committed row, subtracts what we have
// already signed for out of the same balance, and records the claim — atomically. A racing twin then
// blocks on that lock and evaluates against a balance that includes its sibling's claim.
//
// Everything after the claim follows P0.6's other rule: stop asking "did it succeed?" and ask "did we
// ever START the transfer?".
export async function POST(req: NextRequest) {
  const supabaseAdmin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )

  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const to_address: string = body.to_address
  const amount = Number(body.amount)

  // The platform's active network + its native settlement coin (native-coin-only).
  const net = await getActiveNetwork()
  const { data: chain } = await supabaseAdmin
    .from('chains').select('native_symbol, native_decimals, address_format')
    .eq('code', net.dbValue).single()
  const symbol = chain?.native_symbol || 'TRX'
  const decimals = chain?.native_decimals ?? 6
  const format = (chain?.address_format || 'tron') as AddressFormat
  const scale = 10 ** decimals
  const toUnit = (smallest: number) => smallest / scale

  if (!to_address || typeof to_address !== 'string')
    return NextResponse.json({ error: 'Destination address is required' }, { status: 400 })
  if (!isValidAddress(format, to_address))
    return NextResponse.json({ error: `Invalid ${symbol} address for this network` }, { status: 400 })
  if (!amount || isNaN(amount) || amount < MIN_WITHDRAWAL)
    return NextResponse.json({ error: `Minimum withdrawal is ${MIN_WITHDRAWAL} ${symbol}` }, { status: 400 })

  // Scope to the ACTIVE network's wallet. Users now hold one wallet PER network (multi-chain), so an
  // unscoped .single() throws "multiple rows" → the old "Wallet not found". Withdraw is active-network
  // only, so target that wallet explicitly (unique per user+network).
  const { data: wallet } = await supabaseAdmin
    .from('wallets').select('id, deposit_address')
    .eq('user_id', user.id).eq('network', net.dbValue).eq('is_active', true).maybeSingle()

  if (!wallet)
    return NextResponse.json({ error: 'Wallet not found' }, { status: 400 })
  if (to_address === wallet.deposit_address)
    return NextResponse.json({ error: 'Cannot withdraw to your own deposit address' }, { status: 400 })

  // ── admin controls ──
  // ADVISORY ONLY. This read exists to fail a banned user before we spend a call on the wallet service,
  // and to name the frozen figure in the error text. It is NOT the gate: claim_withdrawal re-reads all
  // three from the committed users row under FOR UPDATE and its verdict is the one that decides. If the
  // two ever disagree — an admin freezing an account in the milliseconds between them — the claim wins,
  // which is exactly the window #11 left open.
  const { data: acct } = await supabaseAdmin
    .from('users').select('status, withdrawal_disabled, frozen_amount')
    .eq('id', user.id).single()
  if (acct?.status === 'banned' || acct?.status === 'suspended')
    return NextResponse.json({ error: 'Withdrawals are disabled on this account. Please contact support.' }, { status: 403 })
  if (acct?.withdrawal_disabled)
    return NextResponse.json({ error: 'Withdrawals are temporarily disabled on your account.' }, { status: 403 })

  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance?network=${encodeURIComponent(net.dbValue)}`,
    { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': user.id } }
  )
  if (!balRes.ok)
    return NextResponse.json({ error: 'Failed to check balance' }, { status: 500 })

  const balance = await balRes.json()
  const nativeBefore: number = balance.native_balance ?? balance.trx_balance ?? 0

  const amountSmallest = Math.round(amount * scale)
  const chainBalanceSmallest = Math.round(nativeBefore * scale)

  // ── the fee reserve: the REAL per-destination network fee, not a flat guess ──
  // estimate-fee asks the chain what THIS transfer costs from THIS wallet to THIS address (free bandwidth
  // → 0, a burn → ~0.27, a brand-new recipient → ~1.1 TRX). Reserving exactly that + a margin is what lets
  // the user empty their wallet instead of leaving 2 TRX behind. Fail SAFE: if we can't get a quote, keep
  // the conservative fallback — never under-reserve, or the transfer could fail for want of its own fee.
  let feeBufferNative = FEE_FALLBACK_NATIVE
  try {
    const feeRes = await fetch(
      `${WALLET_SERVICE}/api/v1/transfer/estimate-fee?from=${encodeURIComponent(wallet.deposit_address)}&to=${encodeURIComponent(to_address)}&network=${encodeURIComponent(net.dbValue)}`,
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': user.id }, signal: AbortSignal.timeout(8000) }
    )
    if (feeRes.ok) {
      const est = await feeRes.json()
      const feeSun = Number(est?.fee_sun)
      // Cap at the old flat reserve so a pathological quote can never reserve MORE than before (which would
      // block withdrawals) — the real quote (≤ ~1.1) is always well under this.
      if (isFinite(feeSun) && feeSun >= 0) feeBufferNative = Math.min(feeSun / scale + FEE_MARGIN_NATIVE, 2)
    }
  } catch { /* estimate unavailable — keep the conservative fallback */ }

  // ── the claim: win the right to sign, before signing ──
  const { data: claimRows, error: claimErr } = await supabaseAdmin.rpc('claim_withdrawal', {
    p_user_id: user.id,
    p_wallet_id: wallet.id,
    p_network: net.dbValue,
    p_currency: symbol,
    p_from_address: wallet.deposit_address,
    p_to_address: to_address,
    p_note: `Withdrawal to ${to_address.slice(0, 10)}...${to_address.slice(-6)}`,
    p_amount: amountSmallest,
    p_chain_balance: chainBalanceSmallest,
    p_fee_buffer: Math.round(feeBufferNative * scale),
  })

  const claim = (claimRows as ClaimRow[] | null)?.[0]
  if (claimErr || !claim) {
    // FAIL CLOSED. No claim, no signature — an error here is "we could not reserve", which is not a
    // licence to move the money anyway. This is the branch that must never be "optimised" into a
    // fallback that signs regardless.
    console.error('withdraw: claim failed', claimErr)
    return NextResponse.json({ error: 'Could not start the withdrawal right now. Please try again.' }, { status: 503 })
  }

  if (claim.outcome !== 'ok') {
    if (claim.outcome === 'account_blocked')
      return NextResponse.json({ error: 'Withdrawals are disabled on this account. Please contact support.' }, { status: 403 })
    if (claim.outcome === 'withdrawals_disabled')
      return NextResponse.json({ error: 'Withdrawals are temporarily disabled on your account.' }, { status: 403 })
    if (claim.outcome === 'no_account')
      return NextResponse.json({ error: 'Account not found' }, { status: 403 })
    if (claim.outcome === 'unsupported_network') {
      // Unreachable while TRON is the only active family — which is exactly why it must be loud. The
      // reservation's whole safety argument is TRON's transaction expiration (see the migration), and
      // nothing else in this route or the schema mentions a chain family, so activating EVM/Solana
      // would otherwise silently inherit a timer that does not apply to them.
      console.error(`withdraw: claim_withdrawal refused network ${net.dbValue} — it is not a TRON chain, and the reservation's settle window is a TRON-expiration argument. Read the Phase 3 note before enabling withdrawals on this family.`)
      return NextResponse.json({ error: `Withdrawals are not available on ${net.code} yet.` }, { status: 400 })
    }

    // 'insufficient' — say WHY. The interesting case is in_flight > 0: the user can see coin in their
    // wallet that the chain has not deducted yet, so "insufficient" with no explanation reads as a bug.
    const availableUnits = toUnit(claim.available)
    const inFlightUnits = toUnit(claim.in_flight)
    const frozenUnits = toUnit(Number(acct?.frozen_amount || 0))
    let error: string
    if (inFlightUnits > 0)
      error = `Insufficient available ${symbol} — ${inFlightUnits.toFixed(2)} ${symbol} from a recent withdrawal is still settling on-chain. You can withdraw up to ${availableUnits.toFixed(2)} ${symbol} now, or try again in a few minutes.`
    else if (frozenUnits > 0)
      error = `Insufficient available ${symbol} — ${frozenUnits.toFixed(2)} ${symbol} is frozen. You can withdraw up to ${availableUnits.toFixed(2)} ${symbol} (keep ~${feeBufferNative.toFixed(2)} ${symbol} for the network fee).`
    else
      error = `Insufficient ${symbol}. Keep ~${feeBufferNative.toFixed(2)} ${symbol} for the network fee — you have ${nativeBefore.toFixed(2)}`
    return NextResponse.json({ error }, { status: 400 })
  }

  const claimId = claim.claim_id!

  /**
   * The claim row IS the ledger row. Settle it in place — never insert a second one.
   *
   * Returns the error rather than swallowing it. Every caller below is deciding what the ledger says
   * about coin that has (or may have) moved, so "the write didn't land and nobody noticed" is the one
   * outcome none of them can afford — and `await`ing this builder yields `{data, error}` rather than
   * throwing, so a lost UPDATE is silent unless it is looked at.
   */
  const settle = async (fields: Record<string, unknown>): Promise<string | null> => {
    const { error } = await supabaseAdmin.from('transactions').update(fields).eq('id', claimId)
    return error?.message ?? null
  }

  /**
   * The transfer is unresolved: it may or may not have moved coin. HOLD — leave the row 'pending' so it
   * keeps reserving its amount for the settle window, record the hash if the signer got far enough to
   * know one, and raise it to a human. Never 'failed': that would release the reservation and invite a
   * second send of coin that is already in flight.
   */
  const hold = async (detail: string, txHash: string | null) => {
    // Best-effort: if this write is lost the alert below still carries the hash, which is the copy a
    // human actually works from.
    if (txHash) {
      const err = await settle({ tx_hash: txHash })
      if (err) console.error('withdraw: could not record ambiguous tx hash', claimId, txHash, err)
    }
    await supabaseAdmin.from('admin_alerts').insert({
      level: 'crit',
      category: 'withdrawal',
      source: 'webapp',
      title: '⛔ Withdrawal outcome unknown',
      detail: `${detail} User ${user.id} requested ${amount} ${symbol} from ${wallet.deposit_address} to ${to_address}. ` +
        (txHash
          ? `It was signed as tx ${txHash} — check that hash on-chain before assuming nothing moved.`
          : 'No hash is known — check the sending address on-chain. ') +
        `The ledger row (${claimId}) is held as pending and no coin is re-sent automatically.`,
      // One alert per unresolved CLAIM. Deliberately not per retry: a retry is a new claim and a new
      // transfer, so it is a second thing to check on-chain, not a repeat of the first. (This is a
      // raw insert, as every webapp alert is, so the key does no coalescing here anyway — the
      // occurrences counter belongs to the raise_admin_alert RPC that .NET and Go use. Keying on the
      // hash, as Go's alertAmbiguous does, is not open to us: the worst case has no hash.)
      dedup_key: `withdrawal_unresolved_${claimId}`,
      data: { claim_id: claimId, user_id: user.id, amount_smallest: amountSmallest, to_address, tx_hash: txHash, network: net.dbValue },
    })
  }

  // ── on-chain native transfer ──
  // From here on, a failure is not automatically "nothing moved".
  //
  // accept_unconfirmed is deliberately NOT set, and the reason is mechanical rather than principled:
  // a 202 is a 2xx, and the success branch below books 'completed' on any 2xx — so opting in would
  // record an explicitly-unconfirmed transfer as settled, which is the exact thing the flag exists to
  // avoid. (Go does not, and cannot, check that a caller reconciles; `accept_unconfirmed` is a
  // contract it takes at face value.) Its ambiguous-500 carries the same hash, and the hold path
  // below treats it properly, so nothing is lost by not opting in.
  let transferRes: Response
  try {
    transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/trx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': walletInternalKey() },
      body: JSON.stringify({
        from_wallet_id: wallet.id,
        from_wallet_address: wallet.deposit_address,
        to_address,
        amount_smallest: String(amountSmallest),
        network: net.dbValue,
      }),
      signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
    })
  } catch (e) {
    // We never heard back at all — a timeout, a reset, the wallet service restarting mid-call. This is
    // the MOST ambiguous outcome, not the least: the request may have arrived, been signed and
    // broadcast, and only the reply lost. There is no hash to check, so a human checks the address.
    await hold(`The wallet service never answered (${(e as Error).message}).`, null)
    return NextResponse.json({
      error: 'Your withdrawal could not be confirmed. It may still have been sent — support has been alerted and will check the chain. Do not retry yet.',
      pending: true,
    }, { status: 202 })
  }

  if (!transferRes.ok) {
    const text = await transferRes.text()
    // Go marks a lost broadcast reply with {ambiguous:true, tx_hash}. Both parts are required: a body
    // that is not JSON (a proxy error page, an empty body) is not a verdict we can trust.
    let ambiguousHash: string | null = null
    try {
      const parsed = JSON.parse(text)
      if (parsed?.ambiguous === true && typeof parsed.tx_hash === 'string' && parsed.tx_hash)
        ambiguousHash = parsed.tx_hash
    } catch { /* not JSON → not an ambiguity marker → a plain refusal */ }

    if (ambiguousHash) {
      await hold('The wallet service signed the transfer but lost the broadcast reply.', ambiguousHash)
      return NextResponse.json({
        error: 'Your withdrawal could not be confirmed. It may still have been sent — support has been alerted and will check the chain. Do not retry yet.',
        pending: true,
        tx_hash: ambiguousHash,
      }, { status: 202 })
    }

    // The signer ANSWERED AND REFUSED: our best evidence that no coin moved, and the only outcome
    // that releases the reservation early. Note "evidence", not "proof" — the catch just above routes
    // an UNPARSEABLE body here too, having just said such a body is not a verdict we can trust, and
    // that is reachable (gin has no NoRoute handler, so a path or deploy skew answers a plain-text
    // `404 page not found`). Kept anyway: it is exactly what the .NET reference does with a
    // non-ambiguous non-2xx, and treating every unparseable error as maybe-sent would hold a
    // reservation for 180s every time a proxy hiccups. The honest summary is that this branch is a
    // judgement call, not a certainty — which is worth knowing before someone widens it.
    const failErr = await settle({ status: 'failed', note: `Withdrawal refused by the wallet service: ${text.slice(0, 300)}` })
    // A lost write here is the harmless direction: the row stays 'pending', so it keeps reserving for
    // the settle window and then lapses. The user waits; nothing is mis-stated.
    if (failErr) console.error('withdraw: could not mark claim failed', claimId, failErr)
    return NextResponse.json({ error: `Transfer failed: ${text}` }, { status: 500 })
  }

  const transfer = await transferRes.json()

  // Confirming-aware — the PAYOUT convention, now applied here too: record the hash and LEAVE the row
  // 'pending'. The Go wallet service's PendingTXChecker selects status='pending' rows that carry a hash,
  // asks the chain for the outcome, and only then stamps 'completed' + confirmed_at once the transfer is
  // buried cfg.Tron.Confirmations (19) deep — or 'failed' if it reverted. So the user is told
  // "confirming", not "sent", until the chain has actually made the transfer irreversible.
  //
  // This closes two things at once: telling the user a withdrawal succeeded before finality, AND the
  // latent bug the old book-on-broadcast note admitted — a reverted withdrawal stranded at 'completed'
  // with a balance_after that never happened. A revert now lands the row at 'failed', which frees the
  // reservation (in_flight excludes 'failed') so the coin the user still holds becomes available again.
  // It does NOT reopen #11: the reservation is released by TIME (the 180s settle window), and the ~57s
  // confirmation resolves comfortably inside it.
  //
  // Only the hash is written here — never the status — because 'pending' is already the row's state from
  // claim_withdrawal, and the reconciler owns every transition out of it.
  const settleErr = await settle({ tx_hash: transfer.tx_hash })
  if (settleErr) {
    // The coin HAS moved and the ledger has no hash for it. This is the one settle failure that cannot
    // be shrugged off: the row stays 'pending' with a NULL tx_hash, and a hashless pending row is
    // exactly what the reconciler skips — so nothing downstream will ever finalize it. The hash is in
    // this response and in the alert, and only a human can reunite them.
    console.error('withdraw: TRANSFER SENT BUT HASH NOT RECORDED', claimId, transfer.tx_hash, settleErr)
    await supabaseAdmin.from('admin_alerts').insert({
      level: 'crit',
      category: 'withdrawal',
      source: 'webapp',
      title: '⛔ Withdrawal sent but not recorded',
      detail: `${amount} ${symbol} left ${wallet.deposit_address} for ${to_address} as tx ${transfer.tx_hash}, but the hash could not be written to the ledger row (${claimId}) (${settleErr}). It is still 'pending' with no hash, so the reconciler cannot pick it up. Attach the hash to that row by hand.`,
      dedup_key: `withdrawal_unrecorded_${claimId}`,
      data: { claim_id: claimId, user_id: user.id, tx_hash: transfer.tx_hash, amount_smallest: amountSmallest, to_address, network: net.dbValue },
    })
  }

  // ── network fee (the SENDER's native delta minus the amount sent = the on-chain burn) ──
  let feeNative: number | null = null
  await new Promise(r => setTimeout(r, 2000))
  const balAfterRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance?network=${encodeURIComponent(net.dbValue)}`,
    { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': user.id } }
  )
  if (balAfterRes.ok) {
    const balAfter = await balAfterRes.json()
    const nativeAfter: number = balAfter.native_balance ?? balAfter.trx_balance ?? 0
    const fee = nativeBefore - nativeAfter - amount // the amount itself left the wallet too — subtract it
    if (fee > 0.01 && fee < 50) {
      feeNative = fee
      await supabaseAdmin.from('transactions').insert({
        user_id: user.id,
        wallet_id: wallet.id,
        type: 'network_fee',
        status: 'completed',
        amount: Math.round(fee * scale),
        currency: symbol,
        network: net.dbValue,
        from_address: wallet.deposit_address,
        to_address: 'network',
        tx_hash: transfer.tx_hash + '_fee',
        note: `⚡ Network fee: ${fee.toFixed(4)} ${symbol} — withdrawal`,
        confirmed_at: new Date().toISOString(),
      })
    }
  }

  // ── Notification ──
  // "Submitted", not "Sent": the transfer is broadcast but not yet confirmed. The reconciler finalizes
  // the row ~a minute from now; this is the immediate acknowledgement, and the transactions list shows
  // the final status (Completed / Failed) once it settles.
  void supabaseAdmin.from('notifications').insert({
    user_id: user.id,
    type: 'withdrawal',
    title: '↑ Withdrawal Submitted',
    body: `${amount.toFixed(2)} ${symbol} to ${to_address.slice(0, 8)}...${to_address.slice(-6)} — confirming on-chain`,
    data: { asset: symbol, amount, to_address, tx_hash: transfer.tx_hash },
  })

  return NextResponse.json({
    // Not 'success': the transfer is broadcast and confirming, not settled. The receipt shows a Pending
    // state with the hash + explorer link; the row finalizes (completed/failed) via the reconciler.
    pending: true,
    note: `Your ${symbol} is on its way — confirming on-chain, usually about a minute.`,
    tx_hash: transfer.tx_hash,
    asset: symbol,
    amount,
    to_address,
    from_address: wallet.deposit_address,
    fee_trx: feeNative,
    network: net.code, // 'nile' | 'mainnet' — lets the receipt link to the right explorer
  })
}
