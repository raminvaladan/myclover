import { getLocale } from 'next-intl/server'
import { SITE_URL } from '@/lib/site'
import { lotteryMeta, type LotterySnapshot } from '@/lib/seo/snapshots'
import { localePrefix } from '@/i18n/config'
import { countryName } from '@/lib/countries'
import { formatSun } from '@/lib/marketplace/products'
import { mapProductPrize, hasTrackRecord, settledDeliveries, type SellerReputation } from '@/lib/marketplace/public'

/**
 * Server-rendered above-the-fold block for /lottery/[id] — the real HTML a crawler (or a first paint
 * before JS) sees. Once the client tree mounts it adds `ssr-hydrated` to <html>, which flips this to
 * display:none, so the interactive page takes over with no duplicated content.
 *
 * Deliberately static: title, cover, status, pool, creator link, description — no countdown, no
 * timezone, nothing client-only. That is what keeps it safe to render on the server.
 *
 * ── Marketplace P2 ──────────────────────────────────────────────────────────────────────────────
 * A product lottery also renders the PRIZE here — photos, worth, condition, shipping coverage, the
 * seller's record. This is the copy a crawler indexes and the copy a visitor sees before JS lands, so
 * a product page whose item existed only in the client tree would be, to Google, a lottery with no
 * prize. The interactive version is `ProductPrizePanel`; this one is deliberately duller — no
 * gallery switching, no "can we ship to YOU" verdict, because there is no viewer to ask on the server.
 *
 * The English strings below are not an oversight: this whole hero is pre-i18n by design (see
 * "Hosted by" and "Verify this draw" above/below), because it is replaced by the translated client
 * tree the instant that mounts. Adding next-intl here would translate text no signed-in human reads.
 */
export default async function SsrLotteryHero({ snap }: { snap: LotterySnapshot }) {
  const { pool, sym, winnersLabel } = lotteryMeta(snap)
  const creator = snap.creator
  // Keep the crawlable SSR links on the visitor's locale (SEO Phase 5a-2): '' for en, '/<code>' else.
  const locale = await getLocale()
  const lp = localePrefix(locale)
  // Branch on the embedded product, never on `snap.type`: `lotteries_product_shape` only holds the two
  // equal for a PUBLISHED lottery, and the product is what there is to render.
  const prize = mapProductPrize(snap.product, locale, (snap.seller_reputation as SellerReputation | null) ?? null)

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

      {/* ── the prize itself, for a product lottery (marketplace P2) ──
          A plain <ul> of facts rather than a styled panel: this block's only readers are a crawler and
          a first paint, and the interactive ProductPrizePanel replaces it a moment later. */}
      {prize && (
        <section style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.3 }}>
            The prize: {prize.product.title}
          </h2>

          {/* The gallery cover. `images` is sorted by sort_order in mapProduct, so [0] IS the cover. */}
          {prize.product.images[0] && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={prize.product.images[0].url}
              alt={prize.product.title}
              style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 14, display: 'block', marginTop: 10 }}
            />
          )}

          <ul style={{ marginTop: 12, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.7 }}>
            <li>Worth about {formatSun(prize.product.estimatedValueSun, locale)} {sym}</li>
            <li>Condition: {prize.product.condition.replace(/_/g, ' ')}</li>
            {prize.category && <li>Category: {prize.category.name}</li>}
            <li>
              {prize.product.shipsWorldwide
                ? 'Ships worldwide'
                : `Ships to ${prize.product.shipsTo.map((c) => countryName(c, locale)).join(', ')}`}
            </li>
            {prize.product.cashAlternative && <li>A cash alternative is offered if it cannot be delivered</li>}
            {hasTrackRecord(prize.reputation) && prize.reputation && (
              <li>
                Seller has delivered {prize.reputation.delivered} of {settledDeliveries(prize.reputation)} items
              </li>
            )}
          </ul>

          {prize.product.description && (
            <p style={{ marginTop: 10, color: 'var(--text-secondary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
              {prize.product.description}
            </p>
          )}
        </section>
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
