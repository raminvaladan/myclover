import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Renamed from `middleware.ts`/`middleware()` to the Next.js 16 `proxy` convention
// (the old name is deprecated — see https://nextjs.org/docs/messages/middleware-to-proxy).
// Behaviour is identical; only the file + function name changed.

const protectedRoutes = ['/dashboard', '/wallet', '/lotteries', '/creator', '/create', '/messages', '/pro', '/admin']
const authRoutes = ['/login', '/register']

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

    // Banned accounts are blocked from the whole app (own-row read allowed by RLS).
    if (isProtected && user) {
      const { data: me } = await supabase.from('users').select('status').eq('id', user.id).single()
      if (me?.status === 'banned') {
        return NextResponse.redirect(new URL('/suspended', request.url))
      }
    }

    if (isAuthRoute && user) {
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
