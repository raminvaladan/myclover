import { coinLabel, type AuctionCard } from '@/lib/marketplace/auctions'

/**
 * One auction on the public list. Marketplace A3.
 *
 * **A synchronous SERVER component**, and deliberately so. `/browse` learned this the hard way: under
 * this app's async next-intl root layout, a client component inside a server list forces a
 * `<Suspense>` boundary that never reveals and strands the grid in a hidden div. So the whole listing
 * — cards, chips, sort, pager — is server-rendered and navigates by plain `<a>`, which also happens to
 * be the only version a crawler can follow. Translators are passed in already resolved so this needs
 * no async boundary of its own.
 *
 * 🩸 **The clock here does not tick, and that is honest rather than lazy.** A card is rendered once
 * per request; making it live would mean a client component per card, which is the trap above. The
 * live countdown lives on the item page, where there is one of them and it matters.
 *
 * 🩸 **`nowMs` is passed IN, from the server's own clock.** Reading `Date.now()` here would be an
 * impure call in render — `react-hooks/purity` refuses it, and it is right to: every card on the page
 * would then count down from a slightly different instant depending on when React happened to reach
 * it. One clock, taken from the same `now()` the list query returns.
 */
export default function AuctionCardSsr({
  a, lp, locale, nowMs, t,
}: {
  a: AuctionCard
  /** Locale prefix: '' for en, '/<code>' otherwise. Keeps the crawl path on the visitor's locale. */
  lp: string
  locale: string
  /** The server's clock for this request, shared by every card on the page. */
  nowMs: number
  t: (key: string, values?: Record<string, string | number>) => string
}) {
  // ONE price expression, the same one the item page and the SSR hero use. P2's scar was four
  // money-shaped sections each with their own copy of the question, three of them saying 0.00.
  const price = a.current_bid_sun ?? a.start_price_sun
  const opening = a.current_bid_sun === null

  const msLeft = new Date(a.ends_at).getTime() - nowMs
  const scheduled = a.status === 'scheduled'

  return (
    <a className="cl-al-card" href={`${lp}/auction/${a.id}`}>
      <div className="cl-al-thumb">
        {a.image
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={a.image} alt={a.title} loading="lazy" />
          : <span className="cl-al-noimg" aria-hidden>—</span>}
        {a.category && <span className="cl-al-cat">{a.category.icon} {a.category.name}</span>}
      </div>

      <div className="cl-al-body">
        <h3 className="cl-al-title">{a.title}</h3>

        <p className="cl-al-price">
          <span className="cl-al-price-label">{opening ? t('openingBid') : t('currentBid')}</span>
          <strong>{coinLabel(price, locale)} TRX</strong>
        </p>

        {/* A5. 🩸 `buy_now_available`, not just `buy_now_price_sun !== null`. A "Buy it now" badge on
            a card whose option has already closed — somebody bid, or the reserve was met — is a
            promise the item page then breaks, and a card is exactly where a stale promise survives
            longest because it does not tick. */}
        {a.buy_now_available && a.buy_now_price_sun !== null && (
          <p className="cl-al-bin">{t('buyNow.card', { price: coinLabel(a.buy_now_price_sun, locale) })}</p>
        )}

        <p className="cl-al-meta">
          {a.bid_count === 0 ? t('noBids') : t('bidCount', { count: a.bid_count })}
          {/* Whether a reserve exists and whether it is met — never the number. */}
          {a.has_reserve && (
            <> {' · '}
              <span className={a.reserve_met ? 'cl-al-ok' : 'cl-al-warn'}>
                {a.reserve_met ? t('reserveMet') : t('reserveNotMet')}
              </span>
            </>
          )}
          {a.watch_count > 0 && <> {' · '}{t('watchCount', { count: a.watch_count })}</>}
        </p>

        <p className="cl-al-clock">
          {scheduled ? t('startsSoon') : msLeft > 0 ? t('endsInShort', { time: humanLeft(msLeft, t) }) : t('verdict.closing')}
        </p>
      </div>
    </a>
  )
}

/**
 * "2d 4h", "3h 12m", "45s". Coarse on purpose: a list is for scanning, and a second-accurate figure
 * on a card would be wrong the moment it was painted.
 */
function humanLeft(ms: number, t: (k: string, v?: Record<string, string | number>) => string): string {
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return t('leftDH', { d, h })
  if (h > 0) return t('leftHM', { h, m })
  return t('leftM', { m: Math.max(m, 1) })
}
