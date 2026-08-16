import type { PublicCategory } from '@/lib/seo/categories'

/**
 * The category strip on `/browse` and every `/browse/[category]` page (marketplace M1).
 *
 * ⚠️ A SERVER component of plain `<a>` tags, deliberately — not a client filter. Two reasons, and
 * both are load-bearing:
 *
 *   1. `/browse` is 100% server by design. A client component in this tree forces a `<Suspense>`
 *      boundary that, under this app's async next-intl root layout, never reveals — the grid gets
 *      stranded in a hidden div. (See memory: server-page-fetch-hydration-hang.)
 *   2. A client-side filter would leave every category behind one URL. These are the crawl paths
 *      into the category pages; a crawler follows anchors, not `onClick`.
 *
 * Rendered only when there is more than one category — a strip with a single chip is decoration.
 */
export default function CategoryChips({
  categories, activeSlug, localePrefix: lp, allLabel,
}: {
  categories: PublicCategory[]
  /** `null` on `/browse` itself, where "All" is the active chip. */
  activeSlug: string | null
  localePrefix: string
  allLabel: string
}) {
  if (categories.length < 2) return null

  const base = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold whitespace-nowrap transition-colors'
  const on = { background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', border: '1px solid transparent' }
  const off = { background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }

  return (
    <nav className="mb-7 flex flex-wrap gap-2" aria-label={allLabel}>
      <a href={`${lp}/browse`} className={base} style={activeSlug === null ? on : off}
         aria-current={activeSlug === null ? 'page' : undefined}>
        {allLabel}
      </a>
      {categories.map((c) => (
        <a
          key={c.slug}
          href={`${lp}/browse/${c.slug}`}
          className={base}
          style={c.slug === activeSlug ? on : off}
          aria-current={c.slug === activeSlug ? 'page' : undefined}
        >
          {c.icon && <span aria-hidden="true">{c.icon}</span>}
          {c.name}
        </a>
      ))}
    </nav>
  )
}
