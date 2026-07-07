import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { getActiveNetwork } from '@/lib/admin/network'
import { isValidAddress, type AddressFormat } from '@/lib/chains'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
const WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
const MIN_WITHDRAWAL = 1
const FEE_BUFFER_NATIVE = 2 // keep this much native aside for the transfer's own on-chain fee

// Native-coin-only withdrawal: the user sends the chain's NATIVE coin to an external address. A native
// transfer pays its own gas from the same balance, so there is no second (gas) asset to hold — the user
// just keeps a small buffer for the burn. The destination is validated against the chain's address format.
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

  // ── admin controls: account status / withdrawal lock (frozen hold checked below) ──
  const { data: acct } = await supabaseAdmin
    .from('users').select('status, withdrawal_disabled, frozen_amount')
    .eq('id', user.id).single()
  if (acct?.status === 'banned' || acct?.status === 'suspended')
    return NextResponse.json({ error: 'Withdrawals are disabled on this account. Please contact support.' }, { status: 403 })
  if (acct?.withdrawal_disabled)
    return NextResponse.json({ error: 'Withdrawals are temporarily disabled on your account.' }, { status: 403 })

  const balRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance?network=${encodeURIComponent(net.dbValue)}`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
  )
  if (!balRes.ok)
    return NextResponse.json({ error: 'Failed to check balance' }, { status: 500 })

  const balance = await balRes.json()
  const nativeBefore: number = balance.native_balance ?? balance.trx_balance ?? 0

  // frozen hold: admin can lock part of the balance (stored in native smallest units); only the rest, minus
  // a small buffer for the on-chain fee, is withdrawable.
  const frozenNative = Number(acct?.frozen_amount || 0) / scale
  const available = Math.max(0, nativeBefore - frozenNative - FEE_BUFFER_NATIVE)
  if (available < amount)
    return NextResponse.json({
      error: frozenNative > 0
        ? `Insufficient available ${symbol} — ${frozenNative.toFixed(2)} ${symbol} is frozen. You can withdraw up to ${available.toFixed(2)} ${symbol} (keep ~${FEE_BUFFER_NATIVE} ${symbol} for the network fee).`
        : `Insufficient ${symbol}. Keep ~${FEE_BUFFER_NATIVE} ${symbol} for the network fee — you have ${nativeBefore.toFixed(2)}`
    }, { status: 400 })

  // ── on-chain native transfer ──
  const amountSmallest = Math.round(amount * scale)
  const transferRes = await fetch(`${WALLET_SERVICE}/api/v1/transfer/trx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': WALLET_KEY },
    body: JSON.stringify({
      from_wallet_id: wallet.id,
      from_wallet_address: wallet.deposit_address,
      to_address,
      amount_smallest: String(amountSmallest),
      network: net.dbValue,
    }),
  })

  if (!transferRes.ok) {
    const err = await transferRes.text()
    return NextResponse.json({ error: `Transfer failed: ${err}` }, { status: 500 })
  }

  const transfer = await transferRes.json()
  const balanceBeforeSmallest = Math.round(nativeBefore * scale)

  await supabaseAdmin.from('transactions').insert({
    user_id: user.id,
    wallet_id: wallet.id,
    type: 'withdrawal',
    status: 'completed',
    amount: amountSmallest,
    currency: symbol,
    network: net.dbValue,
    from_address: wallet.deposit_address,
    to_address,
    tx_hash: transfer.tx_hash,
    balance_before: balanceBeforeSmallest,
    balance_after: balanceBeforeSmallest - amountSmallest,
    note: `Withdrawal to ${to_address.slice(0, 10)}...${to_address.slice(-6)}`,
    confirmed_at: new Date().toISOString(),
  })

  // ── network fee (the SENDER's native delta minus the amount sent = the on-chain burn) ──
  let feeNative: number | null = null
  await new Promise(r => setTimeout(r, 2000))
  const balAfterRes = await fetch(
    `${WALLET_SERVICE}/api/v1/wallets/address/${wallet.deposit_address}/balance?network=${encodeURIComponent(net.dbValue)}`,
    { headers: { 'X-Internal-Key': WALLET_KEY, 'X-User-ID': user.id } }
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
  void supabaseAdmin.from('notifications').insert({
    user_id: user.id,
    type: 'withdrawal',
    title: '↑ Withdrawal Sent',
    body: `${amount.toFixed(2)} ${symbol} sent to ${to_address.slice(0, 8)}...${to_address.slice(-6)}`,
    data: { asset: symbol, amount, to_address, tx_hash: transfer.tx_hash },
  })

  return NextResponse.json({
    success: true,
    tx_hash: transfer.tx_hash,
    asset: symbol,
    amount,
    to_address,
    from_address: wallet.deposit_address,
    fee_trx: feeNative,
    network: net.code, // 'nile' | 'mainnet' — lets the receipt link to the right explorer
  })
}
