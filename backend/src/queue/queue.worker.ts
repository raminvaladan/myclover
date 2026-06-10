import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common'
import { QueueService } from './queue.service'
import { QueueMessage } from './queue.types'
import { runsBackgroundJobs } from '../common/app-role'

const POLL_MS = 2_000 // how often to check the queue
const VT_SECONDS = 90 // how long a job stays hidden while a worker holds it
const MAX_INFLIGHT = 4 // concurrency cap on simultaneous on-chain jobs
const MAX_ATTEMPTS = 5 // after this many reads a job is archived as a dead-letter
const READ_RETRY_MS = 300 // wait before a single immediate retry of a failed queue read
const READ_FAIL_ESCALATE = 5 // consecutive read failures before a WARN becomes an ERROR

/** Unwrap the real reason hidden under undici's opaque "TypeError: fetch failed". */
function describeCause(e: unknown): string {
  if (!(e instanceof Error)) return String(e)
  const cause = (e as Error & { cause?: unknown }).cause
  if (cause instanceof Error) return `${e.message} → ${cause.message}`
  if (cause && typeof cause === 'object') {
    const c = cause as { message?: string; code?: string; details?: string }
    const extra = c.message ?? c.code ?? c.details
    return extra ? `${e.message} → ${extra}` : e.message
  }
  return e.message
}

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
  private consecutiveReadFailures = 0

  constructor(private readonly queue: QueueService) {}

  onModuleInit(): void {
    if (!runsBackgroundJobs()) {
      this.logger.log('on-chain queue worker disabled in this process (APP_ROLE=api)')
      return
    }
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
      msgs = await this.readWithRetry(VT_SECONDS, capacity)
      this.consecutiveReadFailures = 0
    } catch (e) {
      this.onReadFailure(e)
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

  /**
   * Read the queue, retrying once after a short delay. The link to Supabase is
   * remote (Cloudflare-fronted, high-latency), so an isolated `fetch failed` is
   * almost always a transient blip that the immediate retry clears — keeping it
   * out of the logs entirely.
   */
  private async readWithRetry(vt: number, qty: number): Promise<QueueMessage[]> {
    try {
      return await this.queue.read(vt, qty)
    } catch {
      await new Promise((r) => setTimeout(r, READ_RETRY_MS))
      return this.queue.read(vt, qty) // a second failure propagates to tick()
    }
  }

  /**
   * A read failure is self-healing: pgmq keeps the messages and the next tick
   * retries, so an isolated failure is a WARN, not an ERROR. Only a sustained
   * run (Supabase genuinely unreachable) escalates to ERROR.
   */
  private onReadFailure(e: unknown): void {
    this.consecutiveReadFailures++
    const detail = `queue read failed (${this.consecutiveReadFailures}× in a row): ${describeCause(e)}`
    if (this.consecutiveReadFailures >= READ_FAIL_ESCALATE) {
      this.logger.error(`${detail} — Supabase may be unreachable`)
    } else {
      this.logger.warn(`${detail} — self-healing, retrying next tick`)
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
