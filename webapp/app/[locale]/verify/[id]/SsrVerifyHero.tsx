import { getLocale } from 'next-intl/server'
import { SITE_URL } from '@/lib/site'
import type { VerifySnapshot } from '@/lib/seo/snapshots'
import { localePrefix } from '@/i18n/config'

/**
 * Server-rendered above-the-fold block for /verify/[id] — real HTML for crawlers (and first paint).
 * This route is top-level (no dashboard chrome), so the block carries its own minimal framing.
 * Hidden via `ssr-hydrated` once the client checker mounts.
 */
export default async function SsrVerifyHero({ snap }: { snap: VerifySnapshot }) {
  // Keep the crawlable "back to the lottery" link on the visitor's locale (SEO Phase 5a-2).
  const lp = localePrefix(await getLocale())

  return (
    <div className="ssr-hero" style={{ maxWidth: 720, margin: '0 auto', padding: '32px 20px' }}>
      <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.25 }}>
        Verify draw — {snap.title}
      </h1>

      <p style={{ marginTop: 12, color: 'var(--text-secondary)', lineHeight: 1.6, fontSize: 15 }}>
        {snap.verifiable
          ? 'This draw is provably fair. The winners are recomputed in your browser from the public server seed, the frozen participant list, and an on-chain TRON block hash committed before the draw — no trust in MY CLOVER required.'
          : 'This lottery has not been drawn yet. Once the draw completes, its outcome becomes independently verifiable here from the public seeds and the on-chain block beacon.'}
      </p>

      <p style={{ marginTop: 16, fontSize: 14 }}>
        <a href={`${SITE_URL}${lp}/lottery/${snap.id}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>
          ← Back to the lottery
        </a>
      </p>
    </div>
  )
}
