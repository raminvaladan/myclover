import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import { getCategoryBySlug } from '@/lib/seo/categories'
import AuctionsGrid from '../AuctionsGrid'
import '../auctions.css'

/**
 * `/auctions/[category]` — one crawlable page per category. Marketplace A3.
 *
 * ⚠️ 100% SERVER, `force-dynamic`, same reasons as the parent list.
 *
 * 🩸 **An unknown slug is `noindex`, not an empty grid.** `[category]` is a wildcard, and this app
 * currently serves its not-found page with HTTP **200** on every route — a pre-existing, site-wide
 * soft-404 that `/browse/[category]` already documents. Without this, every invented string under
 * `/auctions/` would be an indexable 200 page saying "nothing here", i.e. an infinite crawlable
 * surface. `noindex` costs nothing and contains it until the status code is fixed properly.
 *
 * 🎯 **A category slug is the indexed URL — rule 4 of this initiative. Never change one.** These are
 * the same `lottery_categories` rows `/browse/[category]` indexes, deliberately: an item is filed
 * under one taxonomy whether it is raffled or auctioned, and a second set of slugs would be a second
 * answer to "what kind of thing is this".
 */
export const dynamic = 'force-dynamic'

type Params = {
  params: Promise<{ locale: string; category: string }>
  searchParams: Promise<{ q?: string; sort?: string; page?: string }>
}

export async function generateMetadata(
  { params }: { params: Promise<{ locale: string; category: string }> },
): Promise<Metadata> {
  const { locale, category } = await params
  const cat = await getCategoryBySlug(category, locale)
  if (!cat) return { robots: { index: false, follow: false } }

  const t = await getTranslations({ locale, namespace: 'auctions' })
  const alternates = localizedAlternates(locale, `/auctions/${cat.slug}`)
  const title = t('list.categoryTitle', { category: cat.name })
  const description = t('list.categoryDescription', { category: cat.name })
  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary', title, description },
  }
}

export default async function AuctionCategoryPage({ params, searchParams }: Params) {
  const { locale, category } = await params
  const sp = await searchParams
  const t = await getTranslations({ locale, namespace: 'auctions' })
  const lp = localePrefix(locale)
  const cat = await getCategoryBySlug(category, locale)

  return (
    <div className="cl-al-page">
      <header className="cl-al-head">
        <a className="cl-al-home" href={`${lp}/`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-green.png" alt="MY CLOVER" width={28} height={28} />
        </a>
        <div>
          <h1 className="cl-al-h1">
            {cat ? `${cat.icon ?? ''} ${t('list.categoryTitle', { category: cat.name })}`.trim() : t('list.title')}
          </h1>
          <p className="cl-al-lead">
            <a href={`${lp}/auctions`}>{t('list.allAuctions')}</a>
          </p>
        </div>
      </header>

      {/* An unknown slug still renders the grid — which will be empty — but its metadata is noindex,
          so it cannot become part of the crawlable surface. Rendering a 404 body here would be more
          honest and is blocked on the site-wide soft-404 fix, not on this phase. */}
      <AuctionsGrid locale={locale} category={cat?.slug ?? category} sp={sp} />
    </div>
  )
}
