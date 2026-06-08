import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common'
import { QueueService } from './queue.service'
import { QueueMessage } from './queue.types'

const POLL_MS = 2_000 // how often to check the queue
const VT_SECONDS = 90 // how long a job stays hidden while a worker holds it
const MAX_INFLIGHT = 4 // concurrency cap on simultaneous on-chain jobs
const MAX_ATTEMPTS = 5 // after this many reads a job is archived as a dead-letter

/**
 * Single in-process consumer for the on-chain queue. Polls every POLL_MS and dispatches
 * up to MAX_INFLIGHT jobs concurrently WITHOUT awaiting them — so a slow draw never holds
 * up a fast ticket payment, while MAX_INFLIGHT still caps load on the wallet service.
 *
 * Delivery is at-least-once (visibility timeout + crash recovery), so handlers MUST be
 * idempotent. Failures retry with exponential backoff up to MAX_ATTEMPTS, then archive.
 */
@Injectable()
export class QueueWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueWorker.name)
  private timer: NodeJS.Timeout | null = null
  private inFlight = 0

  constructor(private readonly queue: QueueService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => this.tick(), POLL_MS)
    this.logger.log(
      `on-chain queue worker started (poll ${POLL_MS}ms · vt ${VT_SECONDS}s · max ${MAX_INFLIGHT} in-flight)`,
    )
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
  }

  private async tick(): Promise<void> {
    const capacity = MAX_INFLIGHT - this.inFlight
    if (capacity <= 0) return
    let msgs: QueueMessage[]
    try {
      msgs = await this.queue.read(VT_SECONDS, capacity)
    } catch (e) {
      this.logger.error(`queue read failed: ${e}`)
      return
    }
    for (const msg of msgs) {
      this.inFlight++
      // fire-and-forget: do NOT await, so fast jobs aren't stuck behind slow ones.
      void this.process(msg).finally(() => {
        this.inFlight--
      })
    }
  }

  /** Process one message. Never throws — success removes it, failure retries or archives. */
  private async process(msg: QueueMessage): Promise<void> {
    const job = msg.message
    const handler = job?.type ? this.queue.getHandler(job.type) : undefined
    if (!handler) {
      this.logger.warn(`no handler for "${job?.type}" — archiving msg #${msg.msg_id}`)
      await this.queue.archive(msg.msg_id)
      return
    }
    try {
      await handler(job, msg)
      await this.queue.remove(msg.msg_id)
      this.logger.log(`✓ ${job.type} (msg #${msg.msg_id})`)
    } catch (e) {
      if (msg.read_ct >= MAX_ATTEMPTS) {
        this.logger.error(
          `✗ ${job.type} (msg #${msg.msg_id}) failed ${msg.read_ct}× — dead-lettering: ${e}`,
        )
        await this.queue.archive(msg.msg_id)
      } else {
        const backoff = Math.min(60, 2 ** msg.read_ct) // 2, 4, 8, 16, 32, 60s
        this.logger.warn(
          `retry ${job.type} (msg #${msg.msg_id}, read ${msg.read_ct}) in ${backoff}s: ${e}`,
        )
        await this.queue.setVisibility(msg.msg_id, backoff)
      }
    }
  }
}
