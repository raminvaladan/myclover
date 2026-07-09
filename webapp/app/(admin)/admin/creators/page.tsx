import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { getCreatorPlans, getCreatorConfig, getCreatorMonitor } from '@/lib/admin/creators-config'
import CreatorControlClient from './CreatorControlClient'

export const dynamic = 'force-dynamic'

/**
 * /admin/creators — the Creator Access control room (P6). View gated by `creators.view`; the edit forms
 * require `creators.config` (a view-only creators admin sees everything read-only). The applicant review
 * queue is the separate /admin/creator-applications page (P3).
 */
export default async function CreatorsControlPage() {
  const { access } = await requireCapability('creators.view')
  const canEdit = canSee(access, 'creators.config')
  const [plans, config, monitor] = await Promise.all([getCreatorPlans(), getCreatorConfig(), getCreatorMonitor()])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Creator plans &amp; policy</h1>
          <p>Tune the plan catalog, the creator-intake throttle and invite / application policy — changes apply live, no redeploy</p>
        </div>
      </header>
      <CreatorControlClient plans={plans} config={config} monitor={monitor} canEdit={canEdit} />
    </>
  )
}
