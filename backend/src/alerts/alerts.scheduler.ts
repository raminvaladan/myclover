import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { AlertsService } from './alerts.service'
import { runsBackgroundJobs } from '../common/app-role'

/**
 * Runs the DB-derived admin health checks on a fixed interval (same plain-setInterval
 * pattern as LotteryScheduler / TreasuryScheduler). Gas + treasury balance checks need
 * the Go wallet service and are driven from TreasuryScheduler instead; this one only
 * touches the DB (pending withdrawals, unpaid prizes, failed-tx spikes, queue backlog,
 * connection pool, lock contention) and auto-resolves conditions that have cleared.
 */
@Injectable()
export class AlertsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertsScheduler.name)
  private interval: NodeJS.Timeout | null = null

  constructor(private readonly alerts: AlertsService) {}

  onModuleInit() {
    if (!runsBackgroundJobs()) {
      this.logger.log('Alerts scheduler disabled in this process (APP_ROLE=api)')
      return
    }
    this.interval = setInterval(() => this.tick(), 180_000) // every 3 minutes
    this.logger.log('Alerts scheduler started (3m interval)')
    setTimeout(() => this.tick(), 15_000) // first pass shortly after boot
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  private async tick() {
    try {
      await this.alerts.runDbChecks()
      await this.alerts.expireStaleRequests() // sweep stale RBAC approval-queue rows on the same cadence
    } catch (e) {
      this.logger.error(`Alert checks tick failed: ${e}`)
    }
  }
}
