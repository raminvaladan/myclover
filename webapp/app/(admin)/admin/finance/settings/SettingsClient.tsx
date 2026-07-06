'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminGenerateWallet, adminSetActiveWallet, adminDeleteWallet, adminSweepNow, adminSaveSettings,
  type ActionResult,
} from '@/lib/admin/finance-actions'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

type Role = 'platform_fee' | 'gas' | 'cold_external'
interface WalletLite { id: string; role: Role; address: string; isActive: boolean; usdt: number | null; trx: number | null }
interface Settings {
  coldWalletAddress: string | null
  sweepThresholdUsdt: number
  sweepReserveUsdt: number
  gasLowThresholdTrx: number
  trxUsdRate: number
  autoSweepEnabled: boolean
  autoAlertEnabled: boolean
}

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`

function ToggleRow({ label, hint, checked, disabled, onToggle }: {
  label: string; hint: string; checked: boolean; disabled: boolean; onToggle: (v: boolean) => void
}) {
  return (
    <div className="adm-toggle-row">
      <div className="adm-toggle-txt"><b>{label}</b><span>{hint}</span></div>
      <button
        type="button" className="adm-switch" data-on={checked} aria-pressed={checked}
        disabled={disabled} onClick={() => onToggle(!checked)}
      />
    </div>
  )
}

export default function SettingsClient({ settings, wallets }: { settings: Settings; wallets: WalletLite[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const [cold, setCold] = useState(settings.coldWalletAddress || '')
  const [sweepThreshold, setSweepThreshold] = useState(String(settings.sweepThresholdUsdt))
  const [reserve, setReserve] = useState(String(settings.sweepReserveUsdt))
  const [gasLow, setGasLow] = useState(String(settings.gasLowThresholdTrx))
  const [trxRate, setTrxRate] = useState(String(settings.trxUsdRate))
  const [autoSweep, setAutoSweep] = useState(settings.autoSweepEnabled)
  const [autoAlert, setAutoAlert] = useState(settings.autoAlertEnabled)

  const PENDING_TEXT = 'Submitted for approval — a senior admin will review it.'

  const run = (key: string, fn: () => Promise<ActionResult>, okText: string) => {
    setMsg(null); setBusy(key)
    start(async () => {
      const r = await fn()
      setBusy('')
      if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
      // approval-level admin: queued, not applied — don't refresh (nothing changed yet)
      if (r.pending) { setMsg({ kind: 'ok', text: PENDING_TEXT }); return }
      setMsg({ kind: 'ok', text: okText }); router.refresh()
    })
  }

  // toggles save immediately and revert on failure (so the switch never lies)
  const toggle = (which: 'sweep' | 'alert', v: boolean) => {
    const setter = which === 'sweep' ? setAutoSweep : setAutoAlert
    setter(v); setMsg(null); setBusy(`auto-${which}`)
    start(async () => {
      const r = await adminSaveSettings(which === 'sweep' ? { autoSweepEnabled: v } : { autoAlertEnabled: v })
      setBusy('')
      if (!r.ok) { setter(!v); setMsg({ kind: 'err', text: r.error }); return }
      // queued for approval: revert the optimistic switch since it hasn't actually changed yet
      if (r.pending) { setter(!v); setMsg({ kind: 'ok', text: PENDING_TEXT }); return }
      setMsg({ kind: 'ok', text: v ? 'Automation enabled.' : 'Automation disabled.' })
    })
  }

  const feeActive = wallets.find((w) => w.role === 'platform_fee' && w.isActive)

  const roleGroup = (role: 'platform_fee' | 'gas', title: string) => {
    const all = wallets.filter((w) => w.role === role)
    const active = all.find((w) => w.isActive)
    const inactive = all.filter((w) => !w.isActive)
    return (
      <div className="adm-panel">
        <div className="adm-panel-h">
          <h3>{title}</h3>
          <button
            type="button" className="adm-actbtn" disabled={pending}
            onClick={() => {
              if (confirm(`Generate a new ${title.toLowerCase()}? It becomes active; the current one is kept (read-only).`))
                run(`gen-${role}`, () => adminGenerateWallet(role), 'New wallet generated.')
            }}
          >
            {busy === `gen-${role}` ? 'Generating…' : '+ Generate new'}
          </button>
        </div>
        {active ? (
          <div className="adm-wcard-addr" style={{ marginBottom: inactive.length ? '.7rem' : 0 }}>
            <b>Active:</b> {active.address}
            <div className="muted" style={{ marginTop: '.2rem' }}>
              {active.usdt === null ? '—' : active.usdt.toFixed(2)} {PLATFORM_NATIVE_SYMBOL}
            </div>
          </div>
        ) : (
          <div className="adm-warn" style={{ marginBottom: inactive.length ? '.7rem' : 0 }}>
            No active {title.toLowerCase()} — generate one.
          </div>
        )}
        {inactive.length > 0 && (
          <div className="adm-pnl">
            {inactive.map((w) => (
              <div className="adm-pnl-row" key={w.id}>
                <span className="l mono" style={{ fontSize: '.76rem' }}>{short(w.address)}</span>
                <span style={{ display: 'flex', gap: '.4rem' }}>
                  <button
                    type="button" className="adm-rowbtn" disabled={pending}
                    onClick={() => run(`act-${w.id}`, () => adminSetActiveWallet(w.id, role), 'Active wallet switched.')}
                  >
                    {busy === `act-${w.id}` ? '…' : 'Set active'}
                  </button>
                  <button
                    type="button" className="adm-rowbtn danger" disabled={pending}
                    onClick={() => {
                      if (confirm(`Delete this ${role === 'gas' ? 'gas' : 'platform-fee'} wallet?\n\n${w.address}\n\nOnly removes it from the treasury registry — do this only for an unused, empty wallet.`))
                        run(`del-${w.id}`, () => adminDeleteWallet(w.id, role), 'Wallet deleted.')
                    }}
                  >
                    {busy === `del-${w.id}` ? '…' : 'Delete'}
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const feeUsdt = feeActive?.usdt ?? 0
  const canSweep = !!feeActive && !!cold && feeUsdt > settings.sweepReserveUsdt

  return (
    <>
      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '1rem' }}>{msg.text}</div>}

      <div className="adm-grid">
        {roleGroup('platform_fee', 'Platform fee wallet')}
        {roleGroup('gas', 'Gas wallet')}
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Cold storage &amp; thresholds</h3></div>
        <label className="adm-field">
          <span>Cold wallet address (sweep target)</span>
          <input className="adm-input mono" value={cold} onChange={(e) => setCold(e.target.value)} placeholder="T… external cold address" />
        </label>
        <div className="adm-balgrid">
          <label className="adm-field"><span>Sweep threshold ({PLATFORM_NATIVE_SYMBOL})</span>
            <input className="adm-input" type="number" value={sweepThreshold} onChange={(e) => setSweepThreshold(e.target.value)} /></label>
          <label className="adm-field"><span>Sweep reserve — leave behind ({PLATFORM_NATIVE_SYMBOL})</span>
            <input className="adm-input" type="number" value={reserve} onChange={(e) => setReserve(e.target.value)} /></label>
          <label className="adm-field"><span>Gas-low alert (TRX)</span>
            <input className="adm-input" type="number" value={gasLow} onChange={(e) => setGasLow(e.target.value)} /></label>
          <label className="adm-field"><span>TRX price (USD — gas accounting)</span>
            <input className="adm-input" type="number" step="0.001" value={trxRate} onChange={(e) => setTrxRate(e.target.value)} /></label>
        </div>
        <button
          type="button" className="adm-btn primary" disabled={pending}
          onClick={() => run('save', () => adminSaveSettings({
            coldWalletAddress: cold,
            sweepThresholdUsdt: Number(sweepThreshold),
            sweepReserveUsdt: Number(reserve),
            gasLowThresholdTrx: Number(gasLow),
            trxUsdRate: Number(trxRate),
          }), 'Settings saved.')}
        >
          {busy === 'save' ? 'Saving…' : 'Save settings'}
        </button>
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Automation</h3><span>backend checks every 5 min</span></div>
        <p className="adm-statusline">When enabled, the backend acts automatically on a 5-minute timer. The manual controls above always work regardless.</p>
        <ToggleRow
          label="Auto-sweep to cold storage"
          hint={`Sweeps fees to cold once the platform-fee wallet ≥ ${settings.sweepThresholdUsdt} ${PLATFORM_NATIVE_SYMBOL} (needs a cold address + platform-fee wallet).`}
          checked={autoSweep}
          disabled={pending}
          onToggle={(v) => toggle('sweep', v)}
        />
        <ToggleRow
          label="Auto gas-low alert"
          hint={`Notifies admins when the gas wallet drops below ${settings.gasLowThresholdTrx} TRX (at most once per 6h).`}
          checked={autoAlert}
          disabled={pending}
          onToggle={(v) => toggle('alert', v)}
        />
      </div>

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Sweep platform fees → cold storage</h3></div>
        {!feeActive ? (
          <div className="adm-warn">Generate a platform-fee wallet first — fees currently accrue in the gas wallet.</div>
        ) : !cold ? (
          <div className="adm-warn">Set a cold wallet address above and save before sweeping.</div>
        ) : (
          <>
            <div className="adm-statusline">
              Active fee wallet holds <b>{feeActive.usdt === null ? '—' : feeActive.usdt.toFixed(2)} {PLATFORM_NATIVE_SYMBOL}</b>.
              Sweep sends the balance minus reserve (<b>{settings.sweepReserveUsdt} {PLATFORM_NATIVE_SYMBOL}</b>) to <b className="mono">{short(cold)}</b>.
              Gas is auto-topped-up from the gas wallet if the fee wallet is low.
            </div>
            <button
              type="button" className="adm-btn primary" disabled={pending || !canSweep}
              onClick={() => {
                if (confirm(`Sweep ~${(feeUsdt - settings.sweepReserveUsdt).toFixed(2)} ${PLATFORM_NATIVE_SYMBOL} to cold storage?\n${cold}\n\nThis moves real funds on-chain.`))
                  run('sweep', () => adminSweepNow(), 'Sweep submitted.')
              }}
            >
              {busy === 'sweep' ? 'Sweeping…' : '⬆ Sweep now'}
            </button>
          </>
        )}
      </div>
    </>
  )
}
