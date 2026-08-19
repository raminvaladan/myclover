import type { Metadata } from 'next'
import { Suspense } from 'react'
import { getTranslations } from 'next-intl/server'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { auctionJsonLd } from '@/lib/seo/jsonld'
import { getPublicAuction, coinLabel } from '@/lib/marketplace/auctions'
import AuctionClient from './AuctionClient'
import SsrAuctionHero from './SsrAuctionHero'
import './auction.css'

/**
 * /auction/[id] — one auction, in public. Marketplace A2.
 *
 * ⚠️ **Nothing is awaited in the page BODY except `params`.** A server page that fetches in its body
 * keeps its client sibling inside the same streaming boundary, and this app's async next-intl root
 * layout never finishes hydrating it — a blank screen with no console error. `generateMetadata` is a
 * different boundary and may fetch; the body may not. See `server-page-fetch-hydration-hang`.
 *
 * ⚠️ **Route shape.** `/auction` is registered in `proxy.ts` `localizedRoutes` and shares no prefix
 * with anything authenticated. `protectedRoutes` is a PREFIX match, so an authed page added under
 * `/auction/…` would be swallowed by the intl middleware and served with no guard at all — the trap
 * `/fulfilments` fell into, found only by a deploy probe. The seller's own tooling (A3) belongs under
 * an authed prefix, not here.
 *
 * ⚠️ **A dark surface answers 404 through the API**, so this page renders "not available" rather than
 * a teaser while `marketplace_settings.auctions_enabled` is false. That is the intended behaviour and
 * not a bug to route around: opening the surface is an operator's decision. Admins bypass, which is
 * how it gets tested on production first.
 *
 * **JSON-LD arrived with A3** (`Product` + `Offer`), now that `/auctions` links here and the sitemap
 * lists live auctions. It is emitted only for an auction the API actually served — while the surface
 * is dark there is no auction to describe, so nothing is emitted and nothing is advertised.
 *
 * 🩸 `JsonLd` is a SIBLING of the hero rather than a child: the hero is `display:none` after
 * hydration, and structured data must survive that.
 */

type Params = { params: Promise<{ locale: string; id: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, id } = await params
  const [a, t] = await Promise.all([
    getPublicAuction(id),
    getTranslations({ locale, namespace: 'auctions' }),
  ])

  // Unknown, draft, or dark → not-found metadata. The status stays 200 (this app's async root layout
  // streams the shell before notFound() could set a header); `noindex` is what keeps it de-indexed.
  if (!a) return { title: t('meta.notFoundTitle'), robots: { index: false, follow: false } }

  const title = `${a.product.title} — ${t('meta.titleSuffix')}`
  const description = (
    a.product.description?.trim() ||
    t('meta.descriptionFallback', { price: coinLabel(a.current_bid_sun ?? a.start_price_sun, locale) })
  ).slice(0, 300)
  const alternates = localizedAlternates(locale, `/auction/${a.id}`)
  const image = a.product.images[0]?.url

  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      url: alternates.canonical as string,
      type: 'website',
      siteName: 'MY CLOVER',
      ...(image ? { images: [{ url: image }] } : {}),
    },
    twitter: { card: 'summary_large_image', title, description, ...(image ? { images: [image] } : {}) },
  }
}

/**
 * The server-rendered snapshot, isolated inside `<Suspense>` so the page body stays instant and the
 * client sibling hydrates. It is what a crawler and a slow connection see, and it is replaced the
 * moment the live board arrives.
 */
async function Hero({ id, locale }: { id: string; locale: string }) {
  const a = await getPublicAuction(id)
  if (!a) return null
  return (
    <>
      <JsonLd
        data={auctionJsonLd({
          id: a.id,
          title: a.product.title,
          description: a.product.description,
          image: a.product.images[0]?.url ?? null,
          condition: a.product.condition,
          status: a.status,
          endsAt: a.ends_at,
          // The ONE price expression, shared with the hero and the cards.
          priceSun: a.current_bid_sun ?? a.start_price_sun,
          sellerName: a.seller.display_name || a.seller.username,
          category: a.product.category?.name ?? null,
        })}
      />
      <SsrAuctionHero a={a} locale={locale} />
    </>
  )
}

export default async function AuctionPage({ params }: Params) {
  const { id, locale } = await params
  return (
    <>
      <Suspense fallback={null}>
        <Hero id={id} locale={locale} />
      </Suspense>
      <AuctionClient id={id} />
    </>
  )
}
