'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'

const STATUS_CHIPS: { key: string; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'waiting_user', label: 'Awaiting user' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
]

const DEFAULTS: Record<string, string> = { status: 'active', priority: 'all', assignee: 'all', category: 'all' }

export default function SupportQueueToolbar({
  counts, categories,
}: {
  counts: Record<string, number>
  categories: { id: string; name: string }[]
}) {
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()
  const cur = (k: string) => sp.get(k) || DEFAULTS[k] || ''

  const update = (key: string, value: string) => {
    const u = new URLSearchParams(sp.toString())
    if (!value || value === DEFAULTS[key]) u.delete(key)
    else u.set(key, value)
    u.delete('page')
    router.push(`${pathname}?${u.toString()}`)
  }

  return (
    <>
      <div className="adm-toolbar">
        {STATUS_CHIPS.map((c) => (
          <button
            key={c.key}
            className={`adm-chip ${cur('status') === c.key ? 'active' : ''}`}
            onClick={() => update('status', c.key)}
          >
            {c.label}
            {counts[c.key] != null && <span className="adm-chip-n">{counts[c.key]}</span>}
          </button>
        ))}
      </div>

      <div className="adm-toolbar">
        <select className="adm-select" value={cur('priority')} onChange={(e) => update('priority', e.target.value)}>
          <option value="all">Any priority</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="normal">Normal</option>
          <option value="low">Low</option>
        </select>
        <select className="adm-select" value={cur('assignee')} onChange={(e) => update('assignee', e.target.value)}>
          <option value="all">Anyone</option>
          <option value="mine">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
        </select>
        <select className="adm-select" value={cur('category')} onChange={(e) => update('category', e.target.value)}>
          <option value="all">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input
          className="adm-input"
          defaultValue={cur('q')}
          placeholder="Search subject or #number"
          style={{ minWidth: 190 }}
          onKeyDown={(e) => { if (e.key === 'Enter') update('q', (e.target as HTMLInputElement).value.trim()) }}
        />
      </div>
    </>
  )
}
