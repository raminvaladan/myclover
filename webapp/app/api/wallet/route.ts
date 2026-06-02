import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function POST(_req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // چک کن wallet قبلاً هست
  const { data: existing } = await supabase
    .from('wallets')
    .select('id, deposit_address, network')
    .eq('user_id', user.id)
    .eq('is_active', true)
    .maybeSingle()

  if (existing) return NextResponse.json(existing)

  // از Go wallet service بساز
  const walletUrl = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  try {
    const res = await fetch(`${walletUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-User-ID': user.id,
        'X-Internal-Key': process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026',
      },
      body: JSON.stringify({ coin_type: 195 }),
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
