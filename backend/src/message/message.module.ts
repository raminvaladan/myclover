import { Module } from '@nestjs/common'
import { MessageController } from './message.controller'
import { MessageService } from './message.service'
import { SupabaseModule } from '../supabase/supabase.module'
import { BlockModule } from '../block/block.module'

@Module({
  imports: [SupabaseModule, BlockModule],
  controllers: [MessageController],
  providers: [MessageService],
  exports: [MessageService],
})
export class MessageModule {}
