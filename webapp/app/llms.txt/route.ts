import { SITE_URL } from '@/lib/site'

// Served at /llms.txt — a plain-text guide for LLM/AI crawlers (llmstxt.org). A route handler
// (not public/llms.txt) so SITE_URL stays the single source of the canonical origin. Content is
// static, so render it once at build (force-static) and let the CDN cache it. robots.ts allows
// the root, so this file is crawlable; only /api/ is disallowed.
export const dynamic = 'force-static'

const BODY = `# MY CLOVER

> Host Lotteries. Build Fortune. A crypto-native, creator-hosted lottery platform where verified creators launch transparent, provably-fair lotteries that settle on-chain in each network's native coin (TRX on TRON today).

MY CLOVER lets verified creators host lotteries and raffles whose entries and prizes settle on the blockchain — not a private database — as the source of truth. Ticket prices are set in USD and charged in the native coin at the live exchange rate at the moment of purchase. Every draw is provably fair: winners are computed from public seeds committed before entries close, combined with an on-chain TRON block-hash beacon that nobody can predict or control, so anyone can independently recompute the outcome.

## Key pages

- [Browse lotteries](${SITE_URL}/browse): Every public open and recently-completed lottery, each linking to its own detail page.
- [Verify a draw](${SITE_URL}/verify): Independently recompute any completed draw from its published seeds and the on-chain block beacon.
- [Become a creator](${SITE_URL}/become-creator): How to get verified and host lotteries.
- [Terms of Service](${SITE_URL}/terms)
- [Privacy Policy](${SITE_URL}/privacy)

## How it works

- Provably-fair draws: a secret server seed is committed (its SHA-256 hash published) before entries close. The final randomness combines that seed with a future TRON block hash chosen at seal time, so the result is fixed by data nobody can control. After the draw, both seeds are published and the winners can be recomputed by anyone.
- On-chain settlement: entries and prize payouts happen on-chain in the network's native coin. The blockchain — not a database — is the source of truth.
- Native-coin only: prizes settle in the chain's native coin (TRX on TRON). Ticket prices are quoted in USD and converted to the native coin at the live rate at purchase.

## Notes

- The public API under /api/ is disallowed for crawling (see ${SITE_URL}/robots.txt); the pages above are the canonical, crawlable surface.
- Sitemap: ${SITE_URL}/sitemap.xml
`

export function GET(): Response {
  return new Response(BODY, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}
