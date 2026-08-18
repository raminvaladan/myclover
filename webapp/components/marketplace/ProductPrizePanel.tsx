'use client'

import { useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { countryName, flagClass } from '@/lib/countries'
import { coverThumb } from '@/lib/image-url'
import { formatSun, productShipsTo, type Product } from '@/lib/marketplace/products'
import { hasTrackRecord, settledDeliveries, type ProductPrizeCategory, type SellerReputation } from '@/lib/marketplace/public'

/**
 * MY CLOVER — the prize, on a public product lottery page (marketplace P2).
 *
 * ── What this panel is for ──────────────────────────────────────────────────────────────────────
 * Before P2 a product lottery looked like a cash one: a cover image, a pool, a countdown, and no way
 * to see the thing being raffled. This is the half a BUYER needs — the photos, what it is worth, what
 * condition it is in, where it can be sent, and whether the person sending it has ever sent anything
 * before.
 *
 * ── 🩸 The coverage notice is the point, not decoration ─────────────────────────────────────────
 * The enforcement lives in the database (`reserve_lottery_tickets` raises `COUNTRY_NOT_COVERED`), and
 * it has to, because the API is callable directly. But a buyer who only meets that rule at the
 * payment step has already chosen a quantity and opened a wallet dialog for a purchase that was never
 * going to complete. So this says it up front — and it says it by calling `productShipsTo()`, the ONE
 * implementation, never by re-reading `ships_to`.
 *
 * 🎯 `ships_worldwide` DOMINATES `ships_to`, and the list is deliberately kept rather than cleared
 * when worldwide is switched on. Anything here that touched `shipsTo` directly would refuse every
 * buyer on every worldwide product — which is exactly why nothing here touches it.
 *
 * ── Reputation, stated honestly ─────────────────────────────────────────────────────────────────
 * A new seller and a seller who has failed everything both have `delivered = 0`. Rendering "0
 * delivered" for the first is an accusation the data does not support, so `hasTrackRecord()` decides
 * between real counts and a neutral first-item line.
 */
export default function ProductPrizePanel({
  product, category, reputation, viewerCountry, symbol,
}: {
  product: Product
  category: ProductPrizeCategory | null
  reputation: SellerReputation | null
  /**
   * The SIGNED-IN viewer's ISO country, or null when nobody is signed in (or it is not known yet).
   * null renders the coverage list plainly with no verdict — "we cannot ship to you" aimed at a
   * stranger we have not identified is worse than saying nothing.
   */
  viewerCountry: string | null
  /** The lottery's native settlement symbol, for the estimated value. */
  symbol: string
}) {
  const t = useTranslations('marketplace')
  const tp = useTranslations('productPrize')
  const locale = useLocale()
  const [active, setActive] = useState(0)

  const images = product.images
  const cover = images[active] ?? images[0] ?? null

  // The verdict, from the single implementation. Undefined (rather than false) while we do not know
  // who is looking — so the template can tell "refused" apart from "not asked".
  const covered = viewerCountry ? productShipsTo(product, viewerCountry) : undefined

  const coverageList = useMemo(
    () => product.shipsTo.map((c) => ({ code: c, name: countryName(c, locale) }))
      .sort((a, b) => a.name.localeCompare(b.name, locale)),
    [product.shipsTo, locale],
  )

  return (
    <div className="cl-pp">
      <div className="cl-pp-head">
        <span className="cl-pp-tag">{tp('sectionTag')}</span>
        <h2 className="cl-pp-title">{product.title}</h2>
      </div>

      {/* ── gallery ── */}
      {cover && (
        <div className="cl-pp-gallery">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="cl-pp-hero"
            src={coverThumb(cover.url, { size: 1200, quality: 72 }) ?? cover.url}
            alt={t('gallery.imageAlt', { index: active + 1 })}
            loading="lazy"
            decoding="async"
          />
          {images.length > 1 && (
            <div className="cl-pp-thumbs">
              {images.map((img, i) => (
                <button
                  key={img.id}
                  type="button"
                  className={`cl-pp-thumb ${i === active ? 'sel' : ''}`}
                  onClick={() => setActive(i)}
                  aria-label={t('gallery.imageAlt', { index: i + 1 })}
                  aria-current={i === active}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={coverThumb(img.url, { size: 200, quality: 60 }) ?? img.url} alt="" loading="lazy" decoding="async" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── the facts ── */}
      <dl className="cl-pp-facts">
        <div className="cl-pp-fact">
          <dt>{tp('worth')}</dt>
          <dd>{formatSun(product.estimatedValueSun, locale)} {symbol}</dd>
        </div>
        <div className="cl-pp-fact">
          <dt>{t('product.conditionLabel')}</dt>
          <dd>{t(`condition.${product.condition}`)}</dd>
        </div>
        {category && (
          <div className="cl-pp-fact">
            <dt>{t('product.categoryLabel')}</dt>
            <dd>{category.icon ? `${category.icon} ` : ''}{category.name}</dd>
          </div>
        )}
        {product.cashAlternative && (
          <div className="cl-pp-fact">
            <dt>{tp('cashAlternative')}</dt>
            <dd>{tp('cashAlternativeYes')}</dd>
          </div>
        )}
      </dl>

      {product.description && <p className="cl-pp-desc">{product.description}</p>}

      {/* ── coverage, and what it means for whoever is reading ── */}
      <div className={`cl-pp-cov ${covered === false ? 'bad' : covered === true ? 'ok' : ''}`}>
        <p className="cl-pp-cov-head">
          {product.shipsWorldwide ? tp('shipsWorldwide') : tp('shipsToTitle', { count: coverageList.length })}
        </p>

        {/* The verdict, only for somebody we can name. */}
        {covered === true && (
          <p className="cl-pp-cov-verdict">
            {tp('coveredYou', { country: countryName(viewerCountry as string, locale) })}
          </p>
        )}
        {covered === false && (
          <p className="cl-pp-cov-verdict">
            {tp('notCoveredYou', { country: countryName(viewerCountry as string, locale) })}
            {' '}
            <span className="cl-pp-cov-why">{tp('notCoveredWhy')}</span>
          </p>
        )}

        {!product.shipsWorldwide && (
          <ul className="cl-pp-cov-list">
            {coverageList.map((c) => (
              <li key={c.code} className={viewerCountry === c.code ? 'me' : ''}>
                <span className={flagClass(c.code)} aria-hidden />
                {c.name}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── the seller's record ── */}
      <div className="cl-pp-rep">
        <p className="cl-pp-rep-head">{tp('sellerRecord')}</p>
        {hasTrackRecord(reputation) && reputation ? (
          <>
            <p className="cl-pp-rep-line">
              {tp('delivered', { delivered: reputation.delivered, settled: settledDeliveries(reputation) })}
            </p>
            {reputation.inFlight > 0 && (
              <p className="cl-pp-rep-sub">{tp('inFlight', { count: reputation.inFlight })}</p>
            )}
            {reputation.strikes > 0 && (
              <p className="cl-pp-rep-warn">{tp('strikes', { count: reputation.strikes })}</p>
            )}
          </>
        ) : (
          <p className="cl-pp-rep-sub">{tp('firstItem')}</p>
        )}
      </div>

      {/* ── what happens if it never arrives. The reason a buyer can trust any of the above. ── */}
      <p className="cl-pp-promise">{tp('escrowPromise')}</p>
    </div>
  )
}
