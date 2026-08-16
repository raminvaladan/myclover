import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getFeeSettings, getFeeExposure } from '@/lib/admin/fees'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import FeesClient from './FeesClient'

export const dynamic = 'force-dynamic'

/**
 * /admin/finance/fees — every split the platform takes, in one console (marketplace F1).
 *
 * Before this page the classic-lottery split was a literal inside an INSERT statement, the games
 * rake lived in one settings key and the tournament fees in a nested object of the same key, and
 * nothing said what any of them were unless you read the code. The point of F1 is not the ability
 * to change them — it is that there is now ONE place that states them.
 *
 * Gate: `finance.view` to open the Finance section, and at least `approval` on `finance.fees` to
 * see the form at all. A separate capability from `finance.settings` on purpose — moving treasury
 * funds to cold storage and changing what creators earn are different powers.
 */
export default async function FinanceFeesPage() {
  const { access } = await requireCapability('finance.view')
  if (!canSee(access, 'finance.fees')) redirect('/admin/finance')

  const [fees, exposure] = await Promise.all([getFeeSettings(), getFeeExposure()])

  return (
    <>
      <Link href="/admin/finance" className="adm-back">← Back to Finance</Link>
      <header className="adm-head">
        <div>
          <h1>Fee splits</h1>
          <p>What the platform, creators and winners each take — across every paid thing on the platform</p>
        </div>
      </header>
      <FeesClient fees={fees} exposure={exposure} />
    </>
  )
}
