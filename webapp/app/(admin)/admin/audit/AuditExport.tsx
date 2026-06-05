'use client'

import type { AuditRow } from '@/lib/admin/audit'

/** Client-only CSV export of the currently listed (filtered) audit rows. */
export default function AuditExport({ rows }: { rows: AuditRow[] }) {
  const download = () => {
    const head = ['When (UTC)', 'Admin', 'Action', 'Category', 'Risk', 'Resource', 'Resource ID', 'Summary', 'Metadata']
    const body = rows.map((r) => [
      r.createdAt,
      r.admin.username ? `@${r.admin.username}` : (r.admin.displayName || '—'),
      r.action,
      r.category,
      r.risk,
      r.resource || '',
      r.resourceId || '',
      r.summary,
      r.metadata ? JSON.stringify(r.metadata) : '',
    ])
    const csv = [head, ...body]
      .map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\r\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `myclover-audit-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return <button type="button" className="adm-actbtn" onClick={download}>⬇ Export CSV</button>
}
