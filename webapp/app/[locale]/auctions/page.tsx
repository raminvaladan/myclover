import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { auctionListJsonLd } from '@/lib/seo/jsonld'
import { listPublicAuctions } from '@/lib/marketplace/auctions'
import AuctionsGrid from './AuctionsGrid'
import './auctions.css'

/**
 * `/auctions` — the public auction list. Marketplace A3.
 *
 * ⚠️ **100% SERVER, no client components**, exactly like `/browse`. Under this app's async next-intl
 * root layout a client component here forces a `<Suspense>` boundary that never reveals and strands
 * the grid in a hidden div. Sort, search, category and page all live in the URL and navigate by plain
 * `<a>` / a GET form, which is also the only version a crawler can follow.
 *
 * 🩸 **`force-dynamic`, never `revalidate`.** `/browse/[category]` caches for 60s and can afford to.
 * An auction cannot: the price moves every few seconds, and a cached page would go on advertising a
 * surface an operator had switched off — measured behaviour, see `nextjs-cached-read-outlives-source`.
 */
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ locale: string }>; searchParams: Promise<{ q?: string; sort?: string; page?: string }> }

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'auctions' })
  const alternates = localizedAlternates(locale, '/auctions')
  const title = t('list.title')
  const description = t('list.description')
  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary', title, description },
  }
}

export default async function AuctionsPage({ params, searchParams }: Params) {
  const { locale } = await params
  const sp = await searchParams
  const t = await getTranslations({ locale, namespace: 'auctions' })
  const lp = localePrefix(locale)

  // The ItemList is built from the FIRST page only, and only when there is something on it. A
  // structured-data list that advertises an empty section is a request to index nothing.
  const first = await listPublicAuctions({ pageSize: 24, sort: 'ending' })

  return (
    <div className="cl-al-page">
      {first.items.length > 0 && (
        <JsonLd data={auctionListJsonLd(first.items.map((a) => ({ id: a.id, title: a.title })), lp)} />
      )}

      <header className="cl-al-head">
        <a className="cl-al-home" href={`${lp}/`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-green.png" alt="MY CLOVER" width={28} height={28} />
        </a>
        <div>
          <h1 className="cl-al-h1">{t('list.title')}</h1>
          <p className="cl-al-lead">{t('list.description')}</p>
        </div>
      </header>

      <AuctionsGrid locale={locale} sp={sp} />
    </div>
  )
}
