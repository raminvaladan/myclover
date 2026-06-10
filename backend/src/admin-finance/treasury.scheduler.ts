import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { AdminFinanceService } from './admin-finance.service'
import { runsBackgroundJobs } from '../common/app-role'

/**
 * Drives the treasury automations on a fixed interval (mirrors LotteryScheduler's
 * plain setInterval pattern). The actual gating lives in
 * AdminFinanceService.runAutomations() — this is a no-op until the admin enables
 * auto-sweep / auto-alert in Settings. Manual controls always work regardless.
 */
@Injectable()
export class TreasuryScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TreasuryScheduler.name)
  private interval: NodeJS.Timeout | null = null

  constructor(private readonly svc: AdminFinanceService) {}

  onModuleInit() {
    if (!runsBackgroundJobs()) {
      this.logger.log('Treasury scheduler disabled in this process (APP_ROLE=api)')
      return
    }
    this.interval = setInterval(() => this.tick(), 300_000) // every 5 minutes
    this.logger.log('Treasury scheduler started (5m interval)')
    setTimeout(() => this.tick(), 10_000) // first pass shortly after boot
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  private async tick() {
    try {
      await this.svc.runAutomations()
    } catch (e) {
      this.logger.error(`Treasury automation tick failed: ${e}`)
    }
  }
}
