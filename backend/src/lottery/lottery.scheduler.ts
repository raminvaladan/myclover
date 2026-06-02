import { Injectable, Inject, Logger } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { DrawService } from './draw.service'

@Injectable()
export class LotteryScheduler {
  private readonly logger = new Logger(LotteryScheduler.name)
  private interval: NodeJS.Timeout | null = null

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly drawService: DrawService,
  ) {}

  onModuleInit() {
    this.interval = setInterval(() => this.checkExpiredLotteries(), 60_000)
    this.logger.log('Lottery scheduler started (60s interval)')
    setTimeout(() => this.checkExpiredLotteries(), 2_000)
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval)
  }

  async checkExpiredLotteries() {
    const now = new Date().toISOString()

    const { data: expired } = await this.supabase
      .from('lotteries')
      .select('id, title')
      .eq('status', 'active')
      .lte('ends_at', now)

    if (!expired || expired.length === 0) return

    this.logger.log(`Found ${expired.length} expired lotteries`)

    for (const lottery of expired) {
      try {
        this.logger.log(`Auto-drawing lottery "${lottery.title}"`)
        await this.drawService.executeDraw(lottery.id)
      } catch (err) {
        this.logger.error(`Failed to draw lottery ${lottery.id}: ${err}`)
      }
    }
  }
}
