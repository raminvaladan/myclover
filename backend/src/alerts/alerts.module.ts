import { Module } from '@nestjs/common'
import { AlertsService } from './alerts.service'
import { AlertsScheduler } from './alerts.scheduler'
import { WorkerHeartbeat, WorkerHeartbeatMonitor } from './worker-heartbeat'

/**
 * Admin alert subsystem. AlertsService is exported so other modules (admin-finance,
 * lottery/draw, …) can raise/resolve alerts; AlertsScheduler drives the periodic
 * DB-derived health checks. WorkerHeartbeat/-Monitor close the worker-death blind spot
 * (scale-topology Phase 6): the worker stamps liveness, an api-role process watches it.
 * SUPABASE_ADMIN comes from the global SupabaseModule.
 */
@Module({
  providers: [AlertsService, AlertsScheduler, WorkerHeartbeat, WorkerHeartbeatMonitor],
  exports: [AlertsService],
})
export class AlertsModule {}
