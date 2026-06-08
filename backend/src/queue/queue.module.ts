import { Module, OnModuleInit } from '@nestjs/common'
import { SupabaseModule } from '../supabase/supabase.module'
import { QueueService } from './queue.service'
import { QueueWorker } from './queue.worker'
import { JobType } from './queue.types'

/**
 * Async on-chain operations queue (Phase 3). Built on Supabase pgmq via service_role
 * wrapper RPCs. Exports QueueService so feature modules (lottery, subscription, …) can
 * enqueue jobs and register handlers; QueueWorker runs the in-process consume loop.
 */
@Module({
  imports: [SupabaseModule],
  providers: [QueueService, QueueWorker],
  exports: [QueueService],
})
export class QueueModule implements OnModuleInit {
  constructor(private readonly queue: QueueService) {}

  onModuleInit(): void {
    // Self-test handler — lets us enqueue a `healthcheck` job and confirm the loop runs
    // end-to-end (the worker logs the ✓). Cheap and harmless to keep as a liveness probe.
    this.queue.registerHandler(JobType.HEALTHCHECK, async () => {
      /* no-op; QueueWorker logs success on completion */
    })
  }
}
