import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { getUserSessions } from '@/lib/admin/sessions'

export const dynamic = 'force-dynamic'

/**
 * MY CLOVER — the signed-in user's own login sessions / devices.
 *
 * GET    → the caller's devices (browser · OS, approximate city/country, IP,
 *          last active) reusing the same enrichment as the admin panel, plus
 *          `currentSessionId` (decoded from the caller's JWT) so the UI can
 *          badge the device they're on right now.
 * DELETE → ends ONE of the caller's own sessions. Ownership is enforced inside
 *          the terminate_my_session() DB function via auth.uid(); a forged id
 *          for someone else's session deletes nothing.
 */

// The Supabase access token is a JWT whose payload carries the `session_id`
// claim. Display-only (badging the current device), so a best-effort decode is
// fine — auth itself is gated by getUser() above.
function sessionIdFromJwt(accessToken: string | undefined | null): string | null {
  if (!accessToken) return null
  try {
    const payload = accessToken.split('.')[1]
    if (!payload) return null
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof json.session_id === 'string' ? json.session_id : null
  } catch {
    return null
  }
}

export async function GET() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const { data: { session } } = await supabase.auth.getSession()
  const currentSessionId = sessionIdFromJwt(session?.access_token)

  const sessions = await getUserSessions(user.id)
  return NextResponse.json({ sessions, currentSessionId })
}

export async function DELETE(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const sessionId = new URL(req.url).searchParams.get('id')
  if (!sessionId) return NextResponse.json({ error: 'Missing session id' }, { status: 400 })

  // terminate_my_session() self-scopes to auth.uid(); returns false if the id
  // wasn't the caller's (already gone, or never theirs).
  const { data, error } = await supabase.rpc('terminate_my_session', { p_session: sessionId })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (data === false) return NextResponse.json({ error: 'Session not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
