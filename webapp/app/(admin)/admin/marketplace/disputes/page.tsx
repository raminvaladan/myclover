import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listDisputes } from '@/lib/admin/marketplace'
import AdminTable, { type AdminColumn } from '../../AdminTable'
import AdminPager from '../../AdminPager'
import type { DisputeRow } from '@/lib/admin/marketplace'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Delivery disputes · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

const PER_PAGE = 25

/**
 * `/admin/marketplace/disputes` — the arbitration queue (marketplace M4).
 *
 * ⚠️ **Its own `requireCapability`.** The admin layout proves you are an admin; it does not read your
 * grants, so a page that relied on the sidebar hiding its link would be reachable by URL with the
 * capability blocked. That was a live hole on three admin pages before AD1 closed it, and every new
 * admin page has to close it for itself.
 *
 * Built on the AD1 primitives (`AdminTable`, `AdminPager`) and paginated **DB-side** — the lesson
 * `listLotteries` paid for by fetching every row and slicing it in JS.
 *
 * A server component: nothing here is interactive, and the verdict form lives on the detail page
 * where the evidence is.
 */
export default async function DisputesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireCapability('marketplace.view')

  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const filter = (one(sp.status) === 'resolved' ? 'resolved' : one(sp.status) === 'all' ? 'all' : 'open') as
    'open' | 'resolved' | 'all'
  const page = Math.max(1, Number(one(sp.page) ?? 1) || 1)

  const { rows, total } = await listDisputes(filter, page, PER_PAGE)

  // AdminPager copies the page's own params verbatim, and Next hands them as `string | string[]`.
  // Flattened here rather than widening the primitive's type: a repeated `?status=` is one filter to
  // this page, and the pager should carry the one it actually used.
  const pagerParams: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(sp).map(([k, v]) => [k, one(v)]),
  )

  const coin = (sun: number) => (sun / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 })

  const columns: AdminColumn<DisputeRow>[] = [
    {
      key: 'product',
      header: 'Delivery',
      render: (d) => (
        <Link href={`/admin/marketplace/disputes/${d.id}`} style={{ fontWeight: 600 }}>
          {d.productTitle || '(untitled)'}
        </Link>
      ),
    },
    {
      key: 'raised',
      header: 'Raised by',
      render: (d) => (
        <>
          {d.openedByName ?? '—'}{' '}
          <span className="muted">({d.openedRole === 'winner' ? 'winner' : 'seller'})</span>
        </>
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      cellClass: 'muted',
      // Truncated here and shown in full on the detail page: a queue is for triage, and a 2000
      // character complaint in a table cell makes the row above it unreadable.
      render: (d) => (d.reason.length > 90 ? `${d.reason.slice(0, 90)}…` : d.reason),
    },
    {
      key: 'pot',
      header: 'Pot',
      align: 'right',
      render: (d) => `${coin(d.amountSun)} ${d.network.startsWith('tron') ? 'TRX' : ''}`.trim(),
    },
    {
      key: 'age',
      header: 'Opened',
      align: 'right',
      cellClass: 'muted',
      render: (d) => new Date(d.createdAt).toISOString().slice(0, 10),
    },
    {
      key: 'state',
      header: 'State',
      render: (d) =>
        d.status === 'open'
          ? <span style={{ fontWeight: 600 }}>awaiting a verdict</span>
          : <span className="muted">{verdictWord(d.verdict)}</span>,
    },
  ]

  return (
    <div>
      <h1 className="adm-h1">Delivery disputes</h1>
      <p className="adm-sub">
        A dispute is the one delivery state with no timer: the pot stays exactly where it is until
        somebody rules. Oldest first, because that is the one that has been frozen longest.
      </p>

      {/* Filter chips — the games precedent, and a plain link each so they survive with JS off. */}
      <div className="adm-toolbar" style={{ marginBottom: '.75rem' }}>
        {(['open', 'resolved', 'all'] as const).map((f) => (
          <Link
            key={f}
            href={`/admin/marketplace/disputes?status=${f}`}
            className={`adm-chip${filter === f ? ' active' : ''}`}
          >
            {f === 'open' ? 'Awaiting a verdict' : f === 'resolved' ? 'Ruled' : 'All'}
          </Link>
        ))}
      </div>

      <AdminTable
        columns={columns}
        rows={rows}
        rowKey={(d) => d.id}
        empty={
          filter === 'open'
            ? 'No delivery is in dispute. 🍃'
            : 'Nothing matches these filters 🍃'
        }
      />

      <AdminPager page={page} perPage={PER_PAGE} total={total} params={pagerParams} />
    </div>
  )
}

function verdictWord(v: DisputeRow['verdict']): string {
  if (v === 'release_to_seller') return 'released to the seller'
  if (v === 'compensate_winner') return 'winner compensated'
  if (v === 'redraw') return 'parcel returned — re-draw'
  return '—'
}
