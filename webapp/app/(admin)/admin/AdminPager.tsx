import Link from 'next/link'
import { num } from './ui'

/**
 * MY CLOVER admin — pagination, once.
 *
 * ── The bug this shape prevents (marketplace AD1) ────────────────────────────────────────────────
 * Every list page carried its own `qs(p)` helper that rebuilt the query string by naming each
 * filter by hand:
 *
 *     if (sp.q) u.set('q', sp.q)
 *     if (sp.status && sp.status !== 'all') u.set('status', sp.status)
 *     …
 *
 * That is a list somebody has to remember to extend. Add a filter to the toolbar, forget this
 * helper, and page 2 silently drops it — the user pages forward and their filter evaporates, which
 * reads as "the admin panel lost my search" rather than as a missing line in a URL builder.
 *
 * So this copies the CURRENT params wholesale and only overwrites `page`. A filter this component
 * has never heard of survives paging for free, which is the only version that stays correct.
 *
 * Server component on purpose: `<Link>` prefetches and the pager needs no client state.
 */
export default function AdminPager({
  page, perPage, total, params,
}: {
  page: number
  perPage: number
  total: number
  /** The page's own resolved `searchParams`. Copied verbatim except `page`. */
  params: Record<string, string | undefined>
}) {
  // One page of results needs no pager — but a ZERO-result view must not render one either, or the
  // empty state gets a "0–0 of 0" caption under it.
  if (total <= perPage) return null

  const pages = Math.max(1, Math.ceil(total / perPage))
  const from = total === 0 ? 0 : (page - 1) * perPage + 1
  const to = Math.min(page * perPage, total)

  const href = (p: number) => {
    const u = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k === 'page' || v === undefined || v === '') continue
      u.set(k, v)
    }
    u.set('page', String(p))
    return `?${u.toString()}`
  }

  return (
    <div className="adm-pager">
      <span className="muted">{from}–{to} of {num(total)}</span>
      <div className="adm-pager-btns">
        {page > 1
          ? <Link href={href(page - 1)} className="adm-pgbtn">← Prev</Link>
          : <span className="adm-pgbtn disabled">← Prev</span>}
        <span className="adm-pgnow">{page} / {pages}</span>
        {page < pages
          ? <Link href={href(page + 1)} className="adm-pgbtn">Next →</Link>
          : <span className="adm-pgbtn disabled">Next →</span>}
      </div>
    </div>
  )
}
