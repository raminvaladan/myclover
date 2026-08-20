import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listEscrows, type EscrowRow, type EscrowFilter } from '@/lib/admin/marketplace-console'
import AdminTable, { type AdminColumn } from '../../AdminTable'
import AdminPager from '../../AdminPager'
import { trx, fmtDateTime, ago } from '../../ui'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Escrows · Marketplace · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

const PER_PAGE = 25

/** Escrow state → the pill class the rest of the admin uses. */
const PILL: Record<string, string> = {
  funding: 'drawing', held: 'sealed', releasing: 'active', released: 'active',
  compensating: 'active', compensated: 'active', awaiting_redraw: 'drawing',
  refunding: 'refunded', refunded: 'refunded', failed: 'bad',
}

/** Module-level, exactly like `ago()` in ui.tsx — a plain helper rather than a clock read inside a
 *  component's render, which is what `react-hooks/purity` refuses. */
const isPast = (iso: string) => new Date(iso).getTime() < Date.now()

const FULFILMENT_LABEL: Record<string, string> = {
  awaiting_address: 'waiting for an address',
  address_provided: 'waiting to be posted',
  shipped: 'in transit',
  confirmed: 'confirmed',
  disputed: 'disputed',
  failed: 'failed',
  cash_settled: 'settled in cash',
}

/**
 * `/admin/marketplace/escrows` — every pot the marketplace is holding, and the clock on it (AD2).
 *
 * ⚠️ Its own `requireCapability`, per AD1's rule: the layout proves you are an admin, not what you
 * are allowed to see.
 *
 * ── What an operator is looking for here ────────────────────────────────────────────────────────
 * Money that has stopped moving. Every state in this machine resolves on a deadline except a dispute,
 * which deliberately stops the clock — so an escrow that is neither disputed nor advancing is the
 * thing worth finding, and the `due` column is what shows it. The rows a person actually needs are
 * reachable in one click via the **Parked** filter (`status = failed`): those are escrows an
 * on-chain leg reverted under, and nothing retries them by design.
 */
export default async function EscrowsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireCapability('marketplace.view')

  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const raw = one(sp.status)
  // 🩸 A NAME against a closed set, never a value trusted into a query. An unrecognised filter falls
  // back to the default rather than 400ing — the same rule A3's auction sort follows, and for the
  // same reason: a mangled link should show a list, not an error.
  const filter: EscrowFilter =
    raw === 'problem' || raw === 'closed' || raw === 'all' ? raw : 'open'
  const page = Math.max(1, Number(one(sp.page) ?? 1) || 1)

  const { rows, total } = await listEscrows(filter, page, PER_PAGE)

  const pagerParams: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(sp).map(([k, v]) => [k, one(v)]),
  )

  const columns: AdminColumn<EscrowRow>[] = [
    {
      key: 'item',
      header: 'Item',
      render: (e) => (
        <>
          <b>{e.productTitle || '(untitled)'}</b>
          <br />
          <span className="muted mono" style={{ fontSize: '.72rem' }}>{e.id.slice(0, 8)}</span>
          {' · '}
          {/* One escrow core, two consumers — so the row says which one funded it, and links there. */}
          {e.sourceKind === 'auction' && e.sourceId ? (
            <Link className="adm-tlink" href={`/admin/marketplace/auctions/${e.sourceId}`}>auction</Link>
          ) : e.sourceKind === 'lottery' && e.sourceId ? (
            <Link className="adm-tlink" href={`/admin/lotteries/${e.sourceId}`}>lottery</Link>
          ) : (
            <span className="muted">{e.sourceKind}</span>
          )}
        </>
      ),
    },
    {
      key: 'state',
      header: 'State',
      render: (e) => (
        <>
          <span className={`adm-pill ${PILL[e.status] ?? ''}`}>{e.status}</span>
          {e.fulfilmentStatus && (
            <>
              <br />
              <span className="muted" style={{ fontSize: '.76rem' }}>
                {FULFILMENT_LABEL[e.fulfilmentStatus] ?? e.fulfilmentStatus}
              </span>
            </>
          )}
          {e.redrawCount > 0 && (
            <>
              <br />
              <span className="muted" style={{ fontSize: '.72rem' }}>re-draw #{e.redrawCount}</span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'parties',
      header: 'Seller → winner',
      cellClass: 'muted',
      render: (e) => <>{e.sellerName ?? '—'} → {e.beneficiaryName ?? '—'}</>,
    },
    {
      key: 'pot',
      header: 'Pot',
      align: 'right',
      render: (e) => (
        <>
          {trx(e.amountSun / 1e6)}
          <br />
          <span className="muted" style={{ fontSize: '.72rem', fontWeight: 400 }}>
            {trx(e.sellerShareSun / 1e6)} seller · {trx(e.platformFeeSun / 1e6)} fee
            {e.postageAwardSun > 0 && <> · {trx(e.postageAwardSun / 1e6)} postage</>}
          </span>
        </>
      ),
    },
    {
      key: 'due',
      header: 'Deadline',
      render: (e) => {
        if (e.closedAt) return <span className="muted">closed {ago(e.closedAt)}</span>
        if (e.status === 'failed') {
          // 🩸 A parked escrow's reason IS the actionable content. It is the only cell on this table
          // that tells an operator what to do next, so it is not truncated into uselessness.
          return <span className="adm-bad">{e.failureReason || 'parked for an operator'}</span>
        }
        if (!e.dueAt) return <span className="muted">—</span>
        const late = isPast(e.dueAt)
        return (
          <span className={late ? 'adm-bad' : undefined} title={fmtDateTime(e.dueAt)}>
            {late ? 'overdue ' : 'due '}{ago(e.dueAt)}
          </span>
        )
      },
    },
    {
      key: 'age',
      header: 'Opened',
      cellClass: 'muted',
      render: (e) => <span title={fmtDateTime(e.createdAt)}>{ago(e.createdAt)}</span>,
    },
  ]

  const TABS: { key: EscrowFilter; label: string }[] = [
    { key: 'open', label: 'Open' },
    { key: 'problem', label: 'Parked' },
    { key: 'closed', label: 'Closed' },
    { key: 'all', label: 'All' },
  ]

  return (
    <>
      <Link href="/admin/marketplace" className="adm-back">← Back to marketplace</Link>
      <header className="adm-head">
        <div>
          <h1>Escrows &amp; deliveries</h1>
          <p>Every pot the marketplace is holding, and the clock running on it</p>
        </div>
      </header>

      <div className="adm-panel adm-mb">
        <p className="adm-statusline">
          {TABS.map((t, i) => (
            <span key={t.key}>
              {i > 0 && ' · '}
              {t.key === filter
                ? <b>{t.label}</b>
                : <Link className="adm-tlink" href={`/admin/marketplace/escrows?status=${t.key}`}>{t.label}</Link>}
            </span>
          ))}
        </p>
      </div>

      <AdminTable
        columns={columns}
        rows={rows}
        rowKey={(e) => e.id}
        empty={filter === 'problem' ? 'No escrow is parked 🍃' : 'Nothing here 🍃'}
      />
      <AdminPager page={page} perPage={PER_PAGE} total={total} params={pagerParams} />

      <p className="adm-statusline" style={{ marginTop: '.8rem' }}>
        🩸 <b>A deadline here belongs to the ROW, not to the settings.</b> Each one was stamped when its
        state was entered, so changing <code>address_days</code> or <code>ship_days</code> now cannot
        retroactively make a parcel late — or give a late one more time.{' '}
        <b>A dispute is the one state with no timer</b>, deliberately: “did it arrive?” is a question no
        clock can answer.
      </p>
    </>
  )
}
