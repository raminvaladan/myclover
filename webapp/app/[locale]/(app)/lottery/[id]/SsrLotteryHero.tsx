import { getLocale } from 'next-intl/server'
import { SITE_URL } from '@/lib/site'
import { lotteryMeta, type LotterySnapshot } from '@/lib/seo/snapshots'
import { localePrefix } from '@/i18n/config'

/**
 * Server-rendered above-the-fold block for /lottery/[id] — the real HTML a crawler (or a first paint
 * before JS) sees. Once the client tree mounts it adds `ssr-hydrated` to <html>, which flips this to
 * display:none, so the interactive page takes over with no duplicated content.
 *
 * Deliberately static: title, cover, status, pool, creator link, description — no countdown, no
 * timezone, nothing client-only. That is what keeps it safe to render on the server.
 */
export default async function SsrLotteryHero({ snap }: { snap: LotterySnapshot }) {
  const { pool, sym, winnersLabel } = lotteryMeta(snap)
  const creator = snap.creator
  // Keep the crawlable SSR links on the visitor's locale (SEO Phase 5a-2): '' for en, '/<code>' else.
  const lp = localePrefix(await getLocale())

  return (
    <div className="ssr-hero" style={{ maxWidth: 880, margin: '0 auto', padding: '20px 16px' }}>
      {snap.cover_image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={snap.cover_image}
          alt={snap.title}
          style={{ width: '100%', maxHeight: 260, objectFit: 'cover', borderRadius: 16, display: 'block' }}
        />
      )}

      <h1 style={{ fontSize: 26, fontWeight: 700, marginTop: 16, color: 'var(--text-primary)', lineHeight: 1.2 }}>
        {snap.title}
      </h1>

      <p style={{ marginTop: 8, color: 'var(--text-secondary)', fontSize: 15 }}>
        {winnersLabel}
        {pool > 0 && <> {' · '}{pool.toFixed(2)} {sym} pool</>}
        {' · '}{snap.status}
      </p>

      {snap.description && (
        <p style={{ marginTop: 12, color: 'var(--text-secondary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
          {snap.description}
        </p>
      )}

      {creator?.username && (
        <p style={{ marginTop: 12, fontSize: 14, color: 'var(--text-secondary)' }}>
          Hosted by{' '}
          <a href={`${SITE_URL}${lp}/u/${creator.username}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>
            {creator.display_name || `@${creator.username}`}
          </a>
        </p>
      )}

      {snap.status === 'completed' && (
        <p style={{ marginTop: 8, fontSize: 14 }}>
          <a href={`${SITE_URL}${lp}/verify/${snap.id}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>
            Verify this draw →
          </a>
        </p>
      )}
    </div>
  )
}
