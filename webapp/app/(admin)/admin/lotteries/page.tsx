import Link from 'next/link'
import { listLotteries, type LotteryRow } from '@/lib/admin/lotteries'
import { requireCapability } from '@/lib/admin/guard'
import { num, usdt, fmtDate, ago } from '../ui'
import LotteriesToolbar from './LotteriesToolbar'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

export default async function AdminLotteriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  await requireCapability('lotteries.view')
  const sp = await searchParams
  const page = Math.max(1, Number(sp.page || 1) || 1)
  const { rows, total, perPage, counts } = await listLotteries({
    search: sp.q || '',
    status: (sp.status as any) || 'all',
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
    if (sp.sort && sp.sort !== 'recent') u.set('sort', sp.sort)
    u.set('page', String(p))
    return `?${u.toString()}`
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Lotteries</h1>
          <p>{num(counts.all)} total · {num(counts.active)} active · {num(counts.pinned)} pinned · {num(counts.hidden)} hidden</p>
        </div>
      </header>

      <LotteriesToolbar counts={counts} />

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? (
          <div className="adm-empty">No lotteries match these filters 🍃</div>
        ) : (
          <table className="adm-table adm-utable">
            <thead>
              <tr>
                <th>Lottery</th>
                <th>Status</th>
                <th>Creator</th>
                <th style={{ textAlign: 'right' }}>Price</th>
                <th style={{ textAlign: 'right' }}>Collected</th>
                <th style={{ textAlign: 'right' }}>Tickets</th>
                <th>Ends</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l: LotteryRow) => (
                <tr key={l.id}>
                  <td>
                    <Link href={`/admin/lotteries/${l.id}`} className="adm-ucell">
                      <span className="adm-ucell-txt">
                        <span className="adm-ucell-name">
                          {l.pinned && <span className="adm-flag freeze" title="Pinned to top">📌</span>}
                          {l.title || 'Untitled'}
                          {l.hidden && <span className="adm-flag block" title="Hidden from public">🚫</span>}
                        </span>
                        <span className="adm-ucell-sub">{l.type === 'target_based' ? '🎯 Target' : '⏰ Timed'} · {l.winnerCount} winner{l.winnerCount === 1 ? '' : 's'} · {ago(l.createdAt)}</span>
                      </span>
                    </Link>
                  </td>
                  <td><span className={`adm-pill ${l.status}`}>{l.status}</span></td>
                  <td className="muted">{l.creator}</td>
                  <td className="num">{usdt(l.ticketPriceUsdt)} <span className="muted">USD</span></td>
                  <td className="num">{usdt(l.collectedUsdt)}{l.type === 'target_based' && l.targetNative ? <span className="muted">/{usdt(l.targetNative)}</span> : ''} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                  <td className="num">{num(l.ticketsSold)}{l.maxTickets ? <span className="muted">/{num(l.maxTickets)}</span> : ''}</td>
                  <td className="muted">{fmtDate(l.endsAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {total > perPage && (
        <div className="adm-pager">
          <span className="muted">{from}–{to} of {num(total)}</span>
          <div className="adm-pager-btns">
            {page > 1 ? <Link href={qs(page - 1)} className="adm-pgbtn">← Prev</Link> : <span className="adm-pgbtn disabled">← Prev</span>}
            <span className="adm-pgnow">{page} / {pages}</span>
            {page < pages ? <Link href={qs(page + 1)} className="adm-pgbtn">Next →</Link> : <span className="adm-pgbtn disabled">Next →</span>}
          </div>
        </div>
      )}
    </>
  )
}
