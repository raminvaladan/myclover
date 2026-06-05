import { Module } from '@nestjs/common'
import { BlockController } from './block.controller'
import { BlockService } from './block.service'
import { SupabaseModule } from '../supabase/supabase.module'

@Module({
  imports: [SupabaseModule],
  controllers: [BlockController],
  providers: [BlockService],
  exports: [BlockService],
})
export class BlockModule {}
