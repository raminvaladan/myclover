import { Injectable, Inject, Logger } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { DrawService } from './draw.service'
import { runsBackgroundJobs } from '../common/app-role'

@Injectable()
export class LotteryScheduler {
  private readonly logger = new Logger(LotteryScheduler.name)
  private interval: NodeJS.Timeout | null = null

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly drawService: DrawService,
  ) {}

  onModuleInit() {
    if (!runsBackgroundJobs()) {
      this.logger.log('Lottery scheduler disabled in this process (APP_ROLE=api)')
      return
    }
    this.interval = setInterval(() => this.checkExpiredLotteries(), 60_000)
    this.logger.log('Lottery scheduler started (60s interval)')
    setTimeout(() => this.checkExpiredLotteries(), 2_000)
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  async checkExpiredLotteries() {
    const now = new Date().toISOString()

    // (a) Active lotteries past their end time → time to draw.
    const { data: expired } = await this.supabase
      .from('lotteries')
      .select('id, title, status')
      .eq('status', 'active')
      .lte('ends_at', now)

    // (b) Lotteries stuck in 'drawing' → a draw that started but didn't finish (server
    //     crashed mid-draw, or while several were due at once). This is the recovery path:
    //     once the server is back online they get re-queued so winners are drawn and prizes
    //     paid. claim_lottery_for_draw only re-claims a 'drawing' whose stamp has gone STALE,
    //     so a genuinely in-flight draw is left alone — no duplicate work.
    const { data: stuck } = await this.supabase
      .from('lotteries')
      .select('id, title, status')
      .eq('status', 'drawing')

    const candidates = [...(expired ?? []), ...(stuck ?? [])]
    if (candidates.length === 0) return

    // enqueueDraw is atomic + idempotent: it claims the lottery and enqueues a durable
    // pgmq job (which survives restarts), and the draw handler never re-draws or double-pays.
    let queued = 0
    for (const lottery of candidates) {
      try {
        if (await this.drawService.enqueueDraw(lottery.id)) {
          queued++
          this.logger.log(`Queued draw for "${lottery.title}" (was ${lottery.status})`)
        }
      } catch (err) {
        this.logger.error(`Failed to enqueue draw for ${lottery.id}: ${err}`)
      }
    }
    if (queued > 0) this.logger.log(`Enqueued ${queued} draw(s) this tick`)
  }
}
