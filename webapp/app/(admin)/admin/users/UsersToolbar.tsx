'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'

type Counts = { all: number; active: number; suspended: number; banned: number; creators: number; admins: number }

/** Search + filter controls for the users list. Updates the URL query (the page
 *  is a server component that re-reads searchParams and re-queries). */
export default function UsersToolbar({ counts }: { counts: Counts }) {
  const router = useRouter()
  const sp = useSearchParams()
  const pathname = usePathname()
  const [q, setQ] = useState(sp.get('q') || '')

  const setParam = (key: string, value: string) => {
    const p = new URLSearchParams(Array.from(sp.entries()))
    if (value && value !== 'all') p.set(key, value)
    else p.delete(key)
    if (key !== 'page') p.delete('page') // any filter change resets pagination
    router.push(`${pathname}?${p.toString()}`)
  }

  // debounce the free-text search
  useEffect(() => {
    const t = setTimeout(() => {
      if (q !== (sp.get('q') || '')) setParam('q', q)
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const status = sp.get('status') || 'all'
  const role = sp.get('role') || 'all'
  const sort = sp.get('sort') || 'recent'

  const statusChips: [string, string, number][] = [
    ['all', 'All', counts.all],
    ['active', 'Active', counts.active],
    ['suspended', 'Suspended', counts.suspended],
    ['banned', 'Banned', counts.banned],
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
          placeholder="Search name, @username, email or ID…"
          spellCheck={false}
        />
        {q && <button type="button" className="adm-search-x" onClick={() => setQ('')} aria-label="Clear">×</button>}
      </div>

      <div className="adm-chips">
        {statusChips.map(([val, label, n]) => (
          <button
            key={val}
            type="button"
            className={`adm-chip ${status === val ? 'active' : ''}`}
            onClick={() => setParam('status', val)}
          >
            {label}<span className="adm-chip-n">{n}</span>
          </button>
        ))}
      </div>

      <select className="adm-select" value={role} onChange={(e) => setParam('role', e.target.value)}>
        <option value="all">All roles</option>
        <option value="user">Users</option>
        <option value="creator">Creators</option>
        <option value="admin">Admins</option>
      </select>

      <select className="adm-select" value={sort} onChange={(e) => setParam('sort', e.target.value)}>
        <option value="recent">Newest</option>
        <option value="lastLogin">Last login</option>
        <option value="lotteries">Most lotteries</option>
        <option value="name">Name A–Z</option>
      </select>
    </div>
  )
}
