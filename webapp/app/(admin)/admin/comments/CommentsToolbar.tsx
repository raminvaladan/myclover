'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'

/** Search + filter controls for the comments list. Updates the URL query; the
 *  page is a server component that re-reads searchParams and re-queries. */
export default function CommentsToolbar({
  counts,
}: {
  counts: { all: number; visible: number; deleted: number; flagged: number }
}) {
  const router = useRouter()
  const sp = useSearchParams()
  const pathname = usePathname()
  const [q, setQ] = useState(sp.get('q') || '')

  const setParam = (key: string, value: string) => {
    const p = new URLSearchParams(Array.from(sp.entries()))
    if (value && value !== 'all') p.set(key, value)
    else p.delete(key)
    if (key !== 'page') p.delete('page')
    router.push(`${pathname}?${p.toString()}`)
  }

  useEffect(() => {
    const t = setTimeout(() => {
      if (q !== (sp.get('q') || '')) setParam('q', q)
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const filter = sp.get('filter') || 'all'
  const sort = sp.get('sort') || 'recent'
  const hasFilters = !!(q || filter !== 'all' || sort !== 'recent')

  const chips: [string, string, number][] = [
    ['all', 'All', counts.all],
    ['visible', 'Visible', counts.visible],
    ['deleted', 'Deleted', counts.deleted],
    ['flagged', 'Flagged', counts.flagged],
  ]

  return (
    <div className="adm-toolbar">
      <div className="adm-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search comment text, user or lottery…"
          spellCheck={false}
        />
        {q && <button type="button" className="adm-search-x" onClick={() => setQ('')} aria-label="Clear">×</button>}
      </div>

      <div className="adm-chips">
        {chips.map(([val, label, n]) => (
          <button
            key={val}
            type="button"
            className={`adm-chip ${filter === val ? 'active' : ''} ${val === 'flagged' && n > 0 ? 'warnchip' : ''}`}
            onClick={() => setParam('filter', val)}
          >
            {label}<span className="adm-chip-n">{n}</span>
          </button>
        ))}
      </div>

      <select className="adm-select" value={sort} onChange={(e) => setParam('sort', e.target.value)}>
        <option value="recent">Newest first</option>
        <option value="oldest">Oldest first</option>
      </select>

      {hasFilters && (
        <button type="button" className="adm-clear" onClick={() => { setQ(''); router.push(pathname) }}>
          Clear
        </button>
      )}
    </div>
  )
}
