import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { getGamesMetrics, sunToTrx } from '@/lib/admin/games'
import { Kpi, Bars, Breakdown, num, trx as trxFmt } from '../../ui'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Games metrics · Admin · MY CLOVER', robots: { index: false, follow: false } }

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  dice: svg(<><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.3" /><circle cx="16" cy="16" r="1.3" /><circle cx="16" cy="8" r="1.3" /><circle cx="8" cy="16" r="1.3" /></>),
  users: svg(<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /></>),
  cash: svg(<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></>),
  plug: svg(<><path d="M9 2v6M15 2v6" /><path d="M6 8h12v3a6 6 0 0 1-12 0Z" /><path d="M12 17v5" /></>),
}

const RESULT_LABEL: Record<string, string> = {
  normal: 'played out', gammon: 'gammon', backgammon: 'backgammon', timeout: 'lost on time',
  resign: 'resigned', forfeit_abandon: 'abandoned', void: 'voided',
}
const pct = (n: number) => `${n.toFixed(n >= 10 ? 0 : 1)}%`

/**
 * /admin/games/metrics — how the section is actually being used.
 *
 * Read-only and computed on the fly. Nothing here is pre-aggregated, because at this volume a table of
 * daily rollups would be a second source of truth that can silently stop being written — and the day it
 * matters is the day a query is cheaper than trusting one.
 */
export default async function GamesMetricsPage() {
  await requireCapability('games.view')
  const m = await getGamesMetrics()

  const stakedShare = m.totals.matches > 0 ? (m.totals.staked / m.totals.matches) * 100 : 0

  return (
    <>
      <Link href="/admin/games" className="adm-back">← Back to games</Link>
      <header className="adm-head">
        <div>
          <h1>Games metrics</h1>
          <p>The last {m.days} days</p>
        </div>
      </header>

      <div className="adm-kpis">
        <Kpi label="Matches" value={num(m.totals.matches)} icon={IC.dice}
          sub={<>{num(m.totals.staked)} staked · {num(m.totals.free)} free</>} />
        <Kpi label="Distinct players" value={num(m.totals.players)} icon={IC.users} />
        <Kpi label="Average stake" value={trxFmt(sunToTrx(m.totals.avgStakeSun))} unit=" TRX" icon={IC.cash} gold
          sub={<>{pct(stakedShare)} of matches were for money</>} />
        <Kpi label="Ended on the clock" value={pct(m.timeoutRate)} icon={IC.plug}
          sub={<>{pct(m.forfeitRate)} abandoned · {pct(m.voidRate)} voided</>}
          gold={m.timeoutRate > 25} />
      </div>

      <div className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Matches per day</h3><span>{m.days} days</span></div>
          <Bars data={m.matchesSeries} />
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>How matches ended</h3><span>{num(m.results.reduce((s, r) => s + r.value, 0))}</span></div>
          <Breakdown data={m.results.map((r) => ({ label: RESULT_LABEL[r.label] || r.label, value: r.value }))} />
          <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
            Losing a connection never loses a game by itself — only the clock decides. A high
            <b> lost on time</b> share is therefore the number to watch: it is what a disconnect problem looks
            like from the outside.
          </p>
        </div>
      </div>

      <div className="adm-panel" style={{ marginTop: '1rem' }}>
        <div className="adm-panel-h">
          <h3>Timeout strikes</h3>
          <span>{m.abuseLimit} in {m.abuseWindowHours}h pauses staked play</span>
        </div>
        {m.abusers.length === 0 ? (
          <div className="adm-empty">Nobody has lost a staked match on time in the last {m.abuseWindowHours} hours 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Player</th><th style={{ textAlign: 'right' }}>Staked losses on time</th><th>Status</th></tr>
            </thead>
            <tbody>
              {m.abusers.map((a, i) => (
                <tr key={a.user.id || `row-${i}`}>
                  <td>
                    {a.user.id
                      ? <Link className="adm-tlink" href={`/admin/users/${a.user.id}`}>{a.user.displayName || a.user.username || a.user.id.slice(0, 8)}</Link>
                      : <span className="muted">unknown</span>}
                  </td>
                  <td className="num">{num(a.timeouts)}</td>
                  <td>
                    {a.overLimit
                      ? <span className="adm-pill cancelled">staked play paused</span>
                      : <span className="adm-pill draft">under the limit</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          This list is a <b>query, not a stored score</b>: it counts staked matches lost on time inside the rolling
          window and nothing is written anywhere. A stored score would need a decay job, and a decay job that stops
          silently turns a {m.abuseWindowHours}-hour pause into a permanent ban nobody chose. Change the limit or the
          window on the <Link className="adm-tlink" href="/admin/games">registry page</Link>.
        </p>
      </div>
    </>
  )
}
