import { Module } from '@nestjs/common'
import { FollowController } from './follow.controller'
import { FollowService } from './follow.service'
import { SupabaseModule } from '../supabase/supabase.module'
import { NotificationModule } from '../notification/notification.module'

@Module({
  imports: [SupabaseModule, NotificationModule],
  controllers: [FollowController],
  providers: [FollowService],
  exports: [FollowService],
})
export class FollowModule {}
