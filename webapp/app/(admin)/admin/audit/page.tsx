import Link from 'next/link'
import { listAuditLogs, type AuditRow } from '@/lib/admin/audit'
import { requireCapability } from '@/lib/admin/guard'
import { num, fmtDateTime, ago } from '../ui'
import AuditToolbar from './AuditToolbar'
import AuditExport from './AuditExport'

export const dynamic = 'force-dynamic'

function AdminAvatar({ url, name }: { url: string | null; name: string }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="adm-aud-av" src={url} alt="" />
  }
  return <div className="adm-aud-av fallback">{(name || '?').charAt(0).toUpperCase()}</div>
}

function AuditRowView({ r }: { r: AuditRow }) {
  const adminName = r.admin.displayName || r.admin.username || 'System'
  const hasMeta = !!r.metadata && Object.keys(r.metadata).length > 0
  return (
    <tr>
      <td>
        <span title={fmtDateTime(r.createdAt)} className="muted">{ago(r.createdAt)}</span>
      </td>
      <td>
        <div className="adm-aud-admin">
          <AdminAvatar url={r.admin.avatarUrl} name={adminName} />
          <span className="adm-aud-admin-name">{r.admin.username ? `@${r.admin.username}` : adminName}</span>
        </div>
      </td>
      <td>
        <span className={`adm-aud-act ${r.category} ${r.risk === 'high' ? 'risk' : ''}`}>
          {r.risk === 'high' && <span className="adm-aud-risk" title="High-impact action">⚠</span>}
          {r.action}
        </span>
      </td>
      <td>
        {r.targetHref ? (
          <Link href={r.targetHref} className="adm-tlink">
            {r.resource}{r.resourceId ? <span className="mono"> · {r.resourceId.slice(0, 8)}</span> : ''}
          </Link>
        ) : (
          <span className="muted">{r.resource || '—'}</span>
        )}
      </td>
      <td>
        <div className="adm-aud-sum">{r.summary || <span className="muted">—</span>}</div>
        {hasMeta && (
          <details className="adm-aud-details">
            <summary>raw</summary>
            <pre className="adm-aud-json">{JSON.stringify(r.metadata, null, 2)}</pre>
          </details>
        )}
      </td>
    </tr>
  )
}

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  // AD1: gated at last. This is the record of what every other admin did — of all the pages that
  // were reachable by URL regardless of grants, this was the one that mattered most.
  await requireCapability('system.audit')
  const sp = await searchParams
  const page = Math.max(1, Number(sp.page || 1) || 1)
  const { rows, total, perPage, counts, admins } = await listAuditLogs({
    search: sp.q || '',
    resource: (sp.resource as any) || 'all',
    action: (sp.action as any) || 'all',
    adminId: (sp.admin as any) || 'all',
    from: sp.from || undefined,
    to: sp.to || undefined,
    page,
  })

  const pages = Math.max(1, Math.ceil(total / perPage))
  const fromN = total === 0 ? 0 : (page - 1) * perPage + 1
  const toN = Math.min(page * perPage, total)
  const qs = (p: number) => {
    const u = new URLSearchParams()
    if (sp.q) u.set('q', sp.q)
    if (sp.resource && sp.resource !== 'all') u.set('resource', sp.resource)
    if (sp.action && sp.action !== 'all') u.set('action', sp.action)
    if (sp.admin && sp.admin !== 'all') u.set('admin', sp.admin)
    if (sp.from) u.set('from', sp.from)
    if (sp.to) u.set('to', sp.to)
    u.set('page', String(p))
    return `?${u.toString()}`
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Audit log</h1>
          <p>{num(counts.all)} recorded admin actions · append-only history</p>
        </div>
        {rows.length > 0 && <AuditExport rows={rows} />}
      </header>

      <AuditToolbar counts={counts} admins={admins} />

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? (
          <div className="adm-empty">No audit entries match these filters 🍃</div>
        ) : (
          <table className="adm-table adm-audtable">
            <thead>
              <tr>
                <th>When</th>
                <th>Admin</th>
                <th>Action</th>
                <th>Target</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <AuditRowView key={r.id} r={r} />)}
            </tbody>
          </table>
        )}
      </div>

      {total > perPage && (
        <div className="adm-pager">
          <span className="muted">{fromN}–{toN} of {num(total)}</span>
          <div className="adm-pager-btns">
            {page > 1
              ? <Link href={qs(page - 1)} className="adm-pgbtn">← Prev</Link>
              : <span className="adm-pgbtn disabled">← Prev</span>}
            <span className="adm-pgnow">{page} / {pages}</span>
            {page < pages
              ? <Link href={qs(page + 1)} className="adm-pgbtn">Next →</Link>
              : <span className="adm-pgbtn disabled">Next →</span>}
          </div>
        </div>
      )}
    </>
  )
}
