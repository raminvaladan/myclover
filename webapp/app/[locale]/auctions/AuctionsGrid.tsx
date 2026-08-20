import { getTranslations } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { getPublicCategories } from '@/lib/seo/categories'
import { listPublicAuctions, type AuctionSort } from '@/lib/marketplace/auctions'
import AuctionCardSsr from './AuctionCardSsr'

/**
 * The shared body of `/auctions` and `/auctions/[category]`. Marketplace A3.
 *
 * **100% server, navigating by `<a>` and a GET form.** Not a style preference — see
 * `AuctionCardSsr`. It also means sort, search, category and page are all in the URL, so every view
 * of this list is linkable, shareable, back-buttonable and crawlable, and the whole thing works with
 * JavaScript switched off.
 *
 * 🩸 **Nothing here is cached.** `/browse/[category]` sets `revalidate = 60` and can afford to; an
 * auction cannot. Its price changes every few seconds, its clock IS the product, and
 * `nextjs-cached-read-outlives-source` is the scar: a cached page kept serving a tournament
 * indefinitely after the API began answering 404 for it. A cached auction list would go on
 * advertising a surface an operator had switched off. The pages that use this are `force-dynamic`.
 *
 * 🎯 **A dark surface renders the ordinary empty state, not a special case.** The API answers an
 * empty page rather than 404 while `auctions_enabled` is false, so "nothing has been listed yet" and
 * "this section is not open" look identical from outside — which is exactly what a dark surface
 * should look like.
 */
export default async function AuctionsGrid({
  locale, category, sp,
}: {
  locale: string
  /** Category slug when this is a category page; undefined on the main list. */
  category?: string
  sp: { q?: string; sort?: string; page?: string }
}) {
  // 🎯 Three translators, because "Search", "Previous" and "Next" already exist in `common` and
  // `browse`. One product, one answer — a second spelling of "Next" is a second thing to translate
  // into 22 languages and keep in step with the first.
  const [t, tc, tb] = await Promise.all([
    getTranslations({ locale, namespace: 'auctions' }),
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'browse' }),
  ])
  const lp = localePrefix(locale)

  const q = sp.q?.trim() || undefined
  // A sort is a NAME resolved against a closed set, here as well as in SQL. An unrecognised value
  // falls back to the default rather than erroring — a crawler following a mangled link gets a list.
  const sort: AuctionSort =
    sp.sort === 'new' ? 'new'
    : sp.sort === 'price' ? 'price'
    : sp.sort === 'price_high' ? 'price_high'
    : 'ending'
  const page = Math.max(1, Number(sp.page) || 1)
  const pageSize = 24

  const [data, categories] = await Promise.all([
    listPublicAuctions({ category, q, sort, page, pageSize }),
    // Returns [] on any failure, so losing the category strip can never take the grid down with it.
    getPublicCategories(locale).catch(() => []),
  ])

  // The server's clock, from the list payload — never `Date.now()` in render. Falls back to this
  // process's clock only if the API omitted it, which means the list is empty anyway.
  const nowMs = data.now ? new Date(data.now).getTime() : 0

  const totalPages = Math.max(1, Math.ceil(data.total / pageSize))
  const base = category ? `${lp}/auctions/${category}` : `${lp}/auctions`
  const href = (patch: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams()
    const merged = { q, sort: sort === 'ending' ? undefined : sort, page: page > 1 ? page : undefined, ...patch }
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== '') p.set(k, String(v))
    const s = p.toString()
    return s ? `${base}?${s}` : base
  }

  // The same parts the saved-search row stores. `/my-auctions` re-renders them into whatever the
  // listing route looks like next year — which is why a URL is not what gets saved.
  const saveHref = (() => {
    const p = new URLSearchParams({ save: '1' })
    if (q) p.set('q', q)
    if (category) p.set('category', category)
    if (sort !== 'ending') p.set('sort', sort)
    return `/my-auctions?${p.toString()}`
  })()

  const SORTS: { key: AuctionSort; label: string }[] = [
    { key: 'ending', label: t('sort.ending') },
    { key: 'new', label: t('sort.newest') },
    { key: 'price', label: t('sort.priceLow') },
    { key: 'price_high', label: t('sort.priceHigh') },
  ]

  return (
    <div className="cl-al">
      {/* ── search: a plain GET form, so it works with no JavaScript and lands on a linkable URL ── */}
      <form className="cl-al-search" action={base} method="get">
        <input
          type="search"
          name="q"
          defaultValue={q ?? ''}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
        />
        {/* Carry the sort across a search, or searching would silently reset it. */}
        {sort !== 'ending' && <input type="hidden" name="sort" value={sort} />}
        <button type="submit">{tc('search')}</button>
      </form>

      {/* ── categories: crawlable paths into /auctions/[slug] ── */}
      {categories.length > 0 && (
        <nav className="cl-al-chips" aria-label={t('categories')}>
          <a className={`cl-al-chip${category ? '' : ' is-on'}`} href={`${lp}/auctions`}>{tb('allCategories')}</a>
          {categories.map((c) => (
            <a
              key={c.slug}
              className={`cl-al-chip${category === c.slug ? ' is-on' : ''}`}
              href={`${lp}/auctions/${c.slug}`}
            >
              {c.icon} {c.name}
            </a>
          ))}
        </nav>
      )}

      <nav className="cl-al-sorts" aria-label={t('sort.label')}>
        {SORTS.map((s) => (
          s.key === sort
            ? <span key={s.key} className="cl-al-sort is-on" aria-current="true">{s.label}</span>
            : <a key={s.key} className="cl-al-sort" href={href({ key: undefined, sort: s.key === 'ending' ? undefined : s.key, page: undefined })}>{s.label}</a>
        ))}
        <span className="cl-al-count">{t('resultCount', { count: data.total })}</span>

        {/* ── A5: save this search ────────────────────────────────────────────────────────────────
            🩸 A LINK, not a button, and that is a constraint rather than a preference. This page is
            100% server (see the file header): a client component here forces a `<Suspense>` boundary
            that never reveals and strands the grid in a hidden div. So the search travels in a URL to
            `/my-auctions`, which IS a client page, and is named and saved there.

            It is rendered for everybody, including a logged-out visitor: `/my-auctions` is in
            `protectedRoutes`, so they are sent to /login and land back on a page that still has their
            search in its query string. Hiding the link from them would need a session on a server
            component that deliberately has none. */}
        <a className="cl-al-save" href={saveHref}>{t('mine.saveThis')}</a>
      </nav>

      {data.items.length === 0 ? (
        <p className="cl-al-empty">{q ? t('emptySearch', { q }) : t('empty')}</p>
      ) : (
        <div className="cl-al-grid">
          {data.items.map((a) => (
            <AuctionCardSsr key={a.id} a={a} lp={lp} locale={locale} nowMs={nowMs} t={t} />
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <nav className="cl-al-pager" aria-label={t('pagination')}>
          {page > 1
            ? <a href={href({ page: page - 1 })}>{tb('prev')}</a>
            : <span aria-disabled>{tb('prev')}</span>}
          <span className="cl-al-page">{t('pageOf', { page, total: totalPages })}</span>
          {page < totalPages
            ? <a href={href({ page: page + 1 })}>{tb('next')}</a>
            : <span aria-disabled>{tb('next')}</span>}
        </nav>
      )}
    </div>
  )
}
