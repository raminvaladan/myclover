'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'

type Counts = { all: number; active: number; drawing: number; refunds: number; completed: number; draft: number; cancelled: number; pinned: number; hidden: number }

export default function LotteriesToolbar({ counts }: { counts: Counts }) {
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
    const t = setTimeout(() => { if (q !== (sp.get('q') || '')) setParam('q', q) }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const status = sp.get('status') || 'all'
  const sort = sp.get('sort') || 'recent'

  const chips: [string, string, number][] = [
    ['all', 'All', counts.all],
    ['active', 'Active', counts.active],
    ['drawing', 'Drawing', counts.drawing],
    ['refunds', '↩ Refunds', counts.refunds],
    ['completed', 'Completed', counts.completed],
    ['draft', 'Draft', counts.draft],
    ['cancelled', 'Cancelled', counts.cancelled],
    ['pinned', '📌 Pinned', counts.pinned],
    ['hidden', '🚫 Hidden', counts.hidden],
  ]

  return (
    <div className="adm-toolbar">
      <div className="adm-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, creator or ID…" spellCheck={false} />
        {q && <button type="button" className="adm-search-x" onClick={() => setQ('')} aria-label="Clear">×</button>}
      </div>

      <div className="adm-chips">
        {chips.map(([val, label, n]) => (
          <button key={val} type="button" className={`adm-chip ${status === val ? 'active' : ''}`} onClick={() => setParam('status', val)}>
            {label}<span className="adm-chip-n">{n}</span>
          </button>
        ))}
      </div>

      <select className="adm-select" value={sort} onChange={(e) => setParam('sort', e.target.value)}>
        <option value="recent">Newest</option>
        <option value="collected">Most collected</option>
        <option value="tickets">Most tickets</option>
        <option value="ending">Ending soonest</option>
      </select>
    </div>
  )
}
