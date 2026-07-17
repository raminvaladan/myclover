import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { walletInternalKey } from '@/lib/internal-key'
import { getActiveNetwork } from '@/lib/admin/network'

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

/**
 * What a withdrawal will actually cost the user in network fee.
 *
 * The review step used to print a hardcoded `≈ 1.5 TRX`. It is never 1.5. Measured on Nile across three
 * real transfers, the answer is 0, 0.268 or 1.1 TRX, and which one depends on two facts only the chain
 * knows — whether the sender has bandwidth left, and whether the recipient already exists. See
 * crypto-wallet-service/pkg/tron/fee.go for the measurements.
 *
 * The caller's own wallet is the sender: the address is NOT taken from the request. Letting a caller ask
 * "what would it cost to send from <someone else's address>?" would turn a fee quote into a free probe of
 * anyone's bandwidth, and each call buys an upstream round trip on the key-holding service. `to` is the
 * user's own input and is validated downstream by the same rule the transfer itself applies (#19).
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const to = req.nextUrl.searchParams.get('to')?.trim()
  if (!to) return NextResponse.json({ error: 'to is required' }, { status: 400 })

  const net = await getActiveNetwork()

  // The sender is whoever is asking — read from their own wallet row, never from the query.
  const { data: wallet } = await supabase
    .from('wallets')
    .select('deposit_address')
    .eq('user_id', user.id)
    .eq('network', net.dbValue)
    .maybeSingle()

  if (!wallet?.deposit_address) {
    return NextResponse.json({ error: 'No wallet on this network' }, { status: 404 })
  }

  try {
    const qs = new URLSearchParams({ from: wallet.deposit_address, to, network: net.dbValue })
    const res = await fetch(`${WALLET_SERVICE}/api/v1/transfer/estimate-fee?${qs}`, {
      headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': user.id },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      // We could not ask, so we do not know. Say so plainly and let the dialog show its conservative
      // ceiling instead — a quote we cannot stand behind is worse than admitting we have none.
      return NextResponse.json({ error: 'estimate unavailable' }, { status: 503 })
    }
    return NextResponse.json(await res.json())
  } catch {
    return NextResponse.json({ error: 'estimate unavailable' }, { status: 503 })
  }
}
