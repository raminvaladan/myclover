'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'
import { AUDIT_CATEGORIES, AUDIT_ACTION_GROUPS } from '@/lib/admin/audit'

/** Search + filter controls for the audit log. Updates the URL query; the page
 *  is a server component that re-reads searchParams and re-queries. */
export default function AuditToolbar({
  counts, admins,
}: {
  counts: Record<string, number>
  admins: { id: string; label: string }[]
}) {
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

  const resource = sp.get('resource') || 'all'
  const action = sp.get('action') || 'all'
  const admin = sp.get('admin') || 'all'
  const from = sp.get('from') || ''
  const to = sp.get('to') || ''

  const hasFilters = !!(q || (resource !== 'all') || (action !== 'all') || (admin !== 'all') || from || to)

  const chips: [string, string, number][] = [
    ['all', 'All', counts.all || 0],
    ...AUDIT_CATEGORIES.map((c) => [c.value, c.label, counts[c.value] || 0] as [string, string, number]),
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
          placeholder="Search action or resource ID…"
          spellCheck={false}
        />
        {q && <button type="button" className="adm-search-x" onClick={() => setQ('')} aria-label="Clear">×</button>}
      </div>

      <div className="adm-chips">
        {chips.map(([val, label, n]) => (
          <button
            key={val}
            type="button"
            className={`adm-chip ${resource === val ? 'active' : ''}`}
            onClick={() => setParam('resource', val)}
          >
            {label}<span className="adm-chip-n">{n}</span>
          </button>
        ))}
      </div>

      <select className="adm-select" value={action} onChange={(e) => setParam('action', e.target.value)}>
        <option value="all">All actions</option>
        {AUDIT_ACTION_GROUPS.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.actions.map((a) => <option key={a} value={a}>{a}</option>)}
          </optgroup>
        ))}
      </select>

      {admins.length > 1 && (
        <select className="adm-select" value={admin} onChange={(e) => setParam('admin', e.target.value)}>
          <option value="all">All admins</option>
          {admins.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
      )}

      <input type="date" className="adm-date" value={from} max={to || undefined}
        onChange={(e) => setParam('from', e.target.value)} aria-label="From date" title="From date" />
      <input type="date" className="adm-date" value={to} min={from || undefined}
        onChange={(e) => setParam('to', e.target.value)} aria-label="To date" title="To date" />

      {hasFilters && (
        <button type="button" className="adm-clear" onClick={() => { setQ(''); router.push(pathname) }}>
          Clear
        </button>
      )}
    </div>
  )
}
