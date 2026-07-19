import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getWalletLedger, type WalletRole } from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { trx, usdt, num, fmtDateTime } from '../../../ui'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

export const dynamic = 'force-dynamic'

const ROLE_LABEL: Record<WalletRole, string> = {
  platform_fee: 'Platform fee',
  pro: 'Pro',
  cold_external: 'Cold storage',
}

// Native rows carry currency='TRX'; keep decimals — mainnet fees/prizes are fractions of a TRX and
// rounding to whole coins (the old behaviour, fine only for big testnet amounts) erased them.
const amt = (n: number, currency: string) =>
  currency === 'TRX' ? `${trx(n)} TRX` : `${usdt(n)} USDT`

export default async function WalletDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability('finance.view')
  const { id } = await params
  const data = await getWalletLedger(id)
  if (!data) notFound()
  const { wallet: w, ledger, onchainTrx, reconciliation: rec, notes } = data

  const reconDot = rec.diffUsdt === null ? 'na' : Math.abs(rec.diffUsdt) < 0.01 ? 'ok' : 'bad'

  return (
    <>
      <Link href="/admin/finance" className="adm-back">← Back to Finance</Link>

      <header className="adm-head">
        <div>
          <h1>{w.label || ROLE_LABEL[w.role]}</h1>
          <p className="mono">{w.address}</p>
        </div>
        <span className={`adm-wbadge ${w.isActive ? w.role : 'off'}`}>
          {ROLE_LABEL[w.role]}{w.isActive ? ' · active' : ' · inactive'}
        </span>
      </header>

      {/* balances + reconciliation */}
      <div className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>On-chain balance</h3><span>live</span></div>
          <div className="adm-balgrid">
            <div className="adm-ministat">
              <span className="adm-ministat-l">{PLATFORM_NATIVE_SYMBOL}</span>
              <span className="adm-ministat-v gold">{w.offline ? '—' : trx(w.balance!.trx)}</span>
            </div>
          </div>
          {w.offline && <div className="adm-warn">Wallet service offline — showing ledger from the database only.</div>}
          {notes && <div className="adm-hint-line">{notes}</div>}
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Reconciliation ({PLATFORM_NATIVE_SYMBOL})</h3><span>ledger vs chain</span></div>
          <div className="adm-pnl">
            <div className="adm-pnl-row"><span className="l">Received (in)</span><span className="v adm-pos">+{trx(rec.inUsdt)}</span></div>
            <div className="adm-pnl-row"><span className="l">Sent (out)</span><span className="v adm-neg">−{trx(rec.outUsdt)}</span></div>
            <div className="adm-pnl-row total"><span className="l">Expected balance</span><span className="v">{trx(rec.expectedUsdt)}</span></div>
            <div className="adm-pnl-row"><span className="l">On-chain balance</span><span className="v">{rec.onchainUsdt === null ? '—' : trx(rec.onchainUsdt)}</span></div>
          </div>
          <div className="adm-recon">
            <span className={`dot ${reconDot}`} />
            {rec.diffUsdt === null
              ? 'On-chain balance unavailable (service offline).'
              : Math.abs(rec.diffUsdt) < 0.01
                ? 'Ledger matches the chain.'
                : `Difference of ${trx(Math.abs(rec.diffUsdt))} ${PLATFORM_NATIVE_SYMBOL} (on-chain ${rec.diffUsdt > 0 ? 'higher' : 'lower'} than ledger).`}
          </div>
        </div>
      </div>

      {/* database ledger */}
      <div className="adm-panel adm-mb" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="adm-panel-h" style={{ padding: '1.15rem 1.2rem 0' }}>
          <h3>Database ledger</h3><span>{num(ledger.length)} records</span>
        </div>
        {ledger.length === 0 ? (
          <div className="adm-empty">No database transactions for this wallet 🍃</div>
        ) : (
          <table className="adm-table" style={{ marginTop: '.6rem' }}>
            <thead>
              <tr>
                <th>Type</th><th>Dir</th><th>Status</th>
                <th style={{ textAlign: 'right' }}>Amount</th><th>When</th><th>Tx</th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((t) => (
                <tr key={t.id}>
                  <td><span className={`adm-pill ${t.type}`}>{t.type.replace(/_/g, ' ')}</span></td>
                  <td><span className={`adm-dir ${t.dir}`}>{t.dir === 'in' ? '▼ in' : '▲ out'}</span></td>
                  <td><span className={`adm-pill ${t.status}`}>{t.status}</span></td>
                  <td className="num">{amt(t.amount, t.currency)}</td>
                  <td className="muted">{fmtDateTime(t.createdAt)}</td>
                  <td className="muted mono" style={{ fontSize: '.7rem' }}>{t.txHash ? `${t.txHash.slice(0, 8)}…` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* on-chain TRX movements */}
      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="adm-panel-h" style={{ padding: '1.15rem 1.2rem 0' }}>
          <h3>On-chain TRX movements</h3><span>{num(onchainTrx.length)} latest</span>
        </div>
        {onchainTrx.length === 0 ? (
          <div className="adm-empty">No on-chain TRX transfers found (or service offline) 🍃</div>
        ) : (
          <table className="adm-table" style={{ marginTop: '.6rem' }}>
            <thead>
              <tr>
                <th>Dir</th><th style={{ textAlign: 'right' }}>TRX</th>
                <th>Counterparty</th><th>When</th><th>Tx</th>
              </tr>
            </thead>
            <tbody>
              {onchainTrx.map((t) => (
                <tr key={t.tx_hash}>
                  <td><span className={`adm-dir ${t.type}`}>{t.type === 'in' ? '▼ in' : '▲ out'}</span></td>
                  <td className="num">{t.amount_trx.toFixed(2)}</td>
                  <td className="muted mono" style={{ fontSize: '.7rem' }}>{(t.type === 'in' ? t.from : t.to)?.slice(0, 12)}…</td>
                  <td className="muted">{fmtDateTime(new Date(t.timestamp).toISOString())}</td>
                  <td className="muted mono" style={{ fontSize: '.7rem' }}>{t.tx_hash.slice(0, 8)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
