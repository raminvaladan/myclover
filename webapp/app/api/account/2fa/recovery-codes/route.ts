import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { generateRecoveryCodes, hashRecoveryCode } from '@/lib/mfa'

export const dynamic = 'force-dynamic'

/**
 * MY CLOVER — the signed-in user's 2FA recovery codes.
 *
 * GET  → how many unused codes remain (for the profile UI).
 * POST → (re)generate a fresh set of 10 codes, invalidating any previous set,
 *        and return the raw codes ONCE. Requires AAL2 (the caller must have a
 *        just-verified TOTP factor in this session) so a stolen AAL1 session
 *        can't mint or read recovery codes.
 *
 * Hashes are written with the service-role client because mfa_recovery_codes
 * has RLS on with no policies — no direct anon/authenticated access.
 */

export async function GET() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const admin = createAdminClient()
  const { count } = await admin
    .from('mfa_recovery_codes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .is('used_at', null)

  return NextResponse.json({ remaining: count ?? 0 })
}

export async function POST() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  // Only a fully MFA-verified session may (re)generate codes.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  if (aal?.currentLevel !== 'aal2') {
    return NextResponse.json({ error: 'Two-factor verification required' }, { status: 403 })
  }

  const codes = generateRecoveryCodes(10)
  const admin = createAdminClient()

  // Replace the whole set: drop old codes, insert fresh hashes.
  await admin.from('mfa_recovery_codes').delete().eq('user_id', user.id)
  const rows = codes.map((c) => ({ user_id: user.id, code_hash: hashRecoveryCode(c) }))
  const { error } = await admin.from('mfa_recovery_codes').insert(rows)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Raw codes are returned exactly once; only hashes are persisted.
  return NextResponse.json({ codes })
}

// DELETE → drop the caller's recovery codes (used when 2FA is turned off).
export async function DELETE() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const admin = createAdminClient()
  await admin.from('mfa_recovery_codes').delete().eq('user_id', user.id)
  return NextResponse.json({ ok: true })
}
