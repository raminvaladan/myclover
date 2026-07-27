import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSettings, getPlatformWallets, getGameWallets, SWEEP_ROLES, type SweepRole } from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import SettingsClient from './SettingsClient'

export const dynamic = 'force-dynamic'

export default async function FinanceSettingsPage() {
  // need finance.view to open the section, and at least `approval` on finance.settings to use the
  // form (block ⇒ bounce back to the read-only finance overview).
  const { access } = await requireCapability('finance.view')
  if (!canSee(access, 'finance.settings')) redirect('/admin/finance')
  const [settings, wallets, games] = await Promise.all([getSettings(), getPlatformWallets(), getGameWallets()])

  // Only the money-holding roles are configurable here; `cold_external` rows are external addresses
  // with no key on file, so they never appear as a source.
  const lite = wallets
    .filter((w): w is typeof w & { role: SweepRole } => (SWEEP_ROLES as string[]).includes(w.role))
    .map((w) => ({
      id: w.id,
      role: w.role,
      address: w.address,
      isActive: w.isActive,
      // `balance.usdt` carries the NATIVE balance (the wallet service reports it under the
      // back-compat usdt_balance key). null ⇒ the wallet service could not be reached.
      native: w.offline ? null : w.balance!.usdt,
    }))

  return (
    <>
      <Link href="/admin/finance" className="adm-back">← Back to Finance</Link>
      <header className="adm-head">
        <div>
          <h1>Finance settings</h1>
          <p>Treasury wallets, cold storage &amp; sweep policy</p>
        </div>
      </header>
      <SettingsClient settings={settings} wallets={lite} games={games} />
    </>
  )
}
