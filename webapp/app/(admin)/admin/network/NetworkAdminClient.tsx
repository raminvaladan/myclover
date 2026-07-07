'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { chainIcon } from '@/lib/chains'
import { setActiveNetwork } from '@/lib/admin/network-actions'
import { setBrandChains } from '@/lib/admin/chains-actions'
import type { BrandNetwork } from '@/lib/admin/chains'

type Env = 'testnet' | 'mainnet'

type Confirm =
  | { kind: 'tron'; to: 'nile' | 'mainnet'; label: string }
  | { kind: 'activate'; brand: string; label: string; code: string; sibling: string | null; mainnet: boolean }
  | { kind: 'switch'; brand: string; label: string; code: string; sibling: string | null; mainnet: boolean }
  | { kind: 'deactivate'; brand: string; label: string; code: string; sibling: string | null }

const activeEnvOf = (b: BrandNetwork): Env | null =>
  b.mainnet?.is_active ? 'mainnet' : b.testnet?.is_active ? 'testnet' : null

export default function NetworkAdminClient({ brands, tronTestnet }: { brands: BrandNetwork[]; tronTestnet: boolean }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  // Per-brand chosen environment. For an ACTIVE brand it mirrors the live env; for an OFF brand it's a
  // local pick (which environment to switch on). Seeded from current state.
  const [envSel, setEnvSel] = useState<Record<string, Env>>(() => {
    const m: Record<string, Env> = {}
    for (const b of brands) {
      if (b.isCore) m[b.brand] = tronTestnet ? 'testnet' : 'mainnet'
      else m[b.brand] = activeEnvOf(b) ?? (b.mainnet && !b.testnet ? 'mainnet' : 'testnet')
    }
    return m
  })

  const close = () => { setConfirm(null); setConfirmText('') }

  const codeFor = (b: BrandNetwork, env: Env) => (env === 'mainnet' ? b.mainnet?.code : b.testnet?.code) ?? null
  const availFor = (b: BrandNetwork, env: Env) => (env === 'mainnet' ? !!b.mainnet : !!b.testnet)

  // ── env segmented control click ──
  const pickEnv = (b: BrandNetwork, env: Env) => {
    if (!availFor(b, env)) return
    setErr(''); setOk('')
    if (b.isCore) {
      const cur: Env = tronTestnet ? 'testnet' : 'mainnet'
      if (env === cur) return
      setConfirm({ kind: 'tron', to: env === 'mainnet' ? 'mainnet' : 'nile', label: b.label })
      return
    }
    const liveEnv = activeEnvOf(b)
    if (liveEnv && env !== liveEnv) {
      // switching a LIVE network's environment
      setConfirm({ kind: 'switch', brand: b.brand, label: b.label, code: codeFor(b, env)!, sibling: codeFor(b, liveEnv), mainnet: env === 'mainnet' })
    } else {
      // brand is off → just remember which env to switch on
      setEnvSel(s => ({ ...s, [b.brand]: env }))
    }
  }

  // ── on/off toggle click (EVM/Solana only) ──
  const toggle = (b: BrandNetwork) => {
    setErr(''); setOk('')
    const liveEnv = activeEnvOf(b)
    if (liveEnv) {
      setConfirm({ kind: 'deactivate', brand: b.brand, label: b.label, code: codeFor(b, liveEnv)!, sibling: codeFor(b, liveEnv === 'mainnet' ? 'testnet' : 'mainnet') })
    } else {
      const env = envSel[b.brand]
      setConfirm({ kind: 'activate', brand: b.brand, label: b.label, code: codeFor(b, env)!, sibling: codeFor(b, env === 'mainnet' ? 'testnet' : 'mainnet'), mainnet: env === 'mainnet' })
    }
  }

  const run = () => {
    if (!confirm) return
    setErr('')
    start(async () => {
      const r = confirm.kind === 'tron'
        ? await setActiveNetwork(confirm.to, confirmText)
        : confirm.kind === 'deactivate'
          ? await setBrandChains(confirm.code, confirm.sibling, false)
          : await setBrandChains(confirm.code, confirm.sibling, true)
      if (!r.ok) { setErr(r.error); return }
      if (confirm.kind === 'tron') setOk(`TRON is now on ${confirm.to === 'mainnet' ? 'mainnet' : 'Nile testnet'}.`)
      else if (confirm.kind === 'deactivate') setOk(`${confirm.label} is now off.`)
      else { setEnvSel(s => ({ ...s, [confirm.brand]: confirm.mainnet ? 'mainnet' : 'testnet' })); setOk(`${confirm.label} is now live on ${confirm.mainnet ? 'mainnet' : 'testnet'}.`) }
      close()
      router.refresh()
    })
  }

  const mainnetConfirmBlocked = confirm != null && confirm.kind === 'tron' && confirm.to === 'mainnet' && confirmText.trim().toUpperCase() !== 'MAINNET'
  const confirmBrand = confirm && confirm.kind !== 'tron' ? confirm.brand : null

  return (
    <>
      {ok && <div className="adm-ok">{ok}</div>}
      {err && !confirm && <div className="adm-err adm-mb">{err}</div>}

      <div className="brand-grid">
        {brands.map(b => {
          const live = b.isCore ? (tronTestnet ? 'testnet' : 'mainnet') : activeEnvOf(b)
          const active = b.isCore || live !== null
          const shownEnv: Env = b.isCore ? (tronTestnet ? 'testnet' : 'mainnet') : (live ?? envSel[b.brand])
          const shownCode = codeFor(b, shownEnv)
          const icon = chainIcon(b.mainnet?.code ?? b.testnet?.code ?? '')
          const busy = pending && confirmBrand === b.brand
          return (
            <div key={b.brand} className={`net-card ${active ? 'active' : ''} ${shownEnv === 'testnet' ? 'testnet' : 'mainnet'}`}>
              <div className="net-card-top">
                <div className="net-card-ic">
                  {icon
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img className="brand-icon" src={icon} alt="" width={30} height={30} />
                    : <span className="brand-icon brand-icon--fallback">{b.label.slice(0, 1)}</span>}
                </div>
                <div className="net-card-h">
                  <b>{b.label}</b>
                  <span>{active ? (b.isCore ? 'Settlement network · always on' : `Live · ${shownEnv}`) : 'Off · not offered'}</span>
                </div>
                {b.isCore
                  ? <span className="net-core-chip">CORE</span>
                  : active
                    ? <span className="net-active-badge">● On</span>
                    : <span className="net-active-badge" style={{ opacity: 0.5 }}>○ Off</span>}
              </div>

              <div className="net-seg-row">
                <span>Environment</span>
                <div className="net-seg">
                  {(['testnet', 'mainnet'] as Env[]).map(env => (
                    <button key={env} type="button"
                      className={shownEnv === env ? 'on' : ''}
                      disabled={!availFor(b, env) || pending}
                      onClick={() => pickEnv(b, env)}>
                      {env === 'testnet' ? '🧪 Testnet' : '🌐 Mainnet'}
                    </button>
                  ))}
                </div>
              </div>

              <dl className="net-card-facts">
                <div><dt>Code</dt><dd className="mono">{shownCode ?? '—'}</dd></div>
                <div><dt>Gas coin</dt><dd className="mono">{b.nativeSymbol}</dd></div>
                <div><dt>Format</dt><dd className="mono">{b.addressFormat}</dd></div>
              </dl>

              <div className="net-card-actionrow">
                {b.isCore ? (
                  <span className="net-core-note">TRON always settles — switch its environment above.</span>
                ) : (
                  <>
                    <span className="lbl">{active ? 'Active on site' : 'Off'}</span>
                    <button type="button" role="switch" aria-checked={active} aria-label={`Toggle ${b.label}`}
                      className={`net-toggle ${active ? 'on' : ''}`} disabled={busy} onClick={() => toggle(b)} />
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {confirm && (
        <div className={`net-confirm ${confirm.kind === 'deactivate' ? '' : (confirm.kind === 'tron' ? confirm.to === 'mainnet' : confirm.mainnet) ? 'danger' : ''}`}>
          {confirm.kind === 'tron' && (
            <>
              <h3>{confirm.to === 'mainnet' ? 'Switch TRON to mainnet — real funds' : 'Switch TRON back to Nile testnet'}</h3>
              <p>
                {confirm.to === 'mainnet'
                  ? 'This points TRON settlement at live mainnet, where real funds move. Only do this once the wallet service is configured for mainnet and mainnet platform wallets exist.'
                  : 'This points TRON settlement back at the Nile testnet. No real funds are involved.'}
              </p>
              <ul className="net-runbook">
                <li>Web display, explorer links &amp; stats switch immediately.</li>
                <li>The Go wallet service applies the change on its <b>next restart</b>.</li>
                <li>Existing wallets &amp; transactions stay tagged to the network they were created on.</li>
              </ul>
              {confirm.to === 'mainnet' && (
                <label className="net-confirm-field">
                  <span>Type <b>MAINNET</b> to confirm</span>
                  <input className="adm-input" value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder="MAINNET" autoFocus spellCheck={false} />
                </label>
              )}
            </>
          )}

          {(confirm.kind === 'activate' || confirm.kind === 'switch') && (
            <>
              <h3>{confirm.kind === 'switch' ? `Move ${confirm.label} to ${confirm.mainnet ? 'mainnet' : 'testnet'}` : `Turn on ${confirm.label} · ${confirm.mainnet ? 'mainnet' : 'testnet'}`}</h3>
              <p>Offering this network lets creators pick it and users deposit on it{confirm.mainnet ? ' with real funds' : ''}. Do this only once the rail is truly ready.</p>
              <ul className="net-runbook">
                <li>The Go wallet service needs its RPC env (<b>EVM_RPC_&lt;CODE&gt;</b> / <b>SOLANA_RPC_&lt;CODE&gt;</b>) and a <b>restart</b>.</li>
                <li>Fund the chain’s <b>gas</b> + <b>platform-fee</b> treasury wallets before real money moves.</li>
                <li>Run a testnet create→draw E2E first — this toggle only makes the network <b>available</b>.</li>
              </ul>
            </>
          )}

          {confirm.kind === 'deactivate' && (
            <>
              <h3>Turn off {confirm.label}</h3>
              <p>Creators &amp; depositors will stop being offered {confirm.label}, and it disappears from the wallet pickers. This is non-destructive.</p>
              <ul className="net-runbook">
                <li>Existing wallets, transactions &amp; stats on this network are <b>kept</b>.</li>
                <li>In-flight lotteries already settling on it are unaffected.</li>
              </ul>
            </>
          )}

          {err && <div className="adm-err">{err}</div>}
          <div className="net-confirm-foot">
            <button type="button" className="adm-btn ghost" onClick={close} disabled={pending}>Cancel</button>
            <button type="button"
              className={`adm-btn ${confirm.kind !== 'deactivate' && (confirm.kind === 'tron' ? confirm.to === 'mainnet' : confirm.mainnet) ? 'danger' : 'primary'}`}
              onClick={run}
              disabled={pending || mainnetConfirmBlocked}>
              {pending ? 'Saving…'
                : confirm.kind === 'tron' ? `Switch to ${confirm.to === 'mainnet' ? 'Mainnet' : 'Nile'}`
                  : confirm.kind === 'deactivate' ? 'Turn off'
                    : confirm.kind === 'switch' ? 'Move' : 'Turn on'}
            </button>
          </div>
        </div>
      )}
    </>
  )
}
