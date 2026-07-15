import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// OAuth (Google) redirect target. The provider sends the user back here with a
// short-lived `code`; we exchange it for a Supabase session (the PKCE verifier
// lives in a cookie set by the browser client, so this server route can read it)
// and set the session cookies, then bounce to the app.
//
// This path is neither in `protectedRoutes` nor `authRoutes` in proxy.ts, so the
// middleware ignores it — the exchange runs before any auth gate applies.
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
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(`${base}${next}`)
  }

  return fail()
}
