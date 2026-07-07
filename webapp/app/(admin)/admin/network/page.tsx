import { getActiveNetwork } from '@/lib/admin/network'
import { requireCapability } from '@/lib/admin/guard'
import { getBrandRegistry } from '@/lib/admin/chains'
import NetworkAdminClient from './NetworkAdminClient'

export const dynamic = 'force-dynamic'

export default async function NetworkPage() {
  await requireCapability('system.network') // owner-only (ownerOnly capability → only the owner passes)
  const [net, brands] = await Promise.all([getActiveNetwork(true), getBrandRegistry()])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Networks</h1>
          <p>Turn networks on or off for the whole site, and pick testnet or mainnet for each one.</p>
        </div>
        <span className={`net-pill ${net.isTestnet ? 'testnet' : 'mainnet'}`}>
          {net.isTestnet ? '🧪' : '🌐'} TRON · {net.short}
        </span>
      </header>

      {!net.isTestnet && (
        <div className="adm-alert warn adm-mb">
          <span className="ic">🔴</span>
          <div><b>TRON is on mainnet.</b> — every deposit, ticket, prize and withdrawal moves real funds.</div>
        </div>
      )}

      <NetworkAdminClient brands={brands} tronTestnet={net.isTestnet} />

      <p className="mon-foot">
        Active networks are offered to creators &amp; depositors and appear in the wallet pickers; the rest stay hidden.
        TRON’s environment is stored in <code>platform_settings.current_network</code>; the wallet service applies a
        TRON switch on its next restart. Toggling an EVM/Solana network takes effect for new wallets right away.
      </p>
    </>
  )
}
