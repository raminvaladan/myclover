import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

// OAuth (Google) redirect target. The provider sends the user back here with a
// short-lived `code`; we exchange it for a Supabase session (the PKCE verifier
// lives in a cookie set by the browser client, so this server route can read it)
// and set the session cookies, then bounce to the app.
//
// This path is neither in `protectedRoutes` nor `authRoutes` in proxy.ts, so the
// middleware ignores it — the exchange runs before any auth gate applies.

// The Supabase access token is a JWT whose payload carries the `session_id`
// claim (same decode as /api/account/sessions). Best-effort, display-only.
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

// Real client IP behind Cloudflare/nginx: X-Real-IP is set from $remote_addr and
// can't be forged (see proxy.ts for the full reasoning); fall back to the last
// X-Forwarded-For hop, which nginx appends.
function clientIp(request: Request): string | null {
  const real = request.headers.get('x-real-ip')?.trim()
  if (real) return real
  const last = request.headers.get('x-forwarded-for')?.split(',').pop()?.trim()
  return last || null
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const providerError = searchParams.get('error')

  // Where to land after a successful sign-in. Only same-origin relative paths are
  // honoured, so a crafted `next` can't turn this into an open redirect.
  const rawNext = searchParams.get('next') || '/dashboard'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

  // Behind Cloudflare/nginx (production) the request origin is the internal one;
  // honour the forwarded host so the redirect stays on the public domain.
  const forwardedHost = request.headers.get('x-forwarded-host')
  const isLocal = process.env.NODE_ENV === 'development'
  const base = isLocal || !forwardedHost ? origin : `https://${forwardedHost}`

  const fail = () => NextResponse.redirect(`${base}/login?oauth_error=1`)

  // User denied consent, or Google returned an error.
  if (providerError) return fail()

  if (code) {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      // The session was just minted HERE, on the server, so Supabase stamped this
      // box's IP + a "node" user-agent onto auth.sessions — which shows up as a
      // bogus "Server session" (in the OVH box's country) in the device list, for
      // both the account page and the admin panel. This request, though, is the
      // browser's redirect back from Google and carries the user's real
      // User-Agent + client IP, so correct the row to the actual device.
      // Strictly best-effort: a telemetry fix must never block a valid sign-in.
      try {
        const sessionId = sessionIdFromJwt(data.session?.access_token)
        const uid = data.session?.user?.id
        if (sessionId && uid && process.env.SUPABASE_SERVICE_ROLE_KEY) {
          await createAdminClient().rpc('set_session_client_info', {
            p_session: sessionId,
            p_user: uid,
            p_ip: clientIp(request),
            p_ua: request.headers.get('user-agent'),
          })
        }
      } catch {
        // ignore — the sign-in already succeeded; only the device label is affected
      }
      return NextResponse.redirect(`${base}${next}`)
    }
  }

  return fail()
}
