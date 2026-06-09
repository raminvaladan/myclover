import { Injectable, Inject, Logger } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

/**
 * MY CLOVER — admin alert emitter.
 *
 * Thin, best-effort wrapper over the DB alert primitives:
 *   • raise_admin_alert()      — raise/coalesce an alert (dedup_key keeps a recurring
 *                                condition to ONE open row, occurrences++, no spam)
 *   • resolve_admin_alert()    — auto-resolve a condition that has cleared
 *   • admin_run_alert_checks() — DB-derived health checks (driven by AlertsScheduler)
 *
 * These write to `public.admin_alerts`, NOT the user-facing `notifications` table. The
 * admin panel reads/acks them at /admin/alerts. Every method swallows its own errors so
 * alerting never breaks the caller (a draw, a sweep, a scheduler tick).
 */

export type AlertLevel = 'info' | 'warn' | 'crit'

export interface RaiseAlertInput {
  level: AlertLevel
  category: 'health' | 'gas' | 'treasury' | 'withdrawal' | 'payout' | 'onchain' | 'network' | 'security'
  title: string
  detail?: string
  data?: Record<string, unknown>
  /** Coalesces a recurring condition into one open row; omit for one-off event alerts. */
  dedupKey?: string
  source?: string
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name)

  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  /** Raise (or refresh) an admin alert. Best-effort — never throws into the caller. */
  async raise(input: RaiseAlertInput): Promise<void> {
    try {
      const { error } = await this.supabase.rpc('raise_admin_alert', {
        p_level: input.level,
        p_category: input.category,
        p_title: input.title,
        p_detail: input.detail ?? null,
        p_data: input.data ?? {},
        p_dedup_key: input.dedupKey ?? null,
        p_source: input.source ?? 'backend',
      })
      if (error) this.logger.warn(`raise_admin_alert failed: ${error.message}`)
    } catch (e) {
      this.logger.warn(`raise_admin_alert threw: ${e}`)
    }
  }

  /** Resolve every non-resolved alert for a dedup key (the condition has cleared). */
  async resolve(dedupKey: string): Promise<void> {
    try {
      const { error } = await this.supabase.rpc('resolve_admin_alert', { p_dedup_key: dedupKey })
      if (error) this.logger.warn(`resolve_admin_alert(${dedupKey}) failed: ${error.message}`)
    } catch (e) {
      this.logger.warn(`resolve_admin_alert threw: ${e}`)
    }
  }

  /** Run the DB-derived health checks (raise/auto-resolve). Driven by AlertsScheduler. */
  async runDbChecks(): Promise<void> {
    try {
      const { error } = await this.supabase.rpc('admin_run_alert_checks')
      if (error) this.logger.warn(`admin_run_alert_checks failed: ${error.message}`)
    } catch (e) {
      this.logger.warn(`admin_run_alert_checks threw: ${e}`)
    }
  }

  /**
   * Expire stale RBAC approval requests: pending rows past their deadline → 'expired' (never
   * auto-run), and rows stuck 'executing' after a crash → 'failed' for manual review. Piggybacks
   * on the alert scheduler so the approval queue can't fill up with zombie rows. Best-effort.
   */
  async expireStaleRequests(): Promise<void> {
    try {
      const { error } = await this.supabase.rpc('expire_stale_action_requests')
      if (error) this.logger.warn(`expire_stale_action_requests failed: ${error.message}`)
    } catch (e) {
      this.logger.warn(`expire_stale_action_requests threw: ${e}`)
    }
  }
}
