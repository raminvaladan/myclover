import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listTickets, listSupportCategoriesAdmin, type StatusFilter, type AssigneeFilter } from '@/lib/admin/support'
import type { SupportPriority } from '@/lib/support'
import { ago } from '../ui'
import SupportQueueToolbar from './SupportQueueToolbar'

export const dynamic = 'force-dynamic'

const STATUS_LABEL: Record<string, string> = {
  open: 'Open', in_progress: 'In progress', waiting_user: 'Awaiting user', resolved: 'Resolved', closed: 'Closed',
}

export default async function AdminSupportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const { admin } = await requireCapability('support.view')
  const sp = await searchParams
  const page = Math.max(1, Number(sp.page || 1) || 1)
  const status = (sp.status as StatusFilter) || 'active'
  const priority = (sp.priority as SupportPriority | 'all') || 'all'
  const assignee = (sp.assignee as AssigneeFilter) || 'all'
  const category = sp.category || 'all'
  const q = sp.q || ''

  const [list, cats] = await Promise.all([
    listTickets({ status, priority, assignee, categoryId: category, q, page, viewerId: admin.id }),
    listSupportCategoriesAdmin(),
  ])
  const { rows, total, perPage, counts } = list
  const pages = Math.max(1, Math.ceil(total / perPage))
  const fromN = total === 0 ? 0 : (page - 1) * perPage + 1
  const toN = Math.min(page * perPage, total)
  const qs = (pg: number) => {
    const u = new URLSearchParams()
    if (status !== 'active') u.set('status', status)
    if (priority !== 'all') u.set('priority', priority)
    if (assignee !== 'all') u.set('assignee', assignee)
    if (category !== 'all') u.set('category', category)
    if (q) u.set('q', q)
    u.set('page', String(pg))
    return `?${u.toString()}`
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Support</h1>
          <p>Triage the queue, answer users, and leave notes for other admins.</p>
        </div>
        <Link href="/admin/support/categories" className="adm-btn ghost">Manage categories</Link>
      </header>

      <SupportQueueToolbar counts={counts} categories={cats.map((c) => ({ id: c.id, name: c.name }))} />

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? (
          <div className="adm-empty">No tickets match these filters 🍃</div>
        ) : (
          <table className="adm-table adm-utable">
            <thead>
              <tr>
                <th>#</th><th>Subject</th><th>User</th><th>Category</th>
                <th>Priority</th><th>Status</th><th>Assignee</th><th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="muted">#{r.ticketNumber}</td>
                  <td>
                    <Link href={`/admin/support/${r.id}`} className="adm-tlink">{r.subject}</Link>
                    {r.awaitingReply && <span className="adm-dotnew" title="Awaiting reply" />}
                  </td>
                  <td>
                    <Link href={`/admin/users/${r.reporter.id}`} className="adm-ucell">
                      {r.reporter.avatarUrl
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img className="adm-uav" src={r.reporter.avatarUrl} alt="" />
                        : <div className="adm-uav fallback">{r.reporter.name.charAt(0).toUpperCase()}</div>}
                      <span className="adm-ucell-txt">
                        <span className="adm-ucell-name">{r.reporter.name}</span>
                        {r.reporter.username && <span className="adm-ucell-sub">@{r.reporter.username}</span>}
                      </span>
                    </Link>
                  </td>
                  <td className="muted">{r.categoryName || '—'}</td>
                  <td><span className={`adm-prio ${r.priority}`}>{r.priority}</span></td>
                  <td><span className={`adm-pill st-${r.status}`}>{STATUS_LABEL[r.status]}</span></td>
                  <td className="muted">{r.assignee?.name || '—'}</td>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{ago(r.lastMessageAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {total > perPage && (
        <div className="adm-pager">
          <span className="muted">{fromN}–{toN} of {total}</span>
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
