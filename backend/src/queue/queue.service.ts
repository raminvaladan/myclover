import { Injectable, Inject, Logger } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { JobHandler, QueueJob, QueueMessage } from './queue.types'

const QUEUE = 'onchain_ops'

/**
 * Drives the Supabase pgmq `onchain_ops` queue through the public wrapper RPCs (granted
 * to service_role only — see migration phase3a_onchain_queue_pgmq). Feature modules
 * enqueue jobs and register handlers; QueueWorker runs the consume loop.
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name)
  private readonly handlers = new Map<string, JobHandler>()

  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  /** Enqueue an on-chain job; returns the pgmq message id. `delaySeconds` defers visibility. */
  async enqueue(job: QueueJob, delaySeconds = 0): Promise<number> {
    const { data, error } = await this.supabase.rpc('queue_send', {
      p_queue: QUEUE,
      p_msg: job,
      p_delay: delaySeconds,
    })
    if (error) throw new Error(`queue_send(${job.type}) failed: ${error.message}`)
    this.logger.log(`enqueued ${job.type} → msg #${data}`)
    return data as number
  }

  /** Register the handler for a job type (feature modules call this on init). */
  registerHandler(type: string, handler: JobHandler): void {
    if (this.handlers.has(type)) this.logger.warn(`handler for "${type}" overwritten`)
    this.handlers.set(type, handler)
    this.logger.log(`queue handler registered: ${type}`)
  }

  getHandler(type: string): JobHandler | undefined {
    return this.handlers.get(type)
  }

  /** Read up to `qty` messages, hiding each for `vt` seconds while it is processed. */
  async read(vt: number, qty: number): Promise<QueueMessage[]> {
    const { data, error } = await this.supabase.rpc('queue_read', {
      p_queue: QUEUE,
      p_vt: vt,
      p_qty: qty,
    })
    if (error) throw new Error(`queue_read failed: ${error.message}`, { cause: error })
    return (data ?? []) as QueueMessage[]
  }

  /** Remove a completed message from the queue. */
  async remove(msgId: number): Promise<void> {
    const { error } = await this.supabase.rpc('queue_delete', { p_queue: QUEUE, p_msg_id: msgId })
    if (error) this.logger.error(`queue_delete #${msgId} failed: ${error.message}`)
  }

  /** Move a message to the archive — the dead-letter sink for permanently-failed jobs. */
  async archive(msgId: number): Promise<void> {
    const { error } = await this.supabase.rpc('queue_archive', { p_queue: QUEUE, p_msg_id: msgId })
    if (error) this.logger.error(`queue_archive #${msgId} failed: ${error.message}`)
  }

  /** Re-hide a message for `offsetSeconds` from now (used for retry backoff). */
  async setVisibility(msgId: number, offsetSeconds: number): Promise<void> {
    const { error } = await this.supabase.rpc('queue_set_vt', {
      p_queue: QUEUE,
      p_msg_id: msgId,
      p_vt_offset: offsetSeconds,
    })
    if (error) this.logger.error(`queue_set_vt #${msgId} failed: ${error.message}`)
  }
}
