import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import { getAuctionDetail } from '@/lib/admin/marketplace-console'
import { trx, num, fmtDateTime, ago } from '../../../ui'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Auction · Marketplace · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

const BID_PILL: Record<string, string> = {
  active: 'active', outbid: '', retracted: 'refunded', won: 'active', lost: '',
}
const LEDGER_LABEL: Record<string, string> = {
  bid_hold: 'hold', capture: 'captured', commission: 'commission',
}
const OFFER_PILL: Record<string, string> = {
  offered: 'drawing', accepted: 'active', declined: '', expired: '', failed: 'bad',
}

/** Module-level, like `ago()` in ui.tsx — not a clock read inside a component's render. */
const isPast = (iso: string) => new Date(iso).getTime() < Date.now()

/**
 * `/admin/marketplace/auctions/[id]` — one auction, with everything needed to resolve it by hand.
 *
 * ⚠️ Its own `requireCapability`, per AD1's rule.
 *
 * ── What this page is really for ────────────────────────────────────────────────────────────────
 * Reading an auction is the easy half. The hard half is the **capture panel**: when a payment's
 * outcome came back unknown, the transaction row keeps its claim and no code will touch it again, so
 * a person has to take the hash to the chain and decide. Everything that decision needs — the amount,
 * the transaction's state, the hash, how many attempts have been made and what the last error said —
 * is on this page, because before AD2 it was in the database and nowhere else.
 *
 * 🩸 **Read-only, deliberately.** The obvious next button is "retry the capture", and it is exactly
 * the button that must not exist yet: the reason the sweeper refuses to retry is that the transfer
 * MAY have landed, and a button does not know any more than the sweeper does. Resolving one means
 * looking at the chain first — so this page hands over the hash and stops.
 */
