import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import SsrLotteryCard from './SsrLotteryCard'
import CategoryChips from './CategoryChips'
import { getPublicLotteries, type PublicLottery } from '@/lib/seo/public-lotteries'
import { getPublicCategories } from '@/lib/seo/categories'
import { getPublicRegistry } from '@/lib/games/public'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { browseItemListJsonLd } from '@/lib/seo/jsonld'
import LocaleSwitcher from '@/components/LocaleSwitcher'

// Public discovery surface (SEO Phase 3): the crawlable entry point into every lottery.
// An anonymous crawler walks / → /browse → each /lottery/[id] → creator + verify pages.
// NOT in proxy.ts protectedRoutes — this page is public by design (that's the whole point).
//
// 100% SERVER, no client components (the grid uses the server-only SsrLotteryCard, NOT the
// `'use client'` LotteryCard). That is deliberate and load-bearing: a client component here would
// force a <Suspense> boundary that, under this app's async next-intl root layout, never reveals —
// the grid ends up stranded in a hidden div (verified during Phase 3). With zero client components
// the body can `await` the DB directly with no hydration and no blank-page trap.
// See memory: server-page-fetch-hydration-hang.
export const revalidate = 60

const PER_PAGE = 12

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'browse' })
  // Self-canonical per locale + the 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
  const alternates = localizedAlternates(locale, '/browse')
  const title = t('title')
  const description = t('subtitle')
  // No openGraph.images here on purpose: the brand card (app/opengraph-image.tsx) is inherited
  // automatically for this route, so link unfurls show the MY CLOVER card.
  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

/** One crawlable page-link. `/browse` for page 1 keeps the canonical clean (no ?page=1). */
const pageHref = (p: number) => (p <= 1 ? '/browse' : `/browse?page=${p}`)

function Pagination({ page, totalPages, prevLabel, nextLabel }: { page: number; totalPages: number; prevLabel: string; nextLabel: string }) {
  const linkCls = 'px-3 py-2 rounded-lg text-sm font-semibold transition-colors'
  const pages = Array.from({ length: totalPages }, (_, i) => i + 1)
  return (
    <nav className="flex flex-wrap items-center justify-center gap-1.5 mt-10" aria-label="Pagination">
      {page > 1
        ? <a href={pageHref(page - 1)} className={linkCls} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{prevLabel}</a>
        : <span className={linkCls} style={{ color: 'var(--text-secondary)', opacity: 0.4 }} aria-disabled>{prevLabel}</span>}
      {pages.map((p) => (
        p === page
          ? <span key={p} className={`${linkCls} tabular-nums`} aria-current="page" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{p}</span>
          : <a key={p} href={pageHref(p)} className={`${linkCls} tabular-nums`} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{p}</a>
      ))}
      {page < totalPages
        ? <a href={pageHref(page + 1)} className={linkCls} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>{nextLabel}</a>
        : <span className={linkCls} style={{ color: 'var(--text-secondary)', opacity: 0.4 }} aria-disabled>{nextLabel}</span>}
    </nav>
  )
}

type SearchParams = { searchParams: Promise<{ page?: string }> }

