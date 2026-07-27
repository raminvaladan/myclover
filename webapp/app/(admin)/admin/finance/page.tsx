import Link from 'next/link'
import {
  getPlatformWallets, getSettings, computeAlerts, getAccounting, getGameWallets, getUsdRate,
  SWEEP_ROLES, ROLE_TITLE, roleDisplayName, isGameWalletRole,
} from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { trx, num } from '../ui'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

/** "≈ $1,234.56", or null when there is no rate to convert with. */
const usd = (n: number | null | undefined, rate: number | null) =>
  rate === null || n === null || n === undefined || !Number.isFinite(n)
    ? null
    : `$${(n * rate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default async function FinancePage() {
  await requireCapability('finance.view')
  const [wallets, settings, acct, gameWallets] = await Promise.all([
    getPlatformWallets(),
    getSettings(),
    getAccounting('30d'),
    getGameWallets(),
  ])
  // The stored rate is only a fallback now — see getUsdRate. Fetched after settings because that is
  // where the fallback lives.
  const rate = await getUsdRate(settings.trxUsdRate)
  const alerts = computeAlerts(wallets, settings)
  const gameByRole = new Map(gameWallets.map((g) => [g.role, g]))

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Finance</h1>
          <p>Platform wallets, treasury & accounting</p>
        </div>
        <Link href="/admin/finance/accounting" className="adm-actbtn">Full accounting →</Link>
      </header>

      {alerts.length > 0 && (
        <div className="adm-alerts">
          {alerts.map((a, i) => (
            <div key={i} className={`adm-alert ${a.level}`}>
              <span className="ic">{a.level === 'warn' ? '⚠️' : 'ℹ️'}</span>
              <span>{a.message}</span>
            </div>
          ))}
        </div>
      )}

      {rate.source !== 'oracle' && (
        <div className="adm-alerts">
          <div className="adm-alert info">
            <span className="ic">ℹ️</span>
            <span>
              {rate.source === 'fallback'
                ? <>The price oracle did not answer, so ≈$ figures use the stored fallback rate of ${settings.trxUsdRate} per {PLATFORM_NATIVE_SYMBOL} and may be out of date.</>
                : <>No price available, so ≈$ figures are hidden. Balances below are exact.</>}
            </span>
          </div>
        </div>
      )}

      <div className="adm-wallets">
        {wallets.map((w) => {
          const g = gameByRole.get(w.role)
          const balUsd = w.offline ? null : usd(w.balance!.trx, rate.usdPerNative)
          return (
            <Link key={w.id} href={`/admin/finance/wallets/${w.id}`} className="adm-wcard">
              <div className="adm-wcard-top">
                <h3>{w.label || roleDisplayName(w.role)}</h3>
                <span className={`adm-wbadge ${w.isActive ? (isGameWalletRole(w.role) ? 'game_wallet' : w.role) : 'off'}`}>
                  {roleDisplayName(w.role)}{!w.isActive && ' · old'}
                </span>
              </div>
              <div className="adm-wcard-bal">
                <div className="b">
                  <span className={`v ${w.offline ? 'dim' : 'gold'}`}>{w.offline ? '—' : trx(w.balance!.trx)}</span>
                  <span className="l">{PLATFORM_NATIVE_SYMBOL}</span>
                </div>
                {balUsd && <span className="adm-wcard-usd">≈ {balUsd}</span>}
              </div>

              {/*
                A game wallet is the one treasury wallet whose balance is NOT all the platform's, so the
                card says so on its face rather than leaving an operator to infer it from a number that
                looks exactly like every other wallet's.
              */}
              {g && (
                <div className="adm-wsplit">
                  <div className="adm-wsplit-row">
                    <span>Platform’s</span>
                    <b className="adm-pos">{g.sweepable === null ? '—' : `${trx(g.sweepable)} ${PLATFORM_NATIVE_SYMBOL}`}</b>
                  </div>
                  <div className="adm-wsplit-row">
                    <span>Owed to winners</span>
                    <b className={g.owedToWinners > 0 ? 'adm-neg' : ''}>
                      {trx(g.owedToWinners)} {PLATFORM_NATIVE_SYMBOL}
                      {g.matchesInFlight > 0 && <i> · {num(g.matchesInFlight)} settling</i>}
                    </b>
                  </div>
                  <div className="adm-wsplit-row">
                    <span>Reserve held back</span>
                    <b>{trx(g.reserve)} {PLATFORM_NATIVE_SYMBOL}</b>
                  </div>
                </div>
              )}

              <div className="adm-wcard-addr">{w.address}</div>
              <div className="adm-wcard-meta">
                <span>In <b>{trx(w.inUsdt)}</b></span>
                <span>Out <b>{trx(w.outUsdt)}</b></span>
                <span><b>{num(w.txCount)}</b> txns</span>
              </div>
            </Link>
          )
        })}

        {SWEEP_ROLES.map((role) => {
          const cold = settings.roles[role].coldWalletAddress
          if (!cold) return null
          return (
            <div className="adm-wcard static" key={role}>
              <div className="adm-wcard-top">
                <h3>Cold storage · {ROLE_TITLE[role]}</h3>
                <span className="adm-wbadge cold_external">External</span>
              </div>
              <div className="adm-wcard-addr">{cold}</div>
              <div className="adm-wcard-meta">
                <span>Sweep target · private key held offline by you</span>
              </div>
            </div>
          )
        })}
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Profit &amp; Loss · {acct.windowLabel} · {acct.networkLabel}</h3>
          <Link href="/admin/finance/accounting" className="adm-tlink">Details →</Link>
        </div>
        <div className="adm-ministats">
          <div className="adm-ministat">
            <span className="adm-ministat-l">Revenue</span>
            <span className="adm-ministat-v">{trx(acct.revenue.total)}<i>{PLATFORM_NATIVE_SYMBOL}</i></span>
            {usd(acct.revenue.total, rate.usdPerNative) && <span className="adm-ministat-usd">≈ {usd(acct.revenue.total, rate.usdPerNative)}</span>}
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Net profit</span>
            <span className={`adm-ministat-v ${acct.netProfit >= 0 ? 'adm-pos' : 'adm-neg'}`}>{trx(acct.netProfit)}<i>{PLATFORM_NATIVE_SYMBOL}</i></span>
            {usd(acct.netProfit, rate.usdPerNative) && <span className="adm-ministat-usd">≈ {usd(acct.netProfit, rate.usdPerNative)}</span>}
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">User liabilities</span>
            <span className="adm-ministat-v">{trx(acct.liabilities.total)}<i>{PLATFORM_NATIVE_SYMBOL}</i></span>
            {usd(acct.liabilities.total, rate.usdPerNative) && <span className="adm-ministat-usd">≈ {usd(acct.liabilities.total, rate.usdPerNative)}</span>}
          </div>
        </div>
        {rate.source === 'oracle' && (
          <div className="adm-hint-line">
            ≈$ at the live rate — <b>${rate.usdPerNative!.toFixed(4)}</b> per {PLATFORM_NATIVE_SYMBOL}, from the same oracle that prices tickets.
          </div>
        )}
        <div className="adm-hint-line">
          GMV <b>{trx(acct.gmv)} {PLATFORM_NATIVE_SYMBOL}</b> · platform take-rate <b>{acct.takeRatePct.toFixed(1)}%</b> · gas cost <b>{trx(acct.costs.gas)} {PLATFORM_NATIVE_SYMBOL}</b>
        </div>
      </div>
    </>
  )
}
