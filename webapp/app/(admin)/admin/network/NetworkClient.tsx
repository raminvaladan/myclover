'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { NETWORKS, type NetworkCode } from '@/lib/network'
import { setActiveNetwork } from '@/lib/admin/network-actions'

const ICON = {
  flask: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h6M10 3v6L4.5 19a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3" /><path d="M7 15h10" /></svg>,
  globe: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" /></svg>,
}

export default function NetworkClient({ active }: { active: NetworkCode }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [target, setTarget] = useState<NetworkCode | null>(null)
  const [confirmText, setConfirmText] = useState('')
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')

  const codes: NetworkCode[] = ['nile', 'mainnet']

  const begin = (code: NetworkCode) => { setErr(''); setOk(''); setConfirmText(''); setTarget(code) }
  const cancel = () => { setTarget(null); setConfirmText(''); setErr('') }

  const confirm = () => {
    if (!target) return
    setErr('')
    start(async () => {
      const r = await setActiveNetwork(target, confirmText)
      if (r.ok) {
        setOk(`Platform is now on ${NETWORKS[r.network].label}.`)
        setTarget(null); setConfirmText('')
        router.refresh()
      } else {
        setErr(r.error)
      }
    })
  }

  return (
    <>
      {ok && <div className="adm-ok">{ok}</div>}

      <div className="net-cards">
        {codes.map((code) => {
          const n = NETWORKS[code]
          const isActive = code === active
          return (
            <div key={code} className={`net-card ${isActive ? 'active' : ''} ${n.isTestnet ? 'testnet' : 'mainnet'}`}>
              <div className="net-card-top">
                <div className="net-card-ic">{n.isTestnet ? ICON.flask : ICON.globe}</div>
                <div className="net-card-h">
                  <b>{n.short}</b>
                  <span>{n.isTestnet ? 'Sandbox — test funds, no real value' : 'Live — real funds move on TRON'}</span>
                </div>
                {isActive && <span className="net-active-badge">● Active</span>}
              </div>
              <dl className="net-card-facts">
                <div><dt>Node</dt><dd className="mono">{n.rpcUrl.replace('https://', '')}</dd></div>
                <div><dt>USDT</dt><dd className="mono">{n.usdtContract.slice(0, 6)}…{n.usdtContract.slice(-4)}</dd></div>
                <div><dt>Explorer</dt><dd className="mono">{n.explorerBase.replace('https://', '').replace('/#', '')}</dd></div>
              </dl>
              {!isActive && (
                <button type="button" className={`net-switch ${n.isTestnet ? '' : 'danger'}`} onClick={() => begin(code)} disabled={pending}>
                  Switch to {n.short}
                </button>
              )}
            </div>
          )
        })}
      </div>

      {target && (() => {
        const n = NETWORKS[target]
        const toMainnet = target === 'mainnet'
        return (
          <div className={`net-confirm ${toMainnet ? 'danger' : ''}`}>
            <h3>{toMainnet ? 'Switch to Mainnet — real funds' : 'Switch back to Nile testnet'}</h3>
            <p>
              {toMainnet
                ? 'This points the entire platform at live TRON, where real funds move. Only do this when the wallet service is configured for mainnet and mainnet platform wallets exist.'
                : 'This points the platform back at the Nile testnet. No real funds are involved.'}
            </p>
            <ul className="net-runbook">
              <li>Web display, explorer links &amp; stats switch to <b>{n.short}</b> immediately.</li>
              <li>The Go wallet service applies the change on its <b>next restart</b>.</li>
              <li>Existing wallets &amp; transactions stay tagged to the network they were created on.</li>
            </ul>
            {toMainnet && (
              <label className="net-confirm-field">
                <span>Type <b>MAINNET</b> to confirm</span>
                <input className="adm-input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="MAINNET" autoFocus spellCheck={false} />
              </label>
            )}
            {err && <div className="adm-err">{err}</div>}
            <div className="net-confirm-foot">
              <button type="button" className="adm-btn ghost" onClick={cancel} disabled={pending}>Cancel</button>
              <button
                type="button"
                className={`adm-btn ${toMainnet ? 'danger' : 'primary'}`}
                onClick={confirm}
                disabled={pending || (toMainnet && confirmText.trim().toUpperCase() !== 'MAINNET')}
              >
                {pending ? 'Switching…' : `Switch to ${n.short}`}
              </button>
            </div>
          </div>
        )
      })()}
    </>
  )
}
