import Link from 'next/link'
import { getPlatformWallets, getSettings, computeAlerts, getAccounting, SWEEP_ROLES, ROLE_TITLE, type WalletRole } from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { trx, num } from '../ui'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

const ROLE_LABEL: Record<WalletRole, string> = {
  platform_fee: 'Platform fee',
  pro: 'Pro',
  cold_external: 'Cold storage',
}

export default async function FinancePage() {
  await requireCapability('finance.view')
  const [wallets, settings, acct] = await Promise.all([
    getPlatformWallets(),
    getSettings(),
    getAccounting('30d'),
  ])
  const alerts = computeAlerts(wallets, settings)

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

      <div className="adm-wallets">
        {wallets.map((w) => (
          <Link key={w.id} href={`/admin/finance/wallets/${w.id}`} className="adm-wcard">
            <div className="adm-wcard-top">
              <h3>{w.label || ROLE_LABEL[w.role]}</h3>
              <span className={`adm-wbadge ${w.isActive ? w.role : 'off'}`}>
                {ROLE_LABEL[w.role]}{!w.isActive && ' · old'}
              </span>
            </div>
            <div className="adm-wcard-bal">
              <div className="b">
                <span className={`v ${w.offline ? 'dim' : 'gold'}`}>{w.offline ? '—' : trx(w.balance!.trx)}</span>
                <span className="l">{PLATFORM_NATIVE_SYMBOL}</span>
              </div>
            </div>
            <div className="adm-wcard-addr">{w.address}</div>
            <div className="adm-wcard-meta">
              <span>In <b>{trx(w.inUsdt)}</b></span>
              <span>Out <b>{trx(w.outUsdt)}</b></span>
              <span><b>{num(w.txCount)}</b> txns</span>
            </div>
          </Link>
        ))}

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
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Net profit</span>
            <span className={`adm-ministat-v ${acct.netProfit >= 0 ? 'adm-pos' : 'adm-neg'}`}>{trx(acct.netProfit)}<i>{PLATFORM_NATIVE_SYMBOL}</i></span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">User liabilities</span>
            <span className="adm-ministat-v">{trx(acct.liabilities.total)}<i>{PLATFORM_NATIVE_SYMBOL}</i></span>
          </div>
        </div>
        <div className="adm-hint-line">
          GMV <b>{trx(acct.gmv)} {PLATFORM_NATIVE_SYMBOL}</b> · platform take-rate <b>{acct.takeRatePct.toFixed(1)}%</b> · gas cost <b>{trx(acct.costs.gas)} {PLATFORM_NATIVE_SYMBOL}</b>
        </div>
      </div>
    </>
  )
}
