'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { setChainActive } from '@/lib/admin/chains-actions'
import type { ChainFamilyGroup } from '@/lib/admin/chains'

const FAMILY_LABEL: Record<string, string> = {
  tron: 'TRON',
  evm: 'EVM — BNB Smart Chain · Base · Arbitrum · Polygon',
  solana: 'Solana',
}

export default function ChainRegistryClient({
  groups,
  activeNetwork,
}: {
  groups: ChainFamilyGroup[]
  activeNetwork: string
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<{ code: string; name: string; activate: boolean } | null>(null)

  const run = (code: string, activate: boolean) => {
    setErr(''); setBusy(code)
    start(async () => {
      const r = await setChainActive(code, activate)
      if (!r.ok) setErr(r.error)
      else router.refresh()
      setBusy(null); setConfirm(null)
    })
  }

  return (
    <section className="adm-mt">
      <div className="adm-head">
        <div>
          <h2>Chains</h2>
          <p>Every network the platform knows about. Active chains are offered to creators &amp; depositors; dormant ones show as “coming soon”.</p>
        </div>
      </div>

      {err && <div className="adm-err adm-mb">{err}</div>}

      {groups.map(g => (
        <div key={g.family} className="adm-mb">
          <p className="mon-foot" style={{ marginBottom: 8 }}>{FAMILY_LABEL[g.family] ?? g.family}</p>
          <div className="net-cards">
            {g.chains.map(c => {
              const isBound = c.code === activeNetwork
              const stables = c.tokens.filter(t => !t.is_native && t.is_active).map(t => t.symbol)
              return (
                <div key={c.code} className={`net-card ${c.is_active ? 'active' : ''} ${c.is_testnet ? 'testnet' : 'mainnet'}`}>
                  <div className="net-card-top">
                    <div className="net-card-h">
                      <b>{c.display_name}</b>
                      <span>{c.is_active ? (isBound ? 'Active · bound network' : 'Active · offered') : 'Dormant · coming soon'}</span>
                    </div>
                    {c.is_active
                      ? <span className="net-active-badge">● Active</span>
                      : <span className="net-active-badge" style={{ opacity: 0.5 }}>○ Dormant</span>}
                  </div>
                  <dl className="net-card-facts">
                    <div><dt>Code</dt><dd className="mono">{c.code}</dd></div>
                    <div><dt>Gas</dt><dd className="mono">{c.native_symbol}</dd></div>
                    <div><dt>Tokens</dt><dd className="mono">{stables.length ? stables.join(' · ') : '—'}</dd></div>
                    <div><dt>Format</dt><dd className="mono">{c.address_format}</dd></div>
                  </dl>
                  {isBound ? (
                    <button type="button" className="net-switch" disabled>Platform’s active network</button>
                  ) : (
                    <button
                      type="button"
                      className={`net-switch ${c.is_active ? 'danger' : ''}`}
                      onClick={() => setConfirm({ code: c.code, name: c.display_name, activate: !c.is_active })}
                      disabled={pending && busy === c.code}
                    >
                      {c.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ))}

      {confirm && (
        <div className={`net-confirm ${confirm.activate ? 'danger' : ''}`}>
          <h3>{confirm.activate ? `Activate ${confirm.name}` : `Deactivate ${confirm.name}`}</h3>
          {confirm.activate ? (
            <>
              <p>Offering this chain lets creators pick it and users deposit on it. Do this only once the rail is truly ready.</p>
              <ul className="net-runbook">
                <li>The Go wallet service needs its RPC env (<b>EVM_RPC_&lt;CODE&gt;</b> / <b>SOLANA_RPC_&lt;CODE&gt;</b>) and a <b>restart</b>.</li>
                <li>Fund the chain’s <b>gas</b> + <b>platform-fee</b> treasury wallets before real money moves.</li>
                <li>Run a testnet/devnet create→draw E2E first — this toggle only makes the chain <b>available</b>.</li>
              </ul>
            </>
          ) : (
            <>
              <p>Creators &amp; depositors will stop being offered {confirm.name}. This is non-destructive.</p>
              <ul className="net-runbook">
                <li>Existing wallets, transactions &amp; stats on this chain are <b>kept</b>.</li>
                <li>In-flight lotteries already settling on this chain are unaffected.</li>
              </ul>
            </>
          )}
          <div className="net-confirm-foot">
            <button type="button" className="adm-btn ghost" onClick={() => setConfirm(null)} disabled={pending}>Cancel</button>
            <button
              type="button"
              className={`adm-btn ${confirm.activate ? 'danger' : 'primary'}`}
              onClick={() => run(confirm.code, confirm.activate)}
              disabled={pending}
            >
              {pending ? 'Saving…' : confirm.activate ? 'Activate' : 'Deactivate'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
