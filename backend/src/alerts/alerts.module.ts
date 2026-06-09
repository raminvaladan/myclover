import { Module } from '@nestjs/common'
import { AlertsService } from './alerts.service'
import { AlertsScheduler } from './alerts.scheduler'

/**
 * Admin alert subsystem. AlertsService is exported so other modules (admin-finance,
 * lottery/draw, …) can raise/resolve alerts; AlertsScheduler drives the periodic
 * DB-derived health checks. SUPABASE_ADMIN comes from the global SupabaseModule.
 */
@Module({
  providers: [AlertsService, AlertsScheduler],
  exports: [AlertsService],
})
export class AlertsModule {}
