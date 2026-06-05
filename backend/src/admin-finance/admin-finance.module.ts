import { Module } from '@nestjs/common'
import { AdminFinanceController } from './admin-finance.controller'
import { AdminFinanceService } from './admin-finance.service'
import { TreasuryScheduler } from './treasury.scheduler'

@Module({
  controllers: [AdminFinanceController],
  providers: [AdminFinanceService, TreasuryScheduler],
})
export class AdminFinanceModule {}
