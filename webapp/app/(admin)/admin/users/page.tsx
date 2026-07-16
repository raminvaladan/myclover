import Link from 'next/link'
import { listUsers, type UserRow } from '@/lib/admin/users'
import { requireCapability } from '@/lib/admin/guard'
import { num, usdt, fmtDate, ago } from '../ui'
import UsersToolbar from './UsersToolbar'
import CountryTag from '@/components/CountryTag'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

function Avatar({ url, name }: { url: string | null; name: string }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="adm-uav" src={url} alt="" />
  }
  return <div className="adm-uav fallback">{(name || '?').charAt(0).toUpperCase()}</div>
}

const RolePill = ({ role }: { role: string }) =>
  <span className={`adm-rolepill ${role}`}>{role}</span>

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  await requireCapability('users.view')
  const sp = await searchParams
  const page = Math.max(1, Number(sp.page || 1) || 1)
  const { rows, total, perPage, counts } = await listUsers({
    search: sp.q || '',
    status: (sp.status as any) || 'all',
    role: (sp.role as any) || 'all',
    sort: (sp.sort as any) || 'recent',
    page,
  })

  const pages = Math.max(1, Math.ceil(total / perPage))
  const from = total === 0 ? 0 : (page - 1) * perPage + 1
  const to = Math.min(page * perPage, total)
  const qs = (p: number) => {
    const u = new URLSearchParams()
    if (sp.q) u.set('q', sp.q)
    if (sp.status && sp.status !== 'all') u.set('status', sp.status)
    if (sp.role && sp.role !== 'all') u.set('role', sp.role)
    if (sp.sort && sp.sort !== 'recent') u.set('sort', sp.sort)
    u.set('page', String(p))
    return `?${u.toString()}`
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Users</h1>
          <p>{num(counts.all)} accounts · {num(counts.creators)} creators · {num(counts.active)} active</p>
        </div>
      </header>

      <UsersToolbar counts={counts} />

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? (
          <div className="adm-empty">No users match these filters 🍃</div>
        ) : (
          <table className="adm-table adm-utable">
            <thead>
              <tr>
                <th>User</th>
                <th>Country</th>
                <th>Role</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Lotteries</th>
                <th style={{ textAlign: 'right' }}>Tickets</th>
                <th style={{ textAlign: 'right' }}>Wins</th>
                <th style={{ textAlign: 'right' }}>Points</th>
                <th>Last login</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u: UserRow) => {
                const name = u.display_name || u.username || 'Unnamed'
                return (
                  <tr key={u.id}>
                    <td>
                      <Link href={`/admin/users/${u.id}`} className="adm-ucell">
                        <Avatar url={u.avatar_url} name={name} />
                        <span className="adm-ucell-txt">
                          <span className="adm-ucell-name">
                            {name}
                            {u.frozenUsdt > 0 && <span className="adm-flag freeze" title={`Frozen ${usdt(u.frozenUsdt)} ${PLATFORM_NATIVE_SYMBOL}`}>❄</span>}
                            {u.withdrawalDisabled && <span className="adm-flag block" title="Withdrawals disabled">⊘</span>}
                          </span>
                          {/* Email is the line that identifies a user to an admin — it's what
                              support tickets, payment disputes and password resets are keyed by,
                              and it's unique where a display name isn't. Falls back to the handle,
                              then a short id, so a row is never left with a blank subtitle.
                              The title carries what the cell can't: the full address when it's
                              clamped, plus the @handle this line used to show. */}
                          <span className="adm-ucell-sub" title={[u.email, u.username && `@${u.username}`].filter(Boolean).join(' · ') || undefined}>
                            {u.email || (u.username ? `@${u.username}` : u.id.slice(0, 8))}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td><CountryTag code={u.country} /></td>
                    <td><RolePill role={u.role} /></td>
                    <td><span className={`adm-pill ${u.status}`}>{u.status}</span></td>
                    <td className="num">{num(u.lotteries)}</td>
                    <td className="num">{num(u.participations)}</td>
                    <td className="num">{num(u.wins)}</td>
                    <td className="num">{num(u.points)}</td>
                    <td>
                      <span title={fmtDate(u.lastLoginAt)} className="muted">{ago(u.lastLoginAt)}</span>
                      {u.loginCount > 0 && <span className="adm-ucell-sub"> · {num(u.loginCount)}×</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {total > perPage && (
        <div className="adm-pager">
          <span className="muted">{from}–{to} of {num(total)}</span>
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
