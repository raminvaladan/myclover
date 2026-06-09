import Link from 'next/link'
import { getAccounting, type AcctPeriod } from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { usdt, num, Bars } from '../../ui'
import ExportCsv from './ExportCsv'

export const dynamic = 'force-dynamic'

const PERIODS: { key: AcctPeriod; label: string }[] = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'all', label: 'All time' },
]

const u = (n: number) => `${usdt(n)}`

export default async function AccountingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  await requireCapability('finance.view')
  const sp = await searchParams
  const period = (PERIODS.some((p) => p.key === sp.period) ? sp.period : '30d') as AcctPeriod
  const a = await getAccounting(period)

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Accounting</h1>
          <p>Profit &amp; loss · {a.windowLabel.toLowerCase()}</p>
        </div>
        <ExportCsv acct={a} />
      </header>

      {/* period selector */}
      <div className="adm-chips adm-mb">
        {PERIODS.map((p) => (
          <Link
            key={p.key}
            href={`/admin/finance/accounting?period=${p.key}`}
            className={`adm-chip ${period === p.key ? 'active' : ''}`}
          >
            {p.label}
          </Link>
        ))}
      </div>

      {/* headline KPIs */}
      <div className="adm-kpis">
        <Kpi label="Revenue" value={u(a.revenue.total)} unit="USDT" />
        <Kpi label="Net profit" value={u(a.netProfit)} unit="USDT" tone={a.netProfit >= 0 ? 'pos' : 'neg'} sub={`${a.marginPct.toFixed(1)}% margin`} />
        <Kpi label="GMV (ticket sales)" value={u(a.gmvUsdt)} unit="USDT" sub={`${a.takeRatePct.toFixed(1)}% take-rate`} />
        <Kpi label="User liabilities" value={u(a.liabilities.total)} unit="USDT" sub="held for users" />
      </div>

      <div className="adm-grid">
        {/* P&L statement */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Profit &amp; Loss statement</h3><span>{a.windowLabel}</span></div>
          <div className="adm-pnl">
            <div className="adm-pnl-sec">Revenue</div>
            <div className="adm-pnl-row sub"><span className="l">Platform fees</span><span className="v adm-pos">+{u(a.revenue.platformFees)}</span></div>
            <div className="adm-pnl-row sub"><span className="l">Pro subscriptions</span><span className="v adm-pos">+{u(a.revenue.subscriptions)}</span></div>
            <div className="adm-pnl-row"><span className="l">Total revenue</span><span className="v adm-pos">+{u(a.revenue.total)}</span></div>

            <div className="adm-pnl-sec">Costs</div>
            <div className="adm-pnl-row sub"><span className="l">Network gas ({a.costs.gasTrx.toFixed(1)} TRX @ ${a.trxUsdRate})</span><span className="v adm-neg">−{u(a.costs.gasUsd)}</span></div>
            <div className="adm-pnl-row"><span className="l">Total costs</span><span className="v adm-neg">−{u(a.costs.total)}</span></div>

            <div className="adm-pnl-row total">
              <span className="l">Net profit</span>
              <span className={`v ${a.netProfit >= 0 ? 'adm-pos' : 'adm-neg'}`}>{a.netProfit >= 0 ? '+' : '−'}{u(Math.abs(a.netProfit))} USDT</span>
            </div>
          </div>
        </div>

        {/* pass-through + liabilities */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Pass-through &amp; liabilities</h3><span>not profit</span></div>
          <div className="adm-pnl">
            <div className="adm-pnl-sec">Pass-through (flows to users, {a.windowLabel.toLowerCase()})</div>
            <div className="adm-pnl-row sub"><span className="l">Prizes paid</span><span className="v">{u(a.passthrough.prizes)}</span></div>
            <div className="adm-pnl-row sub"><span className="l">Creator fees paid</span><span className="v">{u(a.passthrough.creatorFees)}</span></div>
            <div className="adm-pnl-row"><span className="l">Total pass-through</span><span className="v">{u(a.passthrough.total)}</span></div>

            <div className="adm-pnl-sec">Liabilities (current, money we owe)</div>
            <div className="adm-pnl-row sub"><span className="l">User wallet balances</span><span className="v">{u(a.liabilities.userFloat)}</span></div>
            <div className="adm-pnl-row sub"><span className="l">Pending prize claims</span><span className="v">{u(a.liabilities.pendingPrizeClaims)}</span></div>
            <div className="adm-pnl-row sub"><span className="l">Pending withdrawals</span><span className="v">{u(a.liabilities.pendingWithdrawals)}</span></div>
            <div className="adm-pnl-row total"><span className="l">Total liabilities</span><span className="v">{u(a.liabilities.total)} USDT</span></div>
          </div>
        </div>
      </div>

      {/* charts */}
      <div className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Net profit</h3><span>{a.windowLabel}</span></div>
          <Bars data={a.series} />
        </div>
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Platform-fee revenue</h3><span>{a.windowLabel}</span></div>
          <Bars data={a.revenueSeries} gold />
        </div>
      </div>

      <p className="adm-hint-line" style={{ marginTop: '1rem' }}>
        Revenue = platform fees + Pro subscriptions. Costs = on-chain TRX gas (valued at the configured rate; editable in Phase 2 settings).
        Prizes and creator fees pass through to users and are not platform profit. Liabilities are point-in-time totals (not period-bound).
        Figures are derived from the recorded ledger; the TRON chain remains the source of truth.
      </p>
    </>
  )
}

function Kpi({
  label, value, unit, sub, tone,
}: {
  label: string
  value: string
  unit?: string
  sub?: string
  tone?: 'pos' | 'neg'
}) {
  return (
    <div className="adm-kpi">
      <div className="adm-kpi-top">
        <span className="adm-kpi-label">{label}</span>
      </div>
      <div className={`adm-kpi-val ${tone === 'pos' ? 'adm-pos' : tone === 'neg' ? 'adm-neg' : ''}`}>
        {value}{unit && <span className="u">{unit}</span>}
      </div>
      {sub && <div className="adm-kpi-sub">{sub}</div>}
    </div>
  )
}
