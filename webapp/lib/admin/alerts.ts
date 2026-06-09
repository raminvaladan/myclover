import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin alert feed (system-generated). SERVER-ONLY.
 *
 * Reads `public.admin_alerts` — the dedicated admin alert table (NOT the user-facing
 * `notifications` feed). Rows are raised by the backend (treasury / health scheduler)
 * and the Go wallet service (on-chain / network), coalesced by dedup_key, and carry a
 * severity + an open → acknowledged → resolved lifecycle. The admin acts on them at
 * /admin/alerts; the sidebar shows a live unresolved-count badge.
 */

export type AlertLevel = 'info' | 'warn' | 'crit'
export type AlertStatus = 'open' | 'acknowledged' | 'resolved'

export interface AdminAlert {
  id: string
  level: AlertLevel
  category: string
  dedup_key: string | null
  title: string
  detail: string | null
  data: Record<string, unknown>
  source: string
  status: AlertStatus
  occurrences: number
  first_seen_at: string
  last_seen_at: string
  acknowledged_at: string | null
  acknowledged_by: string | null
  resolved_at: string | null
  resolved_by: string | null
  created_at: string
}

export interface AlertCounts {
  open: number
  acknowledged: number
  unresolved: number
  crit: number
  warn: number
  info: number
}

const LEVEL_RANK: Record<AlertLevel, number> = { crit: 0, warn: 1, info: 2 }

/** Active feed (open + acknowledged), worst severity first then most-recently seen. */
export async function getActiveAlerts(limit = 200): Promise<AdminAlert[]> {
  const db = createAdminClient()
  const { data } = await db
    .from('admin_alerts')
    .select('*')
    .neq('status', 'resolved')
    .order('last_seen_at', { ascending: false })
    .limit(limit)
  const rows = (data || []) as AdminAlert[]
  return rows.sort(
    (a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || b.last_seen_at.localeCompare(a.last_seen_at),
  )
}

/** Recently resolved alerts, for the history strip. */
export async function getResolvedAlerts(limit = 25): Promise<AdminAlert[]> {
  const db = createAdminClient()
  const { data } = await db
    .from('admin_alerts')
    .select('*')
    .eq('status', 'resolved')
    .order('resolved_at', { ascending: false })
    .limit(limit)
  return (data || []) as AdminAlert[]
}

/** Counts derived from a set of active alerts (avoids extra round-trips on the page). */
export function countAlerts(active: AdminAlert[]): AlertCounts {
  let open = 0, acknowledged = 0, crit = 0, warn = 0, info = 0
  for (const a of active) {
    if (a.status === 'open') open++
    else if (a.status === 'acknowledged') acknowledged++
    if (a.level === 'crit') crit++
    else if (a.level === 'warn') warn++
    else info++
  }
  return { open, acknowledged, unresolved: open + acknowledged, crit, warn, info }
}
