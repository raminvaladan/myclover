import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { getDispute } from '@/lib/admin/marketplace'
import VerdictForm from './VerdictForm'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Dispute · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

/**
 * `/admin/marketplace/disputes/[id]` — the whole record, then the verdict (marketplace M4).
 *
 * ── Reading order is the design ─────────────────────────────────────────────────────────────────
 * The complaint, then the parcel's own history, then the evidence, then the seller's record — and
 * only then the form. Somebody loses money on every verdict, so the page is arranged so that "I did
 * not have the evidence" can never be true, and so that a first mistake reads differently from a
 * fourth.
 *
 * ⚠️ Its own `requireCapability`, like every admin page. `marketplace.moderate` to READ a dispute in
 * full (it contains an accusation and a home address); `marketplace.adjudicate` to rule. An admin with
 * only the first sees everything and no form — which is the honest rendering of what they may do.
 */
export default async function DisputeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { access } = await requireCapability('marketplace.moderate')

  const d = await getDispute(id)
  if (!d) notFound()

  const canRule = canSee(access, 'marketplace.adjudicate')
  const coin = (sun: number) => (sun / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 })
  const when = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').slice(0, 16) : '—')

  return (
    <div>
      <Link href="/admin/marketplace/disputes" className="adm-back">← All disputes</Link>
      <h1 className="adm-h1">{d.productTitle || '(untitled)'}</h1>
      <p className="adm-sub">
        {d.status === 'open'
          ? 'Awaiting a verdict. The pot is frozen and no deadline is running.'
          : `Ruled ${when(d.ruledAt)}.`}
      </p>

      {/* ── the complaint ── */}
      <section className="adm-panel" style={{ marginBottom: '1rem' }}>
        <h2 className="adm-h2">The complaint</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Raised by <strong>{d.openedByName ?? '—'}</strong> ({d.openedRole}) on {when(d.createdAt)}
        </p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{d.reason}</p>
      </section>

      {/* ── the parcel, and the money behind it ── */}
      <section className="adm-panel" style={{ marginBottom: '1rem' }}>
        <h2 className="adm-h2">The parcel</h2>
        <dl className="adm-dl">
          <dt>Seller</dt><dd>{d.sellerName ?? d.sellerId}</dd>
          <dt>Winner</dt><dd>{d.winnerName ?? d.winnerId}</dd>
          <dt>Delivery state</dt><dd>{d.fulfilmentStatus}</dd>
          <dt>Address given</dt><dd>{when(d.addressProvidedAt)}</dd>
          <dt>Posted</dt><dd>{when(d.shippedAt)}</dd>
          <dt>Tracking</dt>
          <dd>
            {d.trackingNumber
              ? `${d.trackingCarrier ? `${d.trackingCarrier} · ` : ''}${d.trackingNumber}`
              : <span className="muted">none — the seller never entered one</span>}
          </dd>
          <dt>Sent to</dt>
          <dd>
            {d.address
              ? [d.address.recipient, d.address.line1, d.address.line2, d.address.city,
                 d.address.state, d.address.postal_code, d.address.country]
                  .filter(Boolean).join(', ')
              : <span className="muted">no address was ever given</span>}
          </dd>
          <dt>Pot</dt>
          <dd>
            {coin(d.amountSun)} — seller&nbsp;{coin(d.sellerShareSun)} · platform&nbsp;{coin(d.platformFeeSun)}
            <span className="muted"> (split snapshotted at draw)</span>
          </dd>
          <dt>Escrow</dt><dd>{d.escrowStatus}</dd>
        </dl>
      </section>

      {/* ── evidence ── */}
      <section className="adm-panel" style={{ marginBottom: '1rem' }}>
        <h2 className="adm-h2">Evidence</h2>
        {d.evidence.length === 0 ? (
          <p className="muted">Neither side filed anything.</p>
        ) : (
          <ul className="adm-list">
            {d.evidence.map((f) => (
              <li key={f.id}>
                {/* Signed link, good for ten minutes — the bucket is private and has no read policy,
                    so this is the only way anything opens it, and it expires rather than lingering
                    in a browser history. */}
                {f.url
                  ? <a href={f.url} target="_blank" rel="noreferrer">{f.fileName}</a>
                  : <span>{f.fileName}</span>}
                <span className="muted">
                  {' '}— {f.uploadedRole}, {when(f.createdAt)}, {Math.round(f.sizeBytes / 1024)} KB
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── the seller's record: a first mistake is not a fourth ── */}
      <section className="adm-panel" style={{ marginBottom: '1rem' }}>
        <h2 className="adm-h2">This seller&rsquo;s delivery record</h2>
        <dl className="adm-dl">
          <dt>Delivered</dt><dd>{d.sellerStats.delivered}</dd>
          <dt>Failed</dt><dd>{d.sellerStats.failed}</dd>
          <dt>Disputes lost</dt><dd>{d.sellerStats.disputedLost}</dd>
          <dt>Strikes</dt><dd>{d.sellerStats.strikes}</dd>
          <dt>In flight now</dt><dd>{d.sellerStats.inFlight}</dd>
        </dl>
      </section>

      {/* ── the verdict ── */}
      {d.status === 'resolved' ? (
        <section className="adm-panel">
          <h2 className="adm-h2">Verdict</h2>
          <dl className="adm-dl">
            <dt>Decision</dt>
            <dd>
              {d.verdict === 'release_to_seller' ? 'Released to the seller'
                : d.verdict === 'compensate_winner' ? 'Upheld — the winner is compensated'
                : 'The parcel came back — the lottery is drawn again'}
            </dd>
            <dt>Parcel returned?</dt><dd>{d.parcelReturned ? 'yes' : 'no'}</dd>
            {d.postageAwardSun > 0 && (<><dt>Postage awarded</dt><dd>{coin(d.postageAwardSun)}</dd></>)}
            <dt>Reason</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{d.arbiterNote}</dd>
          </dl>
        </section>
      ) : canRule ? (
        <VerdictForm disputeId={d.id} sellerShareSun={d.sellerShareSun} />
      ) : (
        <section className="adm-panel">
          <p className="muted">
            You can read this dispute but not rule on it. Ruling needs <code>marketplace.adjudicate</code>.
          </p>
        </section>
      )}
    </div>
  )
}
