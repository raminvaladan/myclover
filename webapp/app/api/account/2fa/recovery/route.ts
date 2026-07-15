import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { hashRecoveryCode } from '@/lib/mfa'

export const dynamic = 'force-dynamic'

/**
 * MY CLOVER — consume a 2FA recovery code (the "I lost my authenticator" path).
 *
 * POST { code } → if the code matches an unused recovery code for the caller,
 * consume it and RESET 2FA: delete every TOTP factor for the user (admin API)
 * and clear their remaining codes. The caller's AAL1 session then becomes
 * sufficient (no verified factor left), so the client finishes login and the
 * user is prompted to re-enroll.
 *
 * Runs at AAL1 by design — the whole point is that the user can't reach AAL2
 * (no authenticator). The recovery code itself is the second factor here, and
 * an attacker would need both the AAL1 session AND a valid one-time code.
 */
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let body: { code?: string }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const code = (body.code ?? '').trim()
  if (!code) return NextResponse.json({ error: 'Missing code' }, { status: 400 })

  const admin = createAdminClient()
  const hash = hashRecoveryCode(code)

  // Match an unused code belonging to this user.
  const { data: match } = await admin
    .from('mfa_recovery_codes')
    .select('id')
    .eq('user_id', user.id)
    .eq('code_hash', hash)
    .is('used_at', null)
    .maybeSingle()

  if (!match) return NextResponse.json({ error: 'Invalid code' }, { status: 400 })

  // Burn this code first (single use).
  await admin.from('mfa_recovery_codes').update({ used_at: new Date().toISOString() }).eq('id', match.id)

  // Reset 2FA: remove every TOTP factor so the AAL1 session is now enough.
  const { data: factorsList } = await admin.auth.admin.mfa.listFactors({ userId: user.id })
  for (const f of factorsList?.factors ?? []) {
    await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: user.id })
  }

  // 2FA is off now — drop any leftover codes so none linger.
  await admin.from('mfa_recovery_codes').delete().eq('user_id', user.id)

  return NextResponse.json({ ok: true, reset: true })
}
