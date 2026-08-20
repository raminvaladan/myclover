import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listAuctions, type AuctionRow, type AuctionFilter } from '@/lib/admin/marketplace-console'
import AdminTable, { type AdminColumn } from '../../AdminTable'
import AdminPager from '../../AdminPager'
import { trx, fmtDateTime, ago } from '../../ui'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Auctions · Marketplace · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

const PER_PAGE = 25

const PILL: Record<string, string> = {
  draft: '', scheduled: 'drawing', live: 'active', ended: 'drawing',
  settling: 'sealed', sold: 'active', unsold: 'refunded', cancelled: 'bad',
}

/**
 * `/admin/marketplace/auctions` — the auction console (AD2).
 *
 * ⚠️ Its own `requireCapability`, per AD1's rule.
 *
 * ── 🩸 Why the **Stuck** filter is the reason this page exists ──────────────────────────────────
 * A4's capture has three outcomes, not two. A refusal releases the claim and offers the item on; a
 * confirmation opens the escrow. But an **unknown** outcome — a timeout, a dropped reply, an
 * ambiguous broadcast — keeps its claim on purpose, because re-sending a transfer that may already
 * have landed is how one auction charges two people. The sweeper therefore will not retry it, by
 * design, and **nothing moves until a person resolves it against the chain**.
 *
 * That is correct behaviour with no surface at all before this page. `?status=stuck` is that surface.
 */
export default async function AuctionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireCapability('marketplace.view')

  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const raw = one(sp.status)
  const filter: AuctionFilter =
    raw === 'settling' || raw === 'stuck' || raw === 'done' || raw === 'all' ? raw : 'live'
  const page = Math.max(1, Number(one(sp.page) ?? 1) || 1)

  const { rows, total } = await listAuctions(filter, page, PER_PAGE)

  const pagerParams: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(sp).map(([k, v]) => [k, one(v)]),
  )

  const columns: AdminColumn<AuctionRow>[] = [
    {
      key: 'item',
      header: 'Item',
      render: (a) => (
        <>
          <Link href={`/admin/marketplace/auctions/${a.id}`} style={{ fontWeight: 600 }}>
            {a.productTitle || '(untitled)'}
          </Link>
          <br />
          <span className="muted" style={{ fontSize: '.76rem' }}>{a.sellerName ?? '—'}</span>
        </>
      ),
    },
    {
      key: 'state',
      header: 'State',
      render: (a) => (
        <>
          <span className={`adm-pill ${PILL[a.status] ?? ''}`}>{a.status}</span>
          {a.captureAttempts > 0 && a.status === 'settling' && (
            <>
              <br />
              <span className="adm-bad" style={{ fontSize: '.72rem' }}>
                {a.captureAttempts} capture {a.captureAttempts === 1 ? 'attempt' : 'attempts'}
              </span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'price',
      header: 'Price',
      align: 'right',
      render: (a) => (
        <>
          {trx((a.winningBidSun ?? a.currentBidSun ?? a.startPriceSun) / 1e6)}
          <br />
          <span className="muted" style={{ fontSize: '.72rem', fontWeight: 400 }}>
            {a.bidCount} {a.bidCount === 1 ? 'bid' : 'bids'} · {a.commissionPercent}% fee
            {/* 🎯 Whether a reserve EXISTS, never its number — the same rule the public board keeps.
                An admin list is not a reason to start carrying it around. The detail page computes
                met/unmet server-side. */}
            {a.hasReserve && <> · reserve</>}
          </span>
        </>
      ),
    },
    {
      key: 'winner',
      header: 'Winner',
      cellClass: 'muted',
      render: (a) => <>{a.winnerName ?? '—'}</>,
    },
    {
      key: 'settlement',
      header: 'Settlement',
      render: (a) => {
        if (a.escrowId) {
          return (
            <Link className="adm-tlink" href={`/admin/marketplace/escrows?status=all`}>
              escrow open
            </Link>
          )
        }
        if (a.status === 'settling' && a.captureError) {
          return <span className="adm-bad" title={a.captureError}>{a.captureError.slice(0, 60)}</span>
        }
        if (a.status === 'settling') return <span className="muted">awaiting capture</span>
        return <span className="muted">—</span>
      },
    },
    {
      key: 'clock',
      header: 'Ends',
      cellClass: 'muted',
      render: (a) => (
        <span title={fmtDateTime(a.endedAt ?? a.endsAt)}>{ago(a.endedAt ?? a.endsAt)}</span>
      ),
    },
  ]

  const TABS: { key: AuctionFilter; label: string }[] = [
    { key: 'live', label: 'Live' },
    { key: 'settling', label: 'Settling' },
    { key: 'stuck', label: 'Stuck' },
    { key: 'done', label: 'Finished' },
    { key: 'all', label: 'All' },
  ]

  return (
    <>
      <Link href="/admin/marketplace" className="adm-back">← Back to marketplace</Link>
      <header className="adm-head">
        <div>
          <h1>Auctions</h1>
          <p>What is running, what is settling, and what needs a person</p>
        </div>
      </header>

      <div className="adm-panel adm-mb">
        <p className="adm-statusline">
          {TABS.map((t, i) => (
            <span key={t.key}>
              {i > 0 && ' · '}
              {t.key === filter
                ? <b>{t.label}</b>
                : <Link className="adm-tlink" href={`/admin/marketplace/auctions?status=${t.key}`}>{t.label}</Link>}
            </span>
          ))}
        </p>
      </div>

      {filter === 'stuck' && (
        <div className="adm-warn adm-mb">
          These auctions had a payment attempted that did not confirm. <b>Nothing will retry them.</b>{' '}
          That is deliberate: an outcome the platform could not read might still have landed on chain,
          and re-sending would take the winner’s money twice. Open one and check its transaction hash
          against the explorer before doing anything.
        </div>
      )}

      <AdminTable
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        empty={filter === 'stuck' ? 'No capture is stuck 🍃' : 'Nothing here 🍃'}
      />
      <AdminPager page={page} perPage={PER_PAGE} total={total} params={pagerParams} />
    </>
  )
}
