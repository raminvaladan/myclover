import { getActiveNetwork } from '@/lib/admin/network'
import { requireCapability } from '@/lib/admin/guard'
import NetworkClient from './NetworkClient'

export const dynamic = 'force-dynamic'

export default async function NetworkPage() {
  await requireCapability('system.network') // owner-only (ownerOnly capability → only the owner passes)
  const net = await getActiveNetwork(true)

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Network</h1>
          <p>Choose which TRON network the entire platform runs on.</p>
        </div>
        <span className={`net-pill ${net.isTestnet ? 'testnet' : 'mainnet'}`}>
          {net.isTestnet ? '🧪' : '🌐'} {net.short}
        </span>
      </header>

      {!net.isTestnet && (
        <div className="adm-alert warn adm-mb">
          <span className="ic">🔴</span>
          <div><b>Mainnet is live.</b> — every deposit, ticket, prize and withdrawal moves real USDT.</div>
        </div>
      )}

      <NetworkClient active={net.code} />

      <p className="mon-foot">
        Stored in <code>platform_settings.current_network</code> · web &amp; stats follow instantly · the wallet
        service applies the change on its next restart.
      </p>
    </>
  )
}
