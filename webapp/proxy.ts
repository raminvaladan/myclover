import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Renamed from `middleware.ts`/`middleware()` to the Next.js 16 `proxy` convention
// (the old name is deprecated — see https://nextjs.org/docs/messages/middleware-to-proxy).
// Behaviour is identical; only the file + function name changed.

const protectedRoutes = ['/dashboard', '/wallet', '/lotteries', '/creator', '/create', '/messages', '/admin']
const authRoutes = ['/login', '/register']

// Read the `aal` claim (aal1 | aal2) straight from the access-token JWT — no
// network call. Used to tell whether a session still owes a second factor.
function aalFromJwt(accessToken: string | undefined | null): string | null {
  if (!accessToken) return null
  try {
    const payload = accessToken.split('.')[1]
    if (!payload) return null
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof json.aal === 'string' ? json.aal : null
  } catch {
    return null
  }
}

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })
  const { pathname } = request.nextUrl

  const isProtected = protectedRoutes.some(r => pathname.startsWith(r))
  const isAuthRoute = authRoutes.some(r => pathname.startsWith(r))

  // اگه route نه protected هست نه auth، نیازی به Supabase call نیست
  if (!isProtected && !isAuthRoute) {
    return supabaseResponse
  }

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll()
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value)
            )
            supabaseResponse = NextResponse.next({ request })
            cookiesToSet.forEach(({ name, value, options }) =>
              supabaseResponse.cookies.set(name, value, options)
            )
          },
        },
      }
    )

    const { data: { user } } = await supabase.auth.getUser()

    if (isProtected && !user) {
      return NextResponse.redirect(new URL('/login', request.url))
    }

    // Does this session still owe a second factor? True when the account has a
    // verified TOTP factor (from getUser, no extra call) but the token is still
    // at aal1 (from the JWT). Kept exact so we never redirect-loop a user who
    // has no 2FA.
    let mfaPending = false
    if (user) {
      const hasVerifiedTotp = (user.factors ?? []).some(
        (f) => f.status === 'verified' && f.factor_type === 'totp'
      )
      if (hasVerifiedTotp) {
        const { data: { session } } = await supabase.auth.getSession()
        mfaPending = aalFromJwt(session?.access_token) !== 'aal2'
      }
    }

    if (isProtected && user) {
      // Banned accounts are blocked from the whole app (own-row read allowed by RLS).
      const { data: me } = await supabase.from('users').select('status').eq('id', user.id).single()
      if (me?.status === 'banned') {
        return NextResponse.redirect(new URL('/suspended', request.url))
      }
      // 2FA enabled but not yet satisfied this session → finish it on /login.
      if (mfaPending) {
        return NextResponse.redirect(new URL('/login', request.url))
      }
    }

    // Only bounce away from the auth pages once the session is FULLY resolved —
    // a user mid-2FA must be allowed to stay on /login to enter their code.
    if (isAuthRoute && user && !mfaPending) {
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
  } catch {
    // اگه Supabase call fail شد (network error, timeout)
    // بررسی cookie — اگه session cookie نبود redirect به login
    if (isProtected) {
      const hasSession = request.cookies.getAll()
        .some(c => c.name.includes('auth-token') || c.name.includes('sb-'))
      if (!hasSession) {
        return NextResponse.redirect(new URL('/login', request.url))
      }
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
