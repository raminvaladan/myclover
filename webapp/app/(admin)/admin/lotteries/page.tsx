import Link from 'next/link'
import { listLotteries, type LotteryRow } from '@/lib/admin/lotteries'
import { requireCapability } from '@/lib/admin/guard'
import { num, usdt, fmtDate, ago } from '../ui'
import AdminTable, { type AdminColumn } from '../AdminTable'
import AdminPager from '../AdminPager'
import LotteriesToolbar from './LotteriesToolbar'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

/**
 * /admin/lotteries — the proof case for the AD1 primitives.
 *
 * This page used to hand-roll the panel wrapper, the empty state, the `<table>`, the `qs()` query
 * builder and the pager. It is the first consumer of `AdminTable` / `AdminPager` on purpose: the
 * point of extracting primitives before building the marketplace consoles is to find out whether
 * they actually fit a real page while there is still only one caller to change.
 */

const COLUMNS: AdminColumn<LotteryRow>[] = [
  {
    key: 'lottery',
    header: 'Lottery',
    render: (l) => (
      <Link href={`/admin/lotteries/${l.id}`} className="adm-ucell">
        <span className="adm-ucell-txt">
          <span className="adm-ucell-name">
            {l.pinned && <span className="adm-flag freeze" title="Pinned to top">📌</span>}
            {l.title || 'Untitled'}
            {l.hidden && <span className="adm-flag block" title="Hidden from public">🚫</span>}
          </span>
          <span className="adm-ucell-sub">
            {l.type === 'target_based' ? '🎯 Target' : '⏰ Timed'} · {l.winnerCount} winner{l.winnerCount === 1 ? '' : 's'} · {ago(l.createdAt)}
          </span>
        </span>
      </Link>
    ),
  },
  { key: 'status', header: 'Status', render: (l) => <span className={`adm-pill ${l.status}`}>{l.status}</span> },
  { key: 'creator', header: 'Creator', cellClass: 'muted', render: (l) => l.creator },
  {
    key: 'price', header: 'Price', align: 'right',
    render: (l) => <>{usdt(l.ticketPriceUsdt)} <span className="muted">USD</span></>,
  },
  {
    key: 'collected', header: 'Collected', align: 'right',
    render: (l) => (
      <>
        {usdt(l.collectedUsdt)}
        {l.type === 'target_based' && l.targetNative ? <span className="muted">/{usdt(l.targetNative)}</span> : ''}
        {' '}<span className="muted">{PLATFORM_NATIVE_SYMBOL}</span>
      </>
    ),
  },
  {
    key: 'tickets', header: 'Tickets', align: 'right',
    render: (l) => <>{num(l.ticketsSold)}{l.maxTickets ? <span className="muted">/{num(l.maxTickets)}</span> : ''}</>,
  },
  { key: 'ends', header: 'Ends', cellClass: 'muted', render: (l) => fmtDate(l.endsAt) },
]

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

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Lotteries</h1>
          {/* The chip counts now answer "how many rows will I get if I click this", which means they
              narrow with the search. So the summary must stop saying "total" while a search is
              active — it would be describing the matches, not the platform. */}
          <p>
            {sp.q
              ? <>{num(counts.all)} matching “{sp.q}” · {num(counts.active)} active</>
              : <>{num(counts.all)} total · {num(counts.active)} active · {num(counts.pinned)} pinned · {num(counts.hidden)} hidden</>}
          </p>
        </div>
      </header>

      <LotteriesToolbar counts={counts} />

      <AdminTable
        columns={COLUMNS}
        rows={rows}
        rowKey={(l) => l.id}
        empty="No lotteries match these filters 🍃"
      />

      <AdminPager page={page} perPage={perPage} total={total} params={sp} />
    </>
  )
}
