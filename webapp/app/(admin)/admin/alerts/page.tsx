import { getActiveAlerts, getResolvedAlerts } from '@/lib/admin/alerts'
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
