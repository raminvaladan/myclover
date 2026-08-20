import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import createIntlMiddleware from 'next-intl/middleware'
import { routing } from './i18n/routing'
import { isEnabled } from './i18n/config'

// Renamed from `middleware.ts`/`middleware()` to the Next.js 16 `proxy` convention
// (the old name is deprecated — see https://nextjs.org/docs/messages/middleware-to-proxy).
// Behaviour is identical; only the file + function name changed.

// ⚠️ `/play`, NOT `/games`, and the distinction is load-bearing — **and as of Games Phase 8 the trap
// this warns about is ARMED**: '/games' is now in `localizedRoutes` below. `isLocalizedPublicPath`
// matches on PREFIX and this function RETURNS on a match, before any of the auth logic runs, so an
// authed route added at `/games/…` would be swallowed by the intl middleware and served with no guard
// at all — a live match reachable logged out. The authed table is `/play/backgammon` and must stay
// there. The codebase already solved this once: public `/lottery/[id]` is localized, the authed area
// is `/lotteries`, deliberately not a shared prefix. Same shape here. Neither prefix contains the
// other, and `/admin/games` is under `/admin`, which does not start with `/games` either.
// ⚠️ This list is a UX gate, NOT the security boundary — every page and API behind it also proves the
// session itself (`/api/fulfilments` answers 401 with no session whatever this list says). What being
// in it buys is that a logged-out visitor is sent to /login instead of being served a dashboard shell
// that then fails to load anything.
// 🩸 `/fulfilments` (marketplace M3) was missing at first and the deploy probe caught it: the page
// returned 200 to an unauthenticated request. No data leaked — the API refused — but it rendered a
// broken shell.
// 🩸 `/my-auctions` (marketplace A5) is the saved-searches + watchlist page, and its NAME is the
// point: it deliberately does NOT live under '/auctions', which is in `localizedRoutes` below and is
// matched by prefix BEFORE any auth logic runs. An authed page there would be served with no guard.
// The '/lottery' (public) vs '/lotteries' (authed) split is the same arrangement. Note that `/transactions` and `/support` are still absent for the same reason and were
// left alone: that is pre-existing, and a middleware with site-wide blast radius should not be edited
// beyond the page a feature phase actually added.
const protectedRoutes = ['/dashboard', '/wallet', '/lotteries', '/creator', '/create', '/messages', '/admin', '/onboarding', '/play', '/fulfilments', '/my-auctions']
const authRoutes = ['/login', '/register']

// ── SEO Phase 5: i18n URL routing for PUBLIC pages ───────────────────────────────────────
// next-intl's routing middleware, composed into this single proxy (Next allows only ONE middleware
// file). It runs ONLY for the localized public paths below — resolving the locale from the /{locale}
// prefix (or serving the default unprefixed under localePrefix:'as-needed') and rewriting to
// app/[locale]/…. The authed app is never in this set, so its guards further down run exactly as
// before, on a pathname that never carries a locale prefix.
const handleIntlRouting = createIntlMiddleware(routing)

// Public routes that have an app/[locale]/… variant. STATE the set (small and explicit). '/' (the
// landing) is matched explicitly in isLocalizedPublicPath. Phase 5a-1 shipped the top-level pages;
// 5a-2 adds the grouped ones (/lottery, /u, /become-creator). NOTE: /login and /register are
// deliberately NOT here — they are noindex doorways and stay cookie-based + unprefixed (a URL locale
// buys nothing there), so they keep falling through to the auth logic below.
// '/games' (Games Phase 8) is the PUBLIC marketing prefix — the hub and each game's landing page.
// It is safe here only because nothing authed lives under it; see the warning above `protectedRoutes`.
// '/tournaments' (Tournaments Phase 5) is the same shape: the PUBLIC live bracket pages. The authed
// tournament room is '/play/backgammon/tournaments', which is under '/play' — a protected prefix that
// does NOT start with '/tournaments', so neither list can swallow the other. Adding an authed route
// at '/tournaments/…' would serve it with no guard at all; put it under '/play' like its siblings.
// '/auction' + '/auctions' (marketplace A2) are the PUBLIC marketplace pages: the item page A2 ships,
// and the listing A3 will. Both are registered now so A3 does not have to edit a file with site-wide
// blast radius to add a page. ⚠️ They are safe here only while nothing authenticated lives under
// either prefix — `isLocalizedPublicPath` matches on PREFIX and returns before any auth logic runs, so
// an authed route added at '/auction/…' would be served with no guard at all. The seller's own
// tooling belongs under an authed prefix (the '/lottery' vs '/lotteries' arrangement), and a new
// (dashboard) page needs a `protectedRoutes` entry instead — the step '/fulfilments' missed, which is
// why it answered 200 to logged-out requests until a deploy probe found it.
// Note both are listed: neither string is a path-prefix of the other under this matcher
// ('/auctions' is not '/auction' and does not start with '/auction/'), so one entry would not cover
// both.
const localizedRoutes = ['/browse', '/terms', '/privacy', '/verify', '/lottery', '/u', '/become-creator', '/how-it-works', '/faq', '/games', '/tournaments', '/auction', '/auctions']

