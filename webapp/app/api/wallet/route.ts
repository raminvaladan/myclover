import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { walletInternalKey } from '@/lib/internal-key'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Multi-chain: mint the user's wallet on a specific network (chains.code). When omitted the Go
  // service uses its bound network (TRON) — back-compatible with the pre-multichain single wallet.
  const body = await req.json().catch(() => ({}))
  const network = typeof body?.network === 'string' && body.network.trim() ? body.network.trim() : null

  // Idempotent: return the existing wallet on this (user, network) if present. The Go handler has
  // no ON CONFLICT, so pre-checking here avoids hitting the wallets (user_id, network) unique index.
  let q = supabase
    .from('wallets')
    .select('id, deposit_address, network')
    .eq('user_id', user.id)
    .eq('is_active', true)
  if (network) q = q.eq('network', network)
  const { data: existing } = await q.maybeSingle()

  if (existing) return NextResponse.json(existing)

  // از Go wallet service بساز (adapter routes by network; coin_type is TRON-legacy and ignored by
  // the EVM/Solana adapters, which derive with their own coin type 60 / 501).
  const walletUrl = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  try {
    const res = await fetch(`${walletUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-User-ID': user.id,
        'X-Internal-Key': walletInternalKey(),
      },
      body: JSON.stringify({ coin_type: 195, network: network ?? '' }),
    })

    if (!res.ok) {
      const errText = await res.text()
      return NextResponse.json({ error: errText }, { status: 500 })
    }

    const wallet = await res.json()
    return NextResponse.json(wallet)
  } catch (e: unknown) {
    const err = e as Error
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
