import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { listDraws, type DrawRow } from '@/lib/admin/draws'
import { explorerBlockUrl, networkFromDbValue } from '@/lib/network'
import { Kpi, num, fmtDateTime, ago } from '../ui'
import { Refresher, Countdown } from './DrawMonitorIslands'

export const dynamic = 'force-dynamic'

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  lock: svg(<><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>),
  dice: svg(<><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.3" /><circle cx="16" cy="16" r="1.3" /><circle cx="16" cy="8" r="1.3" /><circle cx="8" cy="16" r="1.3" /></>),
  cash: svg(<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>),
  cog: svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>),
}

function BeaconCell({ d }: { d: DrawRow }) {
  if (!d.beaconBlockHeight || !d.beaconNetwork) return <span className="muted">—</span>
  return (
    <a
      className="adm-tlink mono"
      style={{ fontSize: '.78rem' }}
      href={explorerBlockUrl(d.beaconBlockHeight, networkFromDbValue(d.beaconNetwork))}
      target="_blank"
      rel="noreferrer"
      title={d.beaconRevealed ? 'Beacon block final — hash known' : 'Beacon block not final yet'}
    >
      #{num(d.beaconBlockHeight)} {d.beaconRevealed ? '✓' : '…'}
    </a>
  )
}

export default async function DrawControlRoom() {
  const { access } = await requireCapability('lotteries.view')
  const { live, recent, counts } = await listDraws()
  const showSettings = canSee(access, 'lotteries.draw_config')

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Live draws</h1>
          <p>Provably-fair draw control room — monitor, reveal, verify &amp; pay out</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem' }}>
          <Refresher />
          {showSettings && <Link href="/admin/draws/settings" className="adm-actbtn">⚙ Draw settings</Link>}
        </div>
      </header>

      <div className="adm-kpis">
        <Kpi label="Sealed — counting down" value={num(counts.sealed)} icon={IC.lock} />
        <Kpi label="Drawing now" value={num(counts.drawing)} icon={IC.dice} gold />
        <Kpi label="Pending payouts" value={num(counts.pendingPayouts)} icon={IC.cash} gold={counts.pendingPayouts > 0} />
      </div>

      {/* In-flight: sealed (counting down) + drawing */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>In-flight draws</h3><span>{num(live.length)}</span></div>
        {live.length === 0 ? (
          <div className="adm-empty">No draws in flight — sealed &amp; drawing lotteries appear here 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Lottery</th><th>Status</th><th>Reveal</th><th style={{ textAlign: 'right' }}>Tickets</th><th style={{ textAlign: 'right' }}>Winners</th><th>Beacon</th><th></th></tr>
            </thead>
            <tbody>
              {live.map((d) => (
                <tr key={d.id}>
                  <td><Link className="adm-tlink" href={`/admin/draws/${d.id}`}>{d.title}</Link><div className="muted" style={{ fontSize: '.74rem' }}>by {d.creator}</div></td>
                  <td><span className={`adm-pill ${d.status}`}>{d.status}</span></td>
                  <td>{d.status === 'sealed' ? <Countdown target={d.drawScheduledAt} /> : <span style={{ color: 'var(--gold)', fontWeight: 600 }}>revealing…</span>}</td>
                  <td className="num">{num(d.participants)}</td>
                  <td className="num">{num(d.winnerCount)}</td>
                  <td><BeaconCell d={d} /></td>
                  <td style={{ textAlign: 'right' }}><Link className="adm-tlink" href={`/admin/draws/${d.id}`}>Open →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Recently finished */}
      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Recent draws</h3><span>{num(recent.length)}</span></div>
        {recent.length === 0 ? (
          <div className="adm-empty">No finished draws yet</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Lottery</th><th>Status</th><th>Drawn</th><th style={{ textAlign: 'right' }}>Winners</th><th style={{ textAlign: 'right' }}>Pending</th><th></th></tr>
            </thead>
            <tbody>
              {recent.map((d) => (
                <tr key={d.id}>
                  <td><Link className="adm-tlink" href={`/admin/draws/${d.id}`}>{d.title}</Link><div className="muted" style={{ fontSize: '.74rem' }}>by {d.creator}</div></td>
                  <td><span className={`adm-pill ${d.status}`}>{d.status}</span></td>
                  <td className="muted">{d.drawnAt ? ago(d.drawnAt) : fmtDateTime(d.sealedAt)}</td>
                  <td className="num">{num(d.winnerCount)}</td>
                  <td className="num">{d.pendingClaims > 0 ? <span className="adm-pill pending">{num(d.pendingClaims)}</span> : <span className="muted">—</span>}</td>
                  <td style={{ textAlign: 'right' }}>
                    <Link className="adm-tlink" href={`/admin/draws/${d.id}`}>Audit →</Link>
                    {d.status === 'completed' && <> · <a className="adm-tlink" href={`/verify/${d.id}`} target="_blank" rel="noreferrer">Verify ↗</a></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