// Strip a leading /{locale} — only for a KNOWN enabled locale — so both the localized-route test and
// the auth/ratelimit matching see the real path. '/fa/browse' → '/browse', '/de' → '/', and anything
// without a locale prefix (e.g. '/dashboard', '/de-invalid') is returned unchanged.
function stripLocalePrefix(pathname: string): string {
  const first = pathname.split('/')[1]
  if (isEnabled(first)) {
    const rest = pathname.slice(first.length + 1)
    return rest === '' ? '/' : rest
  }
  return pathname
}

// Is this (possibly /{locale}-prefixed) request one of the localized public routes?
function isLocalizedPublicPath(pathname: string): boolean {
  const p = stripLocalePrefix(pathname)
  if (p === '/') return true
  return localizedRoutes.some((r) => p === r || p.startsWith(r + '/'))
}

// ── Rate limiting for the :3001 tier (Phase 3) ──────────────────────────────────────────
// The ASP.NET RateLimiter shipped earlier guards the .NET API. It has never covered these routes,
// which are a different process on a different port — so every Next.js route handler, including the
// unauthenticated ones that reach the wallet service, has been answering as fast as it is asked.
//
// Scope + honesty about what this is:
//   * PER INSTANCE, in memory. The box runs 4 clover-web forks behind PM2 (`pm2 list`), so the real
//     ceiling is ~4× these numbers. That is a choice, not a limitation: proxy.ts runs in the NODE
//     runtime here (Next 16 defaults it; the build's functions-config-manifest says `nodejs`), Redis
//     is live on the box and REDIS_URL is set, so the same ioredis client lib/ttl-cache.ts already
//     uses would work — a shared counter is available whenever it is wanted. It is not taken because
//     the resource most in need of protection, this process's heap (#24), is itself per-instance, and
//     a per-instance bound fits it exactly; and because putting a network hop in front of every
//     request buys a new failure mode for a defence that is already the second line. The reservation
//     in claim_withdrawal is what closes #11, not this.
//   * /api only. Rate-limiting page navigation would punish ordinary browsing (and RSC payloads) for
//     no gain; the expensive, abusable surface is the route handlers.
//   * A best-effort speed bump in front of the real fixes, never a substitute for them. #11 is closed
//     by the reservation in claim_withdrawal, not by this.
type Bucket = { count: number; resetAt: number }
const buckets = new Map<string, Bucket>()

// Bound the limiter's OWN memory. A rate limiter keyed on a header the caller controls, storing one
// entry per distinct value forever, is precisely the bug #24 is about — it would be a fine joke to
// reintroduce it inside the thing meant to stop it.
const MAX_TRACKED = 5_000

const WINDOW_MS = 60_000
const LIMIT_DEFAULT = 120  // ordinary polling: a dashboard with a few tabs sits well under this
const LIMIT_WITHDRAW = 5   // the money path — a real person withdraws far less often than this

/**
 * The caller's IP, from the one header on this box that a caller cannot forge.
 *
 * ⚠️ NOT `x-forwarded-for[0]`, which is the obvious choice and is exactly wrong here. The origin's
 * nginx sets `X-Forwarded-For $proxy_add_x_forwarded_for`, and that expands to
 * `$http_x_forwarded_for, $remote_addr` — the client's OWN header with the real IP APPENDED, not
 * replacing it. So the leftmost entry is a string the attacker typed. Keying on it gives two bugs at
 * once, and the second is worse than no limiter at all:
 *
 *   1. a fresh XFF per request = a fresh bucket per request, so nothing is ever limited; and
 *   2. sending a VICTIM's IP in XFF fills the victim's bucket — six requests a minute and that user
 *      cannot withdraw. A rate limiter keyed on attacker-controlled input is a remote off-switch for
 *      anyone whose IP you can guess.
 *
 * `X-Real-IP` is set unconditionally from `$remote_addr` via proxy_set_header, which OVERWRITES
 * anything the client sent, so it cannot be forged. Cloudflare fronts the origin and nginx runs
 * `real_ip_header CF-Connecting-IP`, so `$remote_addr` is already the true client IP rather than
 * Cloudflare's — which also rules out `cf-connecting-ip` as the source here: nginx does not re-set
 * that one, so a caller reaching the origin directly could simply invent it.
 *
 * This repo had already made the same call in the other tier and written down why: Clover.Api's
 * `TrustForwardedFor` defaults to FALSE — "Enable ONLY behind a trusted reverse proxy / CDN
 * (otherwise a client can spoof the header to dodge per-IP limits)".
 *
 * A caller we cannot key shares one bucket rather than bypassing the limit: being unidentifiable must
 * not be the privileged case.
 */
