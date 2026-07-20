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

// Report-Only for now; the plan to enforce is in docs/security-phases-post-p0.md.
// Three choices here are load-bearing and should not be "tightened" without doing
// the work they stand for:
//   script-src 'unsafe-inline' — Next inlines its hydration bootstrap, and the
//     receipt print popup (components/wallet/ReceiptModal.tsx) writes an inline
//     <script> into an about:blank window that inherits this policy. Removing it
//     needs a per-request nonce from proxy.ts, which forces every page dynamic.
//   style-src 'unsafe-inline' — the UI styles through React style={{…}} attrs
//     throughout, which CSP counts as inline styles.
//   'unsafe-eval' is deliberately ABSENT even though we know it will report:
//     lottie-web compiles Lottie expressions with eval() (its
//     build/player/lottie.js:14422) and 11 files under public/lottie use them.
//     Whether to allow eval or re-export those 11 and drop to the light build is
//     the open question to settle before enforcing — not something to bake in now.
const contentSecurityPolicy = [
  `default-src 'self'`,
  `base-uri 'self'`,
  `object-src 'none'`,
  `frame-ancestors 'none'`,
  `form-action 'self'`,
  directive(`script-src 'self' 'unsafe-inline'`, umamiOrigin),
  `style-src 'self' 'unsafe-inline'`,
  `font-src 'self' data:`,
  directive(`img-src 'self' data: blob:`, supabaseOrigin),
  `media-src 'self' data: blob:`,
  `worker-src 'self' blob:`,
  directive(`connect-src 'self'`, supabaseOrigin, supabaseSocket, apiOrigin, umamiOrigin),
  `manifest-src 'self'`,
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // Strict-Transport-Security is deliberately NOT set here: Cloudflare owns HSTS
  // for myclover.win. One owner, so the two can never disagree.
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