export default async function AuctionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireCapability('marketplace.view')
  const { id } = await params
  const a = await getAuctionDetail(id)
  if (!a) notFound()

  const price = a.winningBidSun ?? a.currentBidSun ?? a.startPriceSun
  const fee = Math.floor((a.winningBidSun ?? 0) * a.commissionPercent / 100)

  return (
    <>
      <Link href="/admin/marketplace/auctions" className="adm-back">← Back to auctions</Link>
      <header className="adm-head">
        <div>
          <h1>{a.productTitle || '(untitled)'}</h1>
          <p>
            <span className="adm-pill">{a.status}</span>{' '}
            {a.sellerName ?? '—'} · {a.network} · {a.bidCount} {a.bidCount === 1 ? 'bid' : 'bids'}
          </p>
        </div>
      </header>

      {/* ═══════════ the capture — the reason this page exists ═══════════ */}
      {(a.status === 'settling' || a.captureAttempts > 0 || a.captureTx) && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h">
            <h3>Payment</h3>
            <span>{a.captureAttempts} {a.captureAttempts === 1 ? 'attempt' : 'attempts'}</span>
          </div>

          {a.status === 'settling' && a.captureTx && a.captureTx.status !== 'completed' && (
            <div className="adm-warn">
              <b>This payment has not confirmed, and nothing will retry it.</b> The platform could not
              read the outcome, and a transfer whose outcome is unknown may still have landed — so
              re-sending it would risk charging the winner twice. <b>Check the hash below on the
              explorer first.</b> If it landed, the reconciler will pick it up on its next pass once
              the chain answers; if it provably reverted, it will be failed and the item offered to the
              next bidder automatically.
            </div>
          )}

          <table className="adm-table">
            <tbody>
              <tr>
                <td>Owed by</td>
                <td>{a.winnerName ?? <span className="muted">nobody — the claim was released</span>}</td>
              </tr>
              <tr>
                <td>Amount</td>
                <td className="num">{trx(price / 1e6)} TRX</td>
              </tr>
              <tr>
                <td>Split at {a.commissionPercent}%</td>
                <td className="muted">
                  {a.winningBidSun
                    ? <>{trx((a.winningBidSun - fee) / 1e6)} to the seller · {trx(fee / 1e6)} commission</>
                    : '—'}
                  {' — '}snapshotted on the auction, never read live from the fee console
                </td>
              </tr>
              <tr>
                <td>Reserved right now</td>
                <td className="num">
                  {a.liveHoldSun > 0 ? `${trx(a.liveHoldSun / 1e6)} TRX` : <span className="muted">nothing</span>}
                </td>
              </tr>
              <tr>
                <td>Transaction</td>
                <td>
                  {a.captureTx ? (
                    <>
                      <span className={`adm-pill ${a.captureTx.status === 'completed' ? 'active' : 'drawing'}`}>
                        {a.captureTx.status}
                      </span>{' '}
                      {a.captureTx.txHash
                        ? <code className="mono" style={{ fontSize: '.74rem' }}>{a.captureTx.txHash}</code>
                        : <span className="adm-bad">no hash — the broadcast reply was lost</span>}
                      <br />
                      <span className="muted" style={{ fontSize: '.74rem' }}>
                        opened {fmtDateTime(a.captureTx.createdAt)}
                      </span>
                    </>
                  ) : (
                    <span className="muted">none — nothing has been sent</span>
                  )}
                </td>
              </tr>
              {a.captureError && (
                <tr>
                  <td>Last error</td>
                  <td className="adm-bad">{a.captureError}</td>
                </tr>
              )}
              <tr>
                <td>Escrow</td>
                <td>
                  {a.escrowId
                    ? <Link className="adm-tlink mono" style={{ fontSize: '.76rem' }} href="/admin/marketplace/escrows?status=all">{a.escrowId.slice(0, 8)} — open</Link>
                    : <span className="muted">not opened — an escrow is only created once the payment confirms</span>}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* ═══════════ the terms ═══════════ */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Terms</h3><span>{a.network}</span></div>
        <table className="adm-table">
          <tbody>
            <tr><td>Opening price</td><td className="num">{trx(a.startPriceSun / 1e6)} TRX</td></tr>
            <tr>
              <td>Reserve</td>
              <td>
                {/* 🎯 met / unmet, never the NUMBER. It is computed server-side in
                    `getAuctionDetail` precisely so the figure itself never reaches a payload —
                    a reserve whose value is readable is not a reserve, and an admin page is not
                    an exception worth making. */}
                {!a.hasReserve
                  ? <span className="muted">none</span>
                  : a.reserveMet
                    ? <span className="adm-ok">met</span>
                    : <span className="adm-bad">not met</span>}
              </td>
            </tr>
            <tr><td>Commission</td><td>{a.commissionPercent}% <span className="muted">— snapshotted at listing</span></td></tr>
            <tr>
              <td>Clock</td>
              <td>
                {a.endedAt
                  ? <>ended {fmtDateTime(a.endedAt)}</>
                  : <>{isPast(a.endsAt) ? 'closed at ' : 'ends '}{fmtDateTime(a.endsAt)}</>}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ═══════════ second chances ═══════════ */}
      {a.offers.length > 0 && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Second-chance offers</h3><span>{num(a.offers.length)}</span></div>
          <table className="adm-table">
            <thead>
              <tr><th>Offered to</th><th style={{ textAlign: 'right' }}>At</th><th>State</th><th>Deadline</th></tr>
            </thead>
            <tbody>
              {a.offers.map((o) => (
                <tr key={o.id}>
                  <td>{o.userName ?? '—'}</td>
                  <td className="num">{trx(o.amountSun / 1e6)}</td>
                  <td><span className={`adm-pill ${OFFER_PILL[o.status] ?? ''}`}>{o.status}</span></td>
                  <td className="muted" title={fmtDateTime(o.dueAt)}>
                    {o.respondedAt ? `answered ${ago(o.respondedAt)}` : `${isPast(o.dueAt) ? 'lapsed ' : 'due '}${ago(o.dueAt)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
            Offered at <b>least(their authorised maximum, the last hammer price)</b>, so a cascade can
            only ever get cheaper. Each member can be asked <b>once per auction, ever</b> — that is what
            stops the chain circling. Their coin was never reserved, so accepting is a real spend they
            are free to refuse.
          </p>
        </div>
      )}

      {/* ═══════════ the money ledger ═══════════ */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Ledger</h3><span>{num(a.ledger.length)}</span></div>
        {a.ledger.length === 0 ? (
          <div className="adm-empty">Nothing has been reserved on this auction 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Entry</th><th>Whose</th><th style={{ textAlign: 'right' }}>Amount</th><th>Released</th><th>When</th></tr>
            </thead>
            <tbody>
              {a.ledger.map((l) => (
                <tr key={l.id}>
                  <td><span className="adm-pill">{LEDGER_LABEL[l.kind] ?? l.kind}</span></td>
                  {/* A commission row has no user by construction (`auction_ledger_commission_has_no_user`). */}
                  <td>{l.userName ?? <span className="muted">the platform</span>}</td>
                  <td className="num">{trx(l.amountSun / 1e6)}</td>
                  <td className="muted">
                    {l.kind !== 'bid_hold'
                      ? '—'
                      : l.releasedAt
                        ? ago(l.releasedAt)
                        : <span className="adm-bad">still held</span>}
                  </td>
                  <td className="muted" title={fmtDateTime(l.createdAt)}>{ago(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          Append-only. A hold reserves coin without moving it — releasing one is a timestamp, not a
          transfer. <b>Only the top bidder ever holds funds</b>, and a sold auction keeps that hold
          until the capture confirms on chain.
        </p>
      </div>

      {/* ═══════════ the book ═══════════ */}
      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Bids</h3><span>{num(a.bids.length)}</span></div>
        {a.bids.length === 0 ? (
          <div className="adm-empty">Nobody bid 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Bidder</th><th style={{ textAlign: 'right' }}>Board</th><th style={{ textAlign: 'right' }}>Authorised</th><th>State</th><th>When</th></tr>
            </thead>
            <tbody>
              {a.bids.map((b) => (
                <tr key={b.id}>
                  <td>{b.bidderName ?? '—'}</td>
                  <td className="num">{trx(b.amountSun / 1e6)}</td>
                  {/* The authorised MAXIMUM. Public surfaces never show one bidder's ceiling to
                      another — an admin resolving a settlement needs it, and it stops here. */}
                  <td className="num">{trx(b.maxSun / 1e6)}</td>
                  <td><span className={`adm-pill ${BID_PILL[b.status] ?? ''}`}>{b.status}</span></td>
                  <td className="muted" title={fmtDateTime(b.createdAt)}>{ago(b.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          🎯 <b>A capture is owed while the winner’s own bid still says <code>won</code>.</b> That single
          condition is what the settlement sweeper tests — a failed capture marks it <code>lost</code>
          and the work disappears; an accepted second chance marks the next bidder’s <code>won</code>
          and it comes back. If this table and the auction’s state ever disagree, this table is the one
          the machine believes.
        </p>
      </div>
    </>
  )
}
