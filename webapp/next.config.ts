import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** Origin ("https://host:port") of a URL, or null when unset/unparseable. */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

// Derived from the same env the browser clients are built against, so the policy
// cannot drift from what the app actually talks to. In production
// NEXT_PUBLIC_API_URL is https://myclover.win — same-origin, so 'self' already
// covers it; locally it is http://localhost:5080, which it does not.
const supabaseOrigin = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
const supabaseSocket = supabaseOrigin?.replace(/^http/, "ws") ?? null;
const apiOrigin = originOf(process.env.NEXT_PUBLIC_API_URL);

// Self-hosted umami analytics (SEO Phase 4). The tracker script loads from this origin
// (script-src) and beacons page views to it (connect-src). Kept as a constant — it is a
// fixed production subdomain (stats.myclover.win), same posture as lib/site.ts SITE_URL.
const umamiOrigin = originOf(process.env.NEXT_PUBLIC_UMAMI_SRC) ?? "https://stats.myclover.win";

const directive = (...parts: (string | null)[]) => parts.filter(Boolean).join(" ");

// ENFORCING as of 2026-09-03 (was Report-Only). Row 5 of the hoshdar.ir assessment
// counts a report-only policy as no policy at all, which is fair: it reports and
// blocks nothing. Enforced, the directives that actually earn their keep here are
// connect-src and form-action — on a platform that moves money, they are what stops
// an injected script from posting a session or a withdrawal form to an attacker origin.
// Three choices here are load-bearing and should not be "tightened" without doing
// the work they stand for:
//   script-src 'unsafe-inline' — Next inlines its hydration bootstrap, and the
//     receipt print popup (components/wallet/ReceiptModal.tsx) writes an inline
//     <script> into an about:blank window that inherits this policy. Removing it
//     needs a per-request nonce from proxy.ts, which forces every page dynamic.
//   style-src 'unsafe-inline' — the UI styles through React style={{…}} attrs
//     throughout, which CSP counts as inline styles.
//   'unsafe-eval' — PRESENT, and only because enforcing forced the question the
//     Report-Only era could leave open. lottie-web compiles Lottie expressions with
//     new Function() (build/player/lottie.js:14422). A count of public/lottie on
//     2026-09-03 says 11 of 109 files carry expressions, clover_404.json among them,
//     so enforcing without eval would have broken visible motion on the 404 page
//     itself. Enforced-with-eval still blocks every foreign script origin, every
//     foreign connect-src (the exfiltration path that matters on a money platform),
//     form-action hijacking and base-uri injection — none of which Report-Only
//     blocked at all. Dropping eval is still the goal and still costs the same work:
//     re-export those 11 without expressions, then switch to the lottie_light build.
const contentSecurityPolicy = [
  `default-src 'self'`,
  `base-uri 'self'`,
  `object-src 'none'`,
  `frame-ancestors 'none'`,
  `form-action 'self'`,
  directive(`script-src 'self' 'unsafe-inline' 'unsafe-eval'`, umamiOrigin),
  `style-src 'self' 'unsafe-inline'`,
  `font-src 'self' data:`,
  directive(`img-src 'self' data: blob:`, supabaseOrigin),
  `media-src 'self' data: blob:`,
  `worker-src 'self' blob:`,
  directive(`connect-src 'self'`, supabaseOrigin, supabaseSocket, apiOrigin, umamiOrigin),
  `manifest-src 'self'`,
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // Strict-Transport-Security is NOT set here — nginx sets it (conf.d/security-headers.conf).
  // This used to read "Cloudflare owns HSTS for myclover.win". It did not: a live check of
  // https://myclover.win on 2026-09-03 came back with no Strict-Transport-Security header
  // at all, so the header nobody set was the header nobody owned. The origin owns it now.
];

const nextConfig: NextConfig = {
  // Allow building/serving from an alternate dist dir (e.g. NEXT_DIST_DIR=.next-landing3d)
  // so a preview build can run side-by-side without touching the live `.next` that the
  // pm2-managed `next start` on :3001 is serving. Defaults to `.next` (unchanged).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Was serving `X-Powered-By: Next.js` — free version disclosure.
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  experimental: {
    serverActions: {
      // The admin "Upload avatar" action sends the image via a Server Action (FormData).
      // Next's default Server Action body limit is 1 MB, but the avatar modal allows up to
      // 2 MB — raise the ceiling (with multipart headroom) so 2 MB images aren't rejected (413).
      bodySizeLimit: "4mb",
    },
  },
};

export default withNextIntl(nextConfig);
