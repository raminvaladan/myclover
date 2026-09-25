import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLotteryDetail } from '@/lib/admin/lotteries'
import { num, usdt, fmtDate, fmtDateTime, ago } from '../../ui'
import LotteryActions from './LotteryActions'
import LotteryComments from './LotteryComments'
import { getActiveNetworkCode } from '@/lib/admin/network'
import { requireCapability } from '@/lib/admin/guard'
import { explorerTxUrl } from '@/lib/network'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { formatInZone } from '@/lib/tz'

export const dynamic = 'force-dynamic'

function Stat({ label, value, unit, gold }: { label: string; value: string; unit?: string; gold?: boolean }) {
  return (
    <div className="adm-ministat">
      <span className="adm-ministat-l">{label}</span>
      <span className={`adm-ministat-v ${gold ? 'gold' : ''}`}>{value}{unit && <i>{unit}</i>}</span>
    </div>
  )
}

export default async function AdminLotteryDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await requireCapability('lotteries.view')
  const d = await getLotteryDetail(id)
  const net = await getActiveNetworkCode()
  if (!d) notFound()

  const bal = d.money.wallet.balance
  // reconciliation: what the wallet should still hold vs what's actually on-chain
  const expectedRemaining = Math.max(0, d.money.collectedUsdt - d.money.paidOutUsdt)
  const mismatch = bal ? bal.usdt - expectedRemaining : 0

  return (
    <>
      <Link href="/admin/lotteries" className="adm-back">← Back to lotteries</Link>

      {/* header */}
      <header className="adm-uhead">
        <div className="adm-uhead-id">
          {d.coverImage
            // eslint-disable-next-line @next/next/no-img-element
            ? <img className="adm-uhead-av" src={d.coverImage} alt="" />
            : <div className="adm-uhead-av fallback">🎰</div>}
          <div>
            <div className="adm-uhead-name">
              {d.title || 'Untitled'}
              <span className={`adm-pill ${d.status}`}>{d.status}</span>
              {d.pinned && <span className="adm-flag freeze">📌 pinned</span>}
              {d.hidden && <span className="adm-flag block">🚫 hidden</span>}
            </div>
            <div className="adm-uhead-sub">
              <span>by <Link className="adm-tlink" href={`/admin/users/${d.creatorId}`}>{d.creator}</Link></span>
              {d.category && <span>· {d.category}</span>}
              <span>· <a className="adm-tlink" href={`/lottery/${d.id}`} target="_blank" rel="noreferrer">public page ↗</a></span>
            </div>
            {d.description && <p className="adm-uhead-bio">{d.description}</p>}
          </div>
        </div>
        <dl className="adm-uhead-facts">
          <div><dt>Share code</dt><dd className="mono">{d.shareCode || '—'}</dd></div>
          <div><dt>Created</dt><dd>{fmtDate(d.createdAt)}</dd></div>
          <div><dt>Ends</dt><dd>{d.endsAt ? formatInZone(d.endsAt, d.timezone, 'en-GB') : '—'}</dd></div>
          {d.drawnAt && <div><dt>Drawn</dt><dd>{fmtDateTime(d.drawnAt)}</dd></div>}
          <div><dt>Views</dt><dd>{num(d.views)}</dd></div>
        </dl>
      </header>

      <LotteryActions
        lotteryId={d.id}
        creatorId={d.creatorId}
        title={d.title}
        description={d.description}
        ticketPriceUsdt={d.ticketPriceUsdt}
        endsAt={d.endsAt}
        timezone={d.timezone}
        coverImage={d.coverImage}
        pinned={d.pinned}
        hidden={d.hidden}
        status={d.status}
      />

      {/* money + config */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Money</h3><span>{PLATFORM_NATIVE_SYMBOL}</span></div>
          <div className="adm-ministats">
            <Stat label="Collected" value={usdt(d.money.collectedUsdt)} unit={PLATFORM_NATIVE_SYMBOL} gold />
            <Stat label="Prize pool" value={usdt(d.money.prizePoolUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Platform fee" value={usdt(d.money.platformFeeUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Creator fee" value={usdt(d.money.creatorFeeUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Paid out" value={usdt(d.money.paidOutUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Tickets" value={num(d.participants.length)} />
            {d.giftCount > 0 && <Stat label="Gifted" value={num(d.giftCount)} />}
          </div>
          <div className="adm-wallet-addr" style={{ marginTop: '.7rem' }}>
            <span className="muted">Lottery wallet</span>
            <code>{d.money.wallet.address || '— not provisioned —'}</code>
          </div>
          {d.money.wallet.address && (
            d.money.wallet.offline ? (
              <div className="adm-warn">On-chain balance unavailable — wallet service offline</div>
            ) : (
              <>
                <div className="adm-balgrid">
                  <Stat label={`On-chain ${PLATFORM_NATIVE_SYMBOL}`} value={usdt(bal!.usdt)} unit={PLATFORM_NATIVE_SYMBOL} gold />
                </div>
                <div className={Math.abs(mismatch) > 0.5 ? 'adm-warn' : 'adm-statusline'}>
                  Reconciliation: wallet holds <b>{usdt(bal!.usdt)}</b> {PLATFORM_NATIVE_SYMBOL} · expected ≈ <b>{usdt(expectedRemaining)}</b>{' '}
                  (collected − paid out){Math.abs(mismatch) > 0.5 ? ` · ⚠ off by ${usdt(Math.abs(mismatch))}` : ' · ✓ matches'}
                </div>
              </>
            )
          )}
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Configuration</h3><span>{d.type.replace('_', ' ')}</span></div>
          <div className="adm-ministats">
            <Stat label="Ticket price" value={usdt(d.ticketPriceUsdt)} unit="USD" />
            {d.type === 'target_based' && d.targetNative != null && (
              <Stat label="Target" value={usdt(d.targetNative)} unit={PLATFORM_NATIVE_SYMBOL} gold />
            )}
            <Stat label="Max tickets" value={d.maxTickets ? num(d.maxTickets) : '∞'} />
            <Stat label="Winners" value={num(d.winnerCount)} />
            <Stat label="Winners %" value={`${d.fees.winners}%`} />
            <Stat label="Platform %" value={`${d.fees.platform}%`} />
            <Stat label="Creator %" value={`${d.fees.creator}%`} />
          </div>
          {d.winnersConfig.length > 0 && (
            <table className="adm-table" style={{ marginTop: '.8rem' }}>
              <thead><tr><th>Place</th><th style={{ textAlign: 'right' }}>Prize share</th></tr></thead>
              <tbody>
                {d.winnersConfig.map((w) => (
                  <tr key={w.place}><td>#{w.place}</td><td className="num">{w.percent}%</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* winners */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Winners</h3><span>{num(d.winners.length)}</span></div>
        {d.winners.length === 0 ? <div className="adm-empty">Not drawn yet</div> : (
          <>
            <table className="adm-table">
              <thead><tr><th>Place</th><th>Winner</th><th>Pool</th><th style={{ textAlign: 'right' }}>Prize</th><th>Paid</th></tr></thead>
              <tbody>
                {d.winners.map((w) => (
                  <tr key={w.place}>
                    <td>#{w.place}</td>
                    <td><Link className="adm-tlink" href={`/admin/users/${w.userId}`}>{w.name}</Link></td>
                    <td className="muted">{w.pool || '—'}</td>
                    <td className="num">{usdt(w.prizeUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL} ({w.percent}%)</span></td>
                    {/* 'sending' = broadcast, not yet confirmed on-chain (the reconciler owns it). */}
                    <td><span className={`adm-pill ${w.paid ? 'completed' : w.sending ? 'confirming' : 'pending'}`}>{w.paid ? 'paid' : w.sending ? 'sending' : 'pending'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.drawSeed && (
              <div className="adm-wallet-addr" style={{ marginTop: '.7rem' }}>
                <span className="muted">Provably-fair draw seed (SHA-256)</span>
                <code>{d.drawSeed}</code>
              </div>
            )}
          </>
        )}
      </div>

      {/* pending claims */}
      {d.pendingClaims.length > 0 && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Pending payouts / claims</h3><span>{num(d.pendingClaims.length)}</span></div>
          <table className="adm-table">
            <thead><tr><th>Kind</th><th>User</th><th>Status</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
            <tbody>
              {d.pendingClaims.map((c) => (
                <tr key={c.id}>
                  <td style={{ textTransform: 'capitalize' }}>{c.kind}</td>
                  <td className="muted">{c.user}</td>
                  <td><span className="adm-pill pending">{c.status}</span></td>
                  <td className="num">{usdt(c.amountUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="adm-grid">
        {/* participants */}
        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>Participants</h3>
            <span>{num(d.participants.length)}{d.giftCount > 0 ? ` · ${num(d.giftCount)} gifted` : ''}</span>
          </div>
          {d.participants.length === 0 ? <div className="adm-empty">None</div> : (
            <table className="adm-table">
              {/* "Paid by" is the whole point of this column: the USER column is who holds the ticket and
                  who can win, which for a gift is not who spent the coin. Without it an operator reading
                  this table cannot tell the two apart at all. */}
              <thead><tr><th>#</th><th>User</th><th>Paid by</th><th style={{ textAlign: 'right' }}>Entries</th><th>When</th></tr></thead>
              <tbody>
                {/* keyed on the ticket number, which is unique per lottery — `userId` was the key here
                    before, and one person may hold many tickets, so a multi-ticket buyer produced
                    duplicate React keys in this table. */}
                {d.participants.map((p) => (
                  <tr key={`${p.userId}-${p.ticket}`}>
                    <td className="muted">{p.ticket}</td>
                    <td><Link className="adm-tlink" href={`/admin/users/${p.userId}`}>{p.name}</Link></td>
                    <td>
                      {p.paidBy
                        ? <span title={`${p.paidBy.name} bought this ticket for ${p.name}`}>🎁 <Link className="adm-tlink" href={`/admin/users/${p.paidBy.userId}`}>{p.paidBy.name}</Link></span>
                        : <span className="muted">self</span>}
                    </td>
                    <td className="num">{num(p.entries)}</td>
                    <td className="muted">{ago(p.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* transactions */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Transactions</h3><span>{num(d.transactions.length)}</span></div>
          {d.transactions.length === 0 ? <div className="adm-empty">None</div> : (
            <table className="adm-table">
              <thead><tr><th>Type</th><th style={{ textAlign: 'right' }}>Amount</th><th>Tx</th></tr></thead>
              <tbody>
                {d.transactions.map((t) => (
                  <tr key={t.id}>
                    <td style={{ textTransform: 'capitalize' }}>{t.type.replace(/_/g, ' ')}</td>
                    <td className="num">{usdt(t.usdt)} <span className="muted">{t.currency}</span></td>
                    <td>{t.txHash && !t.txHash.includes('_')
                      ? <a className="adm-tlink mono" href={explorerTxUrl(t.txHash, net)} target="_blank" rel="noreferrer">{t.txHash.slice(0, 8)}…</a>
                      : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* comments (with moderation) */}
      <LotteryComments lotteryId={d.id} comments={d.comments} />
    </>
  )
}