export default async function BrowsePage({ searchParams }: SearchParams) {
  const sp = await searchParams
  const page = Math.max(1, Number(sp?.page) || 1)
  // Grab every translator once, up front — including the two the cards need (lotteryCard/status),
  // so SsrLotteryCard can stay a sync component (no per-card async boundary).
  const [t, tl, tCard, tStatus] = await Promise.all([
    getTranslations('browse'),
    getTranslations('landing'),
    getTranslations('lotteryCard'),
    getTranslations('status'),
  ])
  // Keep every public link on the visitor's locale (SEO Phase 5a-2): '' for en, '/<code>' otherwise.
  // Only public destinations are prefixed; the /login and /register links below stay unprefixed.
  const locale = await getLocale()
  const lp = localePrefix(locale)

  // DB unreachable → empty state, never a 500 for the whole page (same posture as app/sitemap.ts).
  let all: PublicLottery[] = []
  try {
    all = await getPublicLotteries()
  } catch {
    /* fall through to the empty state */
  }

  // Marketplace M1 — the crawl paths into /browse/[category]. Returns [] on any failure, so losing
  // the strip can never take the grid down with it.
  const categories = await getPublicCategories(locale)

  // Games Phase 8 — the inbound crawl path into /games. Shown only when a logged-out visitor can
  // actually reach it: `getPublicRegistry` asks the API with no credentials, so a dark section yields
  // nothing and no link appears. A link that 404s would announce the section as loudly as the page.
  //
  // ⚠️ This page can afford the extra await; /how-it-works and /faq deliberately do NOT get the same
  // link, because their entire body is `children` of the client-side ContentPage — and a server body
  // that awaits while its content sits in a client subtree is the exact shape that strands the page
  // behind this app's async next-intl root layout. See memory: server-page-fetch-hydration-hang.
  const gamesLive = await getPublicRegistry().then((r) => r.games.length > 0).catch(() => false)

  const totalPages = Math.max(1, Math.ceil(all.length / PER_PAGE))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const items = all.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)' }}>
      {/* ── header ── */}
      <header className="sticky top-0 z-30" style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <a href={`${lp}/`} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="MY CLOVER" width={28} height={28} />
            <span className="font-bold" style={{ color: 'var(--text-primary)' }}>MY CLOVER</span>
          </a>
          <nav className="flex items-center gap-2.5">
            {gamesLive && (
              <a href={`${lp}/games`} className="text-sm font-semibold px-3 py-2 rounded-lg" style={{ color: 'var(--text-primary)' }}>Games</a>
            )}
            <LocaleSwitcher urlMode />
            <a href="/login" className="text-sm font-semibold px-3 py-2 rounded-lg" style={{ color: 'var(--text-primary)' }}>{tl('nav.signIn')}</a>
            <a href="/register" className="text-sm font-semibold px-4 py-2 rounded-lg" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{tl('nav.getStarted')}</a>
          </nav>
        </div>
      </header>

      {/* ── content ── */}
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-7">
          <h1 className="text-3xl sm:text-4xl font-bold" style={{ color: 'var(--text-primary)' }}>{t('title')}</h1>
          <p className="mt-2 max-w-2xl" style={{ color: 'var(--text-secondary)' }}>{t('subtitle')}</p>
        </div>

        <CategoryChips categories={categories} activeSlug={null} localePrefix={lp} allLabel={t('allCategories')} />

        {all.length === 0 ? (
          <div className="text-center py-20 rounded-2xl" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <p className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>{t('empty')}</p>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>{t('emptyHint')}</p>
          </div>
        ) : (
          <>
            {/* ItemList structured data — positions are global across pages (offset by page). */}
            <JsonLd data={browseItemListJsonLd(items, (safePage - 1) * PER_PAGE)} />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {items.map((l) => (
                // Real anchor so the crawler follows into each lottery. h-full keeps cards level in a row.
                <a key={l.id} href={`${lp}/lottery/${l.id}`} className="block h-full rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
                  <SsrLotteryCard lottery={l} t={tCard} tStatus={tStatus} />
                </a>
              ))}
            </div>
            {totalPages > 1 && <Pagination page={safePage} totalPages={totalPages} prevLabel={t('prev')} nextLabel={t('next')} />}
          </>
        )}
      </main>

      {/* ── footer ── */}
      <footer className="mt-12" style={{ borderTop: '1px solid var(--border)' }}>
        <div className="max-w-6xl mx-auto px-4 py-8 flex flex-wrap items-center justify-between gap-4">
          <a href={`${lp}/`} className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="" width={24} height={24} />
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>MY CLOVER</span>
          </a>
          <nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            {gamesLive && <a href={`${lp}/games`}>Games</a>}
            <a href={`${lp}/verify`}>{tl('footer.verify')}</a>
            <a href={`${lp}/become-creator`}>{tl('footer.becomeCreator')}</a>
            <a href={`${lp}/terms`}>{tl('footer.terms')}</a>
            <a href={`${lp}/privacy`}>{tl('footer.privacy')}</a>
          </nav>
        </div>
      </footer>
    </div>
  )
}