function clientIp(request: NextRequest): string {
  const real = request.headers.get('x-real-ip')?.trim()
  if (real) return real
  // Fallback for a topology without X-Real-IP: the LAST XFF entry is the hop nginx itself appended,
  // i.e. the only one in that list the client did not write.
  const xff = request.headers.get('x-forwarded-for')
  const last = xff?.split(',').pop()?.trim()
  return last || 'unknown'
}

/**
 * Fixed-window counter. Returns null when the caller may proceed, or the seconds to wait.
 */
function rateLimit(key: string, limit: number): number | null {
  const now = Date.now()
  const b = buckets.get(key)

  if (b && now < b.resetAt) {
    b.count++
    return b.count > limit ? Math.max(1, Math.ceil((b.resetAt - now) / 1000)) : null
  }

  // delete-then-set, so a renewed window moves to the young end of the insertion order. Without the
  // delete, Map.set on an existing key keeps its ORIGINAL position, and the eviction below would pick
  // off the buckets of the most persistent callers first — resetting exactly the counts that matter.
  buckets.delete(key)
  buckets.set(key, { count: 1, resetAt: now + WINDOW_MS })

  // Evict oldest-first, and do at most ONE eviction per insert. Insertion order is also roughly
  // expiry order (every window is the same length), so the oldest entry is the one nearest death
  // anyway. The tempting version — sweep the whole map for dead windows first — is O(n) per request
  // at exactly the moment you are under load, and it frees nothing when all n windows are live: 5,000
  // tracked keys turn every subsequent request into a 5,000-step walk, in middleware, ahead of all
  // route work, for legitimate callers too. Bounded beats thorough here.
  if (buckets.size > MAX_TRACKED) {
    const oldest = buckets.keys().next()
    if (!oldest.done) buckets.delete(oldest.value)
  }
  return null
}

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

  // Cheapest possible gate, before any Supabase call or route work.
  if (pathname.startsWith('/api/')) {
    const ip = clientIp(request)
    const isWithdraw = pathname.startsWith('/api/withdraw')
    const retryAfter = rateLimit(`${isWithdraw ? 'w' : 'a'}:${ip}`, isWithdraw ? LIMIT_WITHDRAW : LIMIT_DEFAULT)
    if (retryAfter !== null) {
      // 429 + Retry-After, matching what the ASP.NET RateLimiter already returns on the .NET tier, so
      // a client sees one convention across both.
      return NextResponse.json(
        { error: 'Too many requests. Please slow down and try again shortly.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      )
    }
  }

  // ── SEO Phase 5: hand localized public routes to next-intl ─────────────────────────────
  // These pages are public (no auth guard), so once the /api rate-limit gate above has passed the intl
  // middleware fully owns them: it resolves the locale from the URL and rewrites to app/[locale]/….
  // (login/register are NOT in this set during 5a-1 — they still fall through to the auth logic below;
  //  5a-2 will localize them and compose the two paths.)
  if (isLocalizedPublicPath(pathname)) {
    return handleIntlRouting(request)
  }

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
      const { data: me } = await supabase.from('users').select('status, onboarded_at').eq('id', user.id).single()
      if (me?.status === 'banned') {
        return NextResponse.redirect(new URL('/suspended', request.url))
      }
      // 2FA enabled but not yet satisfied this session → finish it on /login.
      if (mfaPending) {
        return NextResponse.redirect(new URL('/login', request.url))
      }
      // OAuth (Google) signups arrive with no chosen username/name/country and
      // onboarded_at NULL — hold them on /onboarding until they complete it.
      // Guard on `=== null` (not falsy) so a failed/absent read never traps a
      // legitimate user in a redirect loop.
      if (me && me.onboarded_at === null && !pathname.startsWith('/onboarding')) {
        return NextResponse.redirect(new URL('/onboarding', request.url))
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
