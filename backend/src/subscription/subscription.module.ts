import { Module } from '@nestjs/common'
import { SubscriptionController } from './subscription.controller'
import { SubscriptionService } from './subscription.service'
import { SupabaseModule } from '../supabase/supabase.module'
import { NotificationModule } from '../notification/notification.module'

@Module({
  imports: [SupabaseModule, NotificationModule],
  controllers: [SubscriptionController],
  providers: [SubscriptionService],
  exports: [SubscriptionService],
})
export class SubscriptionModule {}
