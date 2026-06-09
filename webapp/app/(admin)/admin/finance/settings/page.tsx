import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSettings, getPlatformWallets } from '@/lib/admin/finance'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import SettingsClient from './SettingsClient'

export const dynamic = 'force-dynamic'

export default async function FinanceSettingsPage() {
  // need finance.view to open the section, and at least `approval` on finance.settings to use the
  // form (block ⇒ bounce back to the read-only finance overview).
  const { access } = await requireCapability('finance.view')
  if (!canSee(access, 'finance.settings')) redirect('/admin/finance')
  const [settings, wallets] = await Promise.all([getSettings(), getPlatformWallets()])

  const lite = wallets.map((w) => ({
    id: w.id,
    role: w.role,
    address: w.address,
    isActive: w.isActive,
    usdt: w.offline ? null : w.balance!.usdt,
    trx: w.offline ? null : w.balance!.trx,
  }))

  return (
    <>
      <Link href="/admin/finance" className="adm-back">← Back to Finance</Link>
      <header className="adm-head">
        <div>
          <h1>Finance settings</h1>
          <p>Treasury wallets, cold storage &amp; alert thresholds</p>
        </div>
      </header>
      <SettingsClient settings={settings} wallets={lite} />
    </>
  )
}
