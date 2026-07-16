import { getDashboardStats } from '@/lib/admin/stats'
import { Kpi, Bars, Breakdown, usdt, num } from './ui'
import AlertBanner from './AlertBanner'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  users: svg(<><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>),
  ticket: svg(<><path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1a2 2 0 0 0 0 4v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1a2 2 0 0 0 0-4Z" /><path d="M13 7v10" /></>),
  receipt: svg(<><path d="M4 2v20l3-2 3 2 3-2 3 2 3-2 1 1V2l-1 1-3-2-3 2-3-2-3 2-3-1Z" /><path d="M8 8h8M8 12h6" /></>),
  coins: svg(<><circle cx="8" cy="8" r="6" /><path d="M18.09 10.37A6 6 0 1 1 10.34 18M7 6h1v4M16.71 13.88l.7.71-2.82 2.82" /></>),
  dollar: svg(<><line x1="12" y1="1" x2="12" y2="23" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></>),
  trophy: svg(<><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0V2Z" /></>),
  download: svg(<><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></>),
  gem: svg(<><path d="M6 3h12l4 6-10 13L2 9Z" /><path d="M11 3 8 9l4 13 4-13-3-6M2 9h20" /></>),
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
const updatedAt = (iso: string) => new Date(iso).toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' })

export default async function AdminDashboard() {
  const s = await getDashboardStats()
  const k = s.kpi

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Overview</h1>
          <p>Platform-wide stats across every user, lottery and transaction.</p>
        </div>
        <span className="adm-updated">Updated {updatedAt(s.generatedAt)}</span>
      </header>

      <AlertBanner />

      {/* KPI cards */}
      <section className="adm-kpis">
        <Kpi label="Total users" value={num(k.users)} icon={IC.users}
          sub={<><b>{num(k.usersByRole.creator)}</b> creators · <b>{num(k.usersByRole.admin)}</b> admin</>} />
        <Kpi label="Lotteries launched" value={num(k.lotteriesLaunched)} icon={IC.ticket}
          sub={<><b>{num(k.activeLotteries)}</b> active now</>} />
        <Kpi label="Tickets sold" value={num(k.tickets)} icon={IC.receipt}
          sub={<><b>{num(k.winners)}</b> winners drawn</>} />
        <Kpi label="Total volume" value={usdt(k.volumeUsdt)} unit={PLATFORM_NATIVE_SYMBOL} icon={IC.coins} gold
          sub="across all prize pools" />
        <Kpi label="Platform fees" value={usdt(k.platformFeesUsdt)} unit={PLATFORM_NATIVE_SYMBOL} icon={IC.dollar} gold
          sub={<>creators earned <b>{usdt(k.creatorFeesUsdt)}</b></>} />
        <Kpi label="Prizes paid" value={usdt(k.prizesPaidUsdt)} unit={PLATFORM_NATIVE_SYMBOL} icon={IC.trophy}
          sub={<><b>{usdt(k.prizesPendingUsdt)}</b> awaiting payout</>} />
        <Kpi label="Deposits" value={usdt(k.depositsUsdt)} unit={PLATFORM_NATIVE_SYMBOL} icon={IC.download}
          sub={<>withdrawn <b>{usdt(k.withdrawalsUsdt)}</b></>} />
        <Kpi label="Creator plans" value={num(k.activeCreatorPlans)} icon={IC.gem} gold
          sub={<>of <b>{num(k.usersByRole.creator)}</b> creators</>} />
      </section>

      {/* time-series */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>New users</h3><span>last 30 days</span></div>
          <Bars data={s.series.newUsers} />
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Tickets sold</h3><span>last 30 days</span></div>
          <Bars data={s.series.tickets} />
        </div>
      </section>

      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Platform revenue</h3><span>USD · last 30 days</span></div>
          <Bars data={s.series.revenue} gold />
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Lotteries by status</h3><span>{num(s.lotteryStatus.reduce((a, b) => a + b.value, 0))} total</span></div>
          <Breakdown data={s.lotteryStatus} />
        </div>
      </section>

      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Transactions by type</h3><span>count</span></div>
          <Breakdown data={s.txByType.map((t) => ({ label: t.label, value: t.count }))} />
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Top creators</h3><span>by volume</span></div>
          {s.topCreators.length === 0 ? (
            <div className="adm-empty">No creators yet</div>
          ) : (
            <table className="adm-table">
              <thead><tr><th>Creator</th><th style={{ textAlign: 'right' }}>Lotteries</th><th style={{ textAlign: 'right' }}>Volume</th></tr></thead>
              <tbody>
                {s.topCreators.map((c, i) => (
                  <tr key={i}>
                    <td>{c.creator}</td>
                    <td className="num">{num(c.lotteries)}</td>
                    <td className="num">{usdt(c.volumeUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* recent activity */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Recent lotteries</h3><span>latest 8</span></div>
          {s.recentLotteries.length === 0 ? (
            <div className="adm-empty">No lotteries yet</div>
          ) : (
            <table className="adm-table">
              <thead><tr><th>Title</th><th>Status</th><th style={{ textAlign: 'right' }}>Collected</th></tr></thead>
              <tbody>
                {s.recentLotteries.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <a className="adm-tlink" href={`/lottery/${l.id}`}>{l.title || 'Untitled'}</a>
                      <div className="muted" style={{ fontSize: '.72rem' }}>{l.creator} · {shortDate(l.createdAt)}</div>
                    </td>
                    <td><span className={`adm-pill ${l.status}`}>{l.status}</span></td>
                    <td className="num">{usdt(l.collectedUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Recent transactions</h3><span>latest 12</span></div>
          {s.recentTransactions.length === 0 ? (
            <div className="adm-empty">No transactions yet</div>
          ) : (
            <table className="adm-table">
              <thead><tr><th>Type</th><th>User</th><th>Status</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
              <tbody>
                {s.recentTransactions.map((t) => (
                  <tr key={t.id}>
                    <td style={{ textTransform: 'capitalize' }}>{t.type.replace(/_/g, ' ')}</td>
                    <td className="muted">{t.user}</td>
                    <td><span className={`adm-pill ${t.status}`}>{t.status}</span></td>
                    <td className="num">{usdt(t.usdt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  )
}
