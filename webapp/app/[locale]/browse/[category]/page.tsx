import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import SsrLotteryCard from '../SsrLotteryCard'
import CategoryChips from '../CategoryChips'
import { getPublicLotteries, type PublicLottery } from '@/lib/seo/public-lotteries'
import { getPublicCategories, getCategoryBySlug } from '@/lib/seo/categories'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { categoryPageJsonLd } from '@/lib/seo/jsonld'
import LocaleSwitcher from '@/components/LocaleSwitcher'

/**
 * `/browse/[category]` — one crawlable page per category (marketplace M1).
 *
 * ⚠️ 100% SERVER, no client components, exactly like its `/browse` parent. That is not a style
 * choice: under this app's async next-intl root layout a client component here forces a `<Suspense>`
 * boundary that never reveals, and the grid ends up stranded in a hidden div. The chips are a server
 * component of plain `<a>` tags for the same reason — and because a crawler has to follow them.
 * See memory: server-page-fetch-hydration-hang.
 *
 * A slug that does not exist is a real 404, not an empty grid: an unknown category must not become an
 * indexable page that says "nothing here".
 */
export const revalidate = 60

const PER_PAGE = 12

export async function generateMetadata(
  { params }: { params: Promise<{ locale: string; category: string }> },
): Promise<Metadata> {
  const { locale, category } = await params
  const cat = await getCategoryBySlug(category, locale)
  if (!cat) {
    // The page calls notFound() below — but this app currently serves its not-found page with HTTP
    // **200** on every route (verified on production: /games/does-not-exist, /lottery/<bogus> and
    // even a path that matches nothing all answer 200). That is a pre-existing, site-wide soft-404
    // and fixing it is a middleware change with its own blast radius, not something to slip into a
    // feature phase.
    //
    // What it means HERE is specific and worth blocking: `[category]` is a wildcard, so without this
    // every invented string under /browse/ would be an indexable 200 page. `noindex` costs nothing
    // and keeps M1 from adding an infinite crawlable surface while the status code is still wrong.
    return { robots: { index: false, follow: false } }
  }

  const t = await getTranslations({ locale, namespace: 'browse' })
  const alternates = localizedAlternates(locale, `/browse/${cat.slug}`)
  const title = t('categoryTitle', { category: cat.name })
  const description = t('categorySubtitle', { category: cat.name })
  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

type Props = {
  params: Promise<{ category: string }>
  searchParams: Promise<{ page?: string }>
}

export default async function BrowseCategoryPage({ params, searchParams }: Props) {
  const { category } = await params
  const sp = await searchParams
  const page = Math.max(1, Number(sp?.page) || 1)
  const locale = await getLocale()
  const lp = localePrefix(locale)

  const [cat, cats, t, tl, tCard, tStatus] = await Promise.all([
    getCategoryBySlug(category, locale),
    getPublicCategories(locale),
    getTranslations('browse'),
    getTranslations('landing'),
    getTranslations('lotteryCard'),
    getTranslations('status'),
  ])
  if (!cat) notFound()

  // DB unreachable → empty state, never a 500 for the whole page (same posture as /browse).
  let all: PublicLottery[] = []
  try {
    all = (await getPublicLotteries()).filter((l) => l.category_id === cat.id)
  } catch {
    /* fall through to the empty state */
  }

  const totalPages = Math.max(1, Math.ceil(all.length / PER_PAGE))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const items = all.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)
  const pageHref = (p: number) => (p <= 1 ? `${lp}/browse/${cat.slug}` : `${lp}/browse/${cat.slug}?page=${p}`)
  const linkCls = 'px-3 py-2 rounded-lg text-sm font-semibold transition-colors'

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)' }}>
      <header className="sticky top-0 z-30" style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <a href={`${lp}/`} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="MY CLOVER" width={28} height={28} />
            <span className="font-bold" style={{ color: 'var(--text-primary)' }}>MY CLOVER</span>
          </a>
          <nav className="flex items-center gap-2.5">
            <LocaleSwitcher urlMode />
            <a href="/login" className="text-sm font-semibold px-3 py-2 rounded-lg" style={{ color: 'var(--text-primary)' }}>{tl('nav.signIn')}</a>
            <a href="/register" className="text-sm font-semibold px-4 py-2 rounded-lg" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{tl('nav.getStarted')}</a>
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8">
        {/* Crawlable trail back up — the category pages are leaves, and a leaf with no way up is a
            dead end for both a visitor and a crawler. */}
        <nav className="mb-4 text-sm" style={{ color: 'var(--text-secondary)' }} aria-label="Breadcrumb">
          <a href={`${lp}/browse`} style={{ color: 'var(--text-secondary)' }}>{t('title')}</a>
          <span aria-hidden="true"> › </span>
          <span style={{ color: 'var(--text-primary)' }}>{cat.name}</span>
        </nav>

        <div className="mb-6">
          <h1 className="text-3xl sm:text-4xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {cat.icon && <span aria-hidden="true">{cat.icon} </span>}{cat.name}
          </h1>
          <p className="mt-2 max-w-2xl" style={{ color: 'var(--text-secondary)' }}>
            {t('categorySubtitle', { category: cat.name })}
          </p>
        </div>

        <CategoryChips categories={cats} activeSlug={cat.slug} localePrefix={lp} allLabel={t('allCategories')} />

        {items.length === 0 ? (
          <div className="text-center py-20 rounded-2xl" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <p className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>{t('categoryEmpty', { category: cat.name })}</p>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>{t('emptyHint')}</p>
            <a href={`${lp}/browse`} className="inline-block mt-5 px-4 py-2 rounded-lg text-sm font-semibold"
               style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>
              {t('allCategories')}
            </a>
          </div>
        ) : (
          <>
            <JsonLd data={categoryPageJsonLd(cat, items, (safePage - 1) * PER_PAGE)} />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {items.map((l) => (
                <a key={l.id} href={`${lp}/lottery/${l.id}`} className="block h-full rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
                  <SsrLotteryCard lottery={l} t={tCard} tStatus={tStatus} />
                </a>
              ))}
            </div>
            {totalPages > 1 && (
              <nav className="flex flex-wrap items-center justify-center gap-1.5 mt-10" aria-label="Pagination">
                {safePage > 1
                  ? <a href={pageHref(safePage - 1)} className={linkCls} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{t('prev')}</a>
                  : <span className={linkCls} style={{ color: 'var(--text-secondary)', opacity: 0.4 }} aria-disabled>{t('prev')}</span>}
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                  p === safePage
                    ? <span key={p} className={`${linkCls} tabular-nums`} aria-current="page" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{p}</span>
                    : <a key={p} href={pageHref(p)} className={`${linkCls} tabular-nums`} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{p}</a>
                ))}
                {safePage < totalPages
                  ? <a href={pageHref(safePage + 1)} className={linkCls} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{t('next')}</a>
                  : <span className={linkCls} style={{ color: 'var(--text-secondary)', opacity: 0.4 }} aria-disabled>{t('next')}</span>}
              </nav>
            )}
          </>
        )}
      </main>

      <footer className="mt-12" style={{ borderTop: '1px solid var(--border)' }}>
        <div className="max-w-6xl mx-auto px-4 py-8 flex flex-wrap items-center justify-between gap-4">
          <a href={`${lp}/`} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="" width={24} height={24} />
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>MY CLOVER</span>
          </a>
          <nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            <a href={`${lp}/browse`}>{t('title')}</a>
            <a href={`${lp}/verify`}>{tl('footer.verify')}</a>
            <a href={`${lp}/terms`}>{tl('footer.terms')}</a>
            <a href={`${lp}/privacy`}>{tl('footer.privacy')}</a>
          </nav>
        </div>
      </footer>
    </div>
  )
}
