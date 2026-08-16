import { getActiveAlerts, getResolvedAlerts } from '@/lib/admin/alerts'
import { requireCapability } from '@/lib/admin/guard'
import AlertsBoard from './AlertsBoard'

export const dynamic = 'force-dynamic'

/**
 * /admin/alerts — the system alert feed. Active (open + acknowledged) alerts up top with
 * acknowledge / resolve controls, recently-resolved history below. Rows are raised by the
 * backend treasury/health scheduler and the Go wallet service; the board subscribes to
 * Supabase realtime so new alerts appear without a manual refresh, and the sidebar carries
 * a live unresolved-count badge.
 */
export default async function AlertsPage() {
  // AD1: the admin LAYOUT only proves you are an admin — it does not read your grants, so until
  // now any admin could open this page by typing the URL even with system.alerts blocked. The
  // sidebar hid the link, which is not the same thing as a gate.
  await requireCapability('system.alerts')
  const [active, resolved] = await Promise.all([getActiveAlerts(), getResolvedAlerts()])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Alerts</h1>
          <p>System-generated alerts that need a look — system health, gas, treasury, withdrawals and on-chain.</p>
        </div>
      </header>

      <AlertsBoard active={active} resolved={resolved} />
    </>
  )
}
