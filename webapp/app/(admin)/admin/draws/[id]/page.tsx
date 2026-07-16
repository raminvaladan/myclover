import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import { getDrawDetail } from '@/lib/admin/draws'
import { explorerBlockUrl, networkFromDbValue } from '@/lib/network'
import { num, fmtDateTime, ago } from '../../ui'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import DrawControls from './DrawControls'

export const dynamic = 'force-dynamic'

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="adm-wallet-addr" style={{ marginBottom: '.6rem' }}>
      <span className="muted">{label}</span>
      <code style={{ wordBreak: 'break-all' }}>{children}</code>
    </div>
  )
}

function Stat({ label, value, unit, gold }: { label: string; value: string; unit?: string; gold?: boolean }) {
  return (
    <div className="adm-ministat">
      <span className="adm-ministat-l">{label}</span>
      <span className={`adm-ministat-v ${gold ? 'gold' : ''}`}>{value}{unit && <i>{unit}</i>}</span>
    </div>
  )
}

export default async function DrawAudit({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await requireCapability('lotteries.view')
  const d = await getDrawDetail(id)
  if (!d) notFound()

  const beaconUrl = d.beacon.blockHeight != null
    ? explorerBlockUrl(d.beacon.blockHeight, networkFromDbValue(d.beacon.network))
    : null

  return (
    <>
      <Link href="/admin/draws" className="adm-back">← Back to draws</Link>

      <header className="adm-uhead">
        <div className="adm-uhead-id">
          <div className="adm-uhead-av fallback">🎲</div>
          <div>
            <div className="adm-uhead-name">
              {d.title}
              <span className={`adm-pill ${d.status}`}>{d.status}</span>
            </div>
            <div className="adm-uhead-sub">
              <span>by <Link className="adm-tlink" href={`/admin/users/${d.creatorId}`}>{d.creator}</Link></span>
              <span>· <a className="adm-tlink" href={`/lottery/${d.id}`} target="_blank" rel="noreferrer">public page ↗</a></span>
              {d.status === 'completed' && <span>· <a className="adm-tlink" href={`/verify/${d.id}`} target="_blank" rel="noreferrer">verify ↗</a></span>}
            </div>
          </div>
        </div>
        <dl className="adm-uhead-facts">
          <div><dt>Sealed</dt><dd>{fmtDateTime(d.sealedAt)}</dd></div>
          <div><dt>Scheduled</dt><dd>{fmtDateTime(d.drawScheduledAt)}</dd></div>
          <div><dt>Drawn</dt><dd>{d.drawnAt ? fmtDateTime(d.drawnAt) : '—'}</dd></div>
          <div><dt>Frozen line</dt><dd>{num(d.participants)} tickets</dd></div>
        </dl>
      </header>

      <DrawControls lotteryId={d.id} status={d.status} pendingClaims={d.pendingClaims.length} />

      <section className="adm-grid">
        {/* provably-fair inputs */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Provably-fair inputs</h3><span>commit → reveal</span></div>
          <Fact label="Commitment — SHA256(server seed)">{d.commitment || '— not sealed —'}</Fact>
          <Fact label="Participants hash">{d.participantsHash || '—'}</Fact>
          <div className="adm-wallet-addr" style={{ marginBottom: '.6rem' }}>
            <span className="muted">Beacon block ({d.beacon.network || '—'})</span>
            <code>
              {d.beacon.blockHeight != null ? `#${num(d.beacon.blockHeight)}` : '—'}
              {beaconUrl && <> · <a className="adm-tlink" href={beaconUrl} target="_blank" rel="noreferrer">view block ↗</a></>}
            </code>
          </div>
          <Fact label="Beacon block hash">{d.beacon.blockHash || '— not final yet —'}</Fact>
          <Fact label="Master seed — SHA256(server seed | block hash | participants hash)">{d.masterSeed || '— revealed at draw —'}</Fact>
          <Fact label="Server seed (secret until completion)">{d.serverSeed || (d.status === 'completed' ? '—' : '🔒 withheld until the draw completes')}</Fact>
        </div>

        {/* draw settings used */}
        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>Draw settings used</h3>
            <span>{d.settings?.fromSnapshot ? 'pinned at seal' : 'live'}</span>
          </div>
          {d.settings ? (
            <>
              <div className="adm-ministats">
                <Stat label="Points boost (max)" value={`${d.settings.pointsBoostMax}×`} gold />
                <Stat label="Half-boost at" value={num(d.settings.pointsHalfBoost)} unit="pts" />
                <Stat label="Whale cap" value={`${d.settings.userWeightCapPercent}%`} />
                <Stat label="Countdown" value={num(d.settings.countdownSeconds)} unit="s" />
              </div>
              <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
                {d.settings.fromSnapshot
                  ? 'These knobs were pinned when the lottery sealed, so retuning the live settings will never change this draw’s verification.'
                  : 'This draw predates settings snapshots — the public verifier uses the live settings for it.'}
              </p>
            </>
          ) : <div className="adm-empty">No settings resolved</div>}
        </div>
      </section>

      {/* winners */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Winners</h3><span>{num(d.winners.length)}</span></div>
        {d.winners.length === 0 ? <div className="adm-empty">Not drawn yet</div> : (
          <table className="adm-table">
            <thead><tr><th>Place</th><th>Winner</th><th style={{ textAlign: 'right' }}>Prize</th><th>Paid</th></tr></thead>
            <tbody>
              {d.winners.map((w) => (
                <tr key={w.place}>
                  <td>#{w.place}</td>
                  <td><Link className="adm-tlink" href={`/admin/users/${w.userId}`}>{w.name}</Link></td>
                  <td className="num">{num(w.prizeNative)} <span className="muted">{PLATFORM_NATIVE_SYMBOL} ({w.percent}%)</span></td>
                  {/* three states, not two: a broadcast payout is neither paid nor waiting — it is in
                      flight, and the reconciler is resolving it against the chain. */}
                  <td><span className={`adm-pill ${w.paid ? 'completed' : w.sending ? 'confirming' : 'pending'}`}>{w.paid ? 'paid' : w.sending ? 'sending' : 'pending'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* pending claims */}
      {d.pendingClaims.length > 0 && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Pending prize payouts</h3><span>{num(d.pendingClaims.length)}</span></div>
          <p className="adm-statusline">Winners with no wallet on the lottery’s chain at draw time. Use “Retry pending payouts” above once they have one — the money stays reserved in the lottery wallet.</p>
          <table className="adm-table">
            <thead><tr><th>Winner</th><th>Status</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
            <tbody>
              {d.pendingClaims.map((c) => (
                <tr key={c.id}>
                  <td><Link className="adm-tlink" href={`/admin/users/${c.userId}`}>{c.user}</Link></td>
                  <td><span className="adm-pill pending">{c.status}</span></td>
                  <td className="num">{num(c.amountNative)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* provably-fair transcript */}
      {d.transcript.length > 0 && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Provably-fair transcript</h3><span>the deterministic per-place result</span></div>
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-table">
              <thead><tr><th>Place</th><th>Winning number</th><th>Ticket</th><th>Winner</th><th style={{ textAlign: 'right' }}>Weight</th></tr></thead>
              <tbody>
                {d.transcript.map((t) => (
                  <tr key={t.place}>
                    <td>#{t.place}</td>
                    <td className="mono" style={{ fontSize: '.78rem' }}>{t.winningNumber}</td>
                    <td className="mono" style={{ fontSize: '.78rem' }}>{t.winnerTicketCode || '—'}</td>
                    <td className="muted">{t.winner}</td>
                    <td className="num mono" style={{ fontSize: '.78rem' }}>{t.winnerWeight}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* show event timeline */}
      {d.events.length > 0 && (
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Show event timeline</h3><span>{num(d.events.length)} events</span></div>
          <table className="adm-table">
            <thead><tr><th>#</th><th>Event</th><th>When</th></tr></thead>
            <tbody>
              {d.events.map((e) => (
                <tr key={e.seq}>
                  <td className="muted">{e.seq}</td>
                  <td><span className="mono" style={{ fontSize: '.78rem' }}>{e.type}</span></td>
                  <td className="muted">{ago(e.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
