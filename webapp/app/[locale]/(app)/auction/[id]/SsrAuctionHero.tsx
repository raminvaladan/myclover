import { countryName } from '@/lib/countries'
import { coinLabel, type AuctionBoard } from '@/lib/marketplace/auctions'

/**
 * The server-rendered above-the-fold block for /auction/[id] — the real HTML a crawler, and a first
 * paint before JS, actually sees. Once the client tree mounts it adds `ssr-hydrated` to `<html>`,
 * which flips this to `display: none` (see `globals.css`), so the interactive page takes over with no
 * duplicated content.
 *
 * **Deliberately static.** Photos, title, description, condition, the current price, the seller, where
 * it can be sent. No countdown, no "can it be sent to YOU" verdict, no bid box — there is no viewer to
 * ask on the server and no clock worth rendering into a document that will be replaced in a second.
 * That is exactly what makes it safe to render here.
 *
 * 🩸 **The price is stated as a price, not as a pot.** P2's scar was four separate money-shaped
 * sections on a product lottery page, three of which had been left saying "0.00 TRX" because the
 * server hero and the client panel each had their own copy of the question. This hero and
 * `AuctionClient` therefore read the SAME field — `current_bid_sun ?? start_price_sun` — through the
 * same helper, and there is no second formula anywhere on the page.
 *
 * The English strings are not an oversight: like `SsrLotteryHero`, this whole block is pre-i18n by
 * design, because the translated client tree replaces it the instant that mounts. Translating it would
 * translate text no human with JavaScript ever reads.
 */
export default function SsrAuctionHero({ a, locale }: { a: AuctionBoard; locale: string }) {
  const cover = a.product.images[0]
  const price = a.current_bid_sun ?? a.start_price_sun
  const opening = a.current_bid_sun === null

  return (
    <div className="ssr-hero" style={{ maxWidth: 880, margin: '0 auto', padding: '20px 16px' }}>
      {cover && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={cover.url}
          alt={a.product.title}
          style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 16, display: 'block', background: 'var(--surface-2, #f4f4f5)' }}
        />
      )}

      <h1 style={{ fontSize: 26, fontWeight: 700, marginTop: 16, color: 'var(--text-primary)', lineHeight: 1.2 }}>
        {a.product.title}
      </h1>

      <p style={{ marginTop: 8, color: 'var(--text-secondary)', fontSize: 15 }}>
        {opening ? 'Opening bid' : 'Current bid'}: <strong>{coinLabel(price, locale)} TRX</strong>
        {a.bid_count > 0 && <> {' · '}{a.bid_count} bid{a.bid_count === 1 ? '' : 's'}</>}
        {a.has_reserve && <> {' · '}{a.reserve_met ? 'reserve met' : 'reserve not met'}</>}
        {' · '}{a.status}
      </p>

      {/* A5. The instant price belongs in the crawlable copy: it is a fact about what is for sale,
          and a search result that says "or buy it now for X" is the whole reason a seller sets one.
          `buy_now_available` is respected here too — advertising an option the item page will not
          offer is the same broken promise a stale card makes. */}
      {a.buy_now_price_sun !== null && a.buy_now_available && (
        <p style={{ marginTop: 6, color: 'var(--text-secondary)', fontSize: 15 }}>
          Or buy it now for <strong>{coinLabel(a.buy_now_price_sun, locale)} TRX</strong>
        </p>
      )}

      {a.product.description && (
        <p style={{ marginTop: 12, color: 'var(--text-secondary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
          {a.product.description}
        </p>
      )}

      <p style={{ marginTop: 12, color: 'var(--text-secondary)', fontSize: 14 }}>
        {a.product.condition && <>Condition: {a.product.condition}. </>}
        {a.product.ships_worldwide
          ? 'Can be sent anywhere in the world.'
          : `Can be sent to: ${(a.product.ships_to ?? []).map((c) => countryName(c, locale)).join(', ') || '—'}.`}
      </p>

      {a.seller.username && (
        <p style={{ marginTop: 12, color: 'var(--text-secondary)', fontSize: 14 }}>
          Sold by {a.seller.display_name || `@${a.seller.username}`}
        </p>
      )}
    </div>
  )
}
