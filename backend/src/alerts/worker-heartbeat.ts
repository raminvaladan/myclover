import { Injectable, Inject, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { AlertsService } from './alerts.service'
import { appRole, runsBackgroundJobs } from '../common/app-role'

/**
 * MY CLOVER — worker liveness heartbeat (scale-topology Phase 6).
 *
 * THE BLIND SPOT THIS CLOSES: every periodic check — including AlertsScheduler itself —
 * runs INSIDE the worker process (APP_ROLE=worker). If that process dies or wedges, the
 * queue (draws, payouts, ticket payments) silently stalls and the very subsystem that
 * should raise the alarm is dead with it. PM2 auto-restarts a crashed worker, but a
 * wedged/looping one — or repeated crash-restart churn — would go unnoticed.
 *
 * Design (same DB the admin panel already watches, no new infra):
 *   WorkerHeartbeat (worker role) — stamps `platform_settings.worker_heartbeat`
 *     every 60s. The stamp is best-effort and must never disturb real work.
 *   WorkerHeartbeatMonitor (api role, cluster instance 0 only) — every 3 min reads the
 *     stamp's age from an INDEPENDENT process. Stale (> WORKER_HEARTBEAT_STALE_MS,
 *     default 5 min) → raises a dedup-coalesced crit alert at /admin/alerts; fresh
 *     again → auto-resolves it. If the api tier itself is down, the whole site is down
 *     and that is noticed without our help — the worker was the silent failure mode.
 */

const HEARTBEAT_KEY = 'worker_heartbeat'
const BEAT_MS = 60_000 // worker stamps once a minute
const CHECK_MS = 180_000 // monitor checks every 3 minutes (alert dedup makes re-raises free)
const FIRST_CHECK_MS = 45_000 // give a freshly-deployed worker time to write its first beat
const STALE_MS = Number(process.env.WORKER_HEARTBEAT_STALE_MS || 300_000)
const DEDUP_KEY = 'worker-heartbeat-stale'

@Injectable()
export class WorkerHeartbeat implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeat.name)
  private interval: NodeJS.Timeout | null = null

  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  onModuleInit() {
    if (!runsBackgroundJobs()) return // api processes don't beat — they're being watched FOR the worker
    this.interval = setInterval(() => this.beat(), BEAT_MS)
    this.logger.log(`Worker heartbeat started (${BEAT_MS / 1000}s interval)`)
    void this.beat() // first stamp immediately so the monitor never false-alarms on deploy
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  /**
   * Stamp liveness. Best-effort — a failed beat only logs (the monitor will tell the admin).
   * The Supabase link is remote and occasionally flaky (same blips queue.worker documents),
   * and supabase-js fetch has NO default timeout — so each attempt is capped at 10s and a
   * failed/hung one gets ONE quick retry. With 60s beats vs a 300s stale threshold, a false
   * alarm then needs ~8 consecutive failed attempts — i.e. the link is genuinely down.
   */
  private async beat(): Promise<void> {
    if (!(await this.tryWrite())) {
      await new Promise((r) => setTimeout(r, 2_000))
      if (!(await this.tryWrite())) this.logger.warn('heartbeat write failed twice — skipping this beat')
    }
  }

  private async tryWrite(): Promise<boolean> {
    try {
      const now = new Date().toISOString()
      const { error } = await this.supabase
        .from('platform_settings')
        .upsert({ key: HEARTBEAT_KEY, value: now, updated_at: now }, { onConflict: 'key' })
        .abortSignal(AbortSignal.timeout(10_000)) // a hung socket must not stall the stamp
      return !error
    } catch {
      return false
    }
  }
}

@Injectable()
export class WorkerHeartbeatMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatMonitor.name)
  private interval: NodeJS.Timeout | null = null

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly alerts: AlertsService,
  ) {}

  onModuleInit() {
    // Watch only from a process that does NOT host the worker (role 'api'); in 'all'
    // mode the watcher would share the worker's fate, which is exactly the blind spot.
    // One watcher is enough — PM2 cluster instance 0 (NODE_APP_INSTANCE is set by PM2).
    if (appRole() !== 'api') return
    if ((process.env.NODE_APP_INSTANCE ?? '0') !== '0') return
    this.interval = setInterval(() => this.check(), CHECK_MS)
    this.logger.log(
      `Worker heartbeat monitor started (check ${CHECK_MS / 1000}s · stale after ${STALE_MS / 1000}s)`,
    )
    setTimeout(() => this.check(), FIRST_CHECK_MS)
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  private async check(): Promise<void> {
    try {
      const { data, error } = await this.supabase
        .from('platform_settings')
        .select('updated_at')
        .eq('key', HEARTBEAT_KEY)
        .maybeSingle()
      if (error) {
        this.logger.warn(`heartbeat read failed: ${error.message}`)
        return // can't see the DB ≠ worker is dead — don't false-alarm
      }
      const ageMs = data?.updated_at ? Date.now() - new Date(data.updated_at).getTime() : Infinity
      if (ageMs > STALE_MS) {
        const ageTxt = Number.isFinite(ageMs) ? `${Math.round(ageMs / 1000)}s old` : 'missing'
        await this.alerts.raise({
          level: 'crit',
          category: 'health',
          title: '⛔ Background worker not responding',
          detail:
            `Worker heartbeat is ${ageTxt} (threshold ${STALE_MS / 1000}s). The on-chain queue ` +
            `(draws, payouts, ticket payments) and all schedulers are stalled. ` +
            `Check: pm2 ls / pm2 logs clover-worker / pm2 restart clover-worker.`,
          dedupKey: DEDUP_KEY,
          source: 'monitor',
        })
      } else {
        await this.alerts.resolve(DEDUP_KEY) // condition cleared → close the open alert
      }
    } catch (e) {
      this.logger.warn(`heartbeat check threw: ${e}`)
    }
  }
}
