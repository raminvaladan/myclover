import { Module } from '@nestjs/common'
import { LotteryController } from './lottery.controller'
import { LotteryService } from './lottery.service'
import { DrawService } from './draw.service'
import { LotteryScheduler } from './lottery.scheduler'
import { CreatorGuard } from './guards/creator.guard'
import { AdminGuard } from './guards/admin.guard'
import { SupabaseModule } from '../supabase/supabase.module'
import { NotificationModule } from '../notification/notification.module'
import { SubscriptionModule } from '../subscription/subscription.module'

@Module({
  imports: [SupabaseModule, NotificationModule, SubscriptionModule],
  controllers: [LotteryController],
  providers: [LotteryService, DrawService, LotteryScheduler, CreatorGuard, AdminGuard],
  exports: [LotteryService, DrawService],
})
export class LotteryModule {}
