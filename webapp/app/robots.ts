import type { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/site'

// Generates /robots.txt (Next file convention). Everything public is crawlable;
// the authed app, admin, raw API, and account-flow routes are disallowed — they
// are noindex anyway and only waste crawl budget. Login/register are deliberately
// NOT disallowed (they're doorways to content and link inward) — instead they
// carry `robots: { index: false }` via the (auth) layout, so Google may crawl
// through them without indexing them.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/dashboard',
        '/admin',
        '/api/',
        '/onboarding',
        '/suspended',
        '/messages',
        '/transactions',
        '/create',
        '/creator',
        '/support',
        '/lottie-preview',
        '/reset-password',
        '/forgot-password',
        '/auth/', // OAuth callback etc. — not a page
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  }
}
