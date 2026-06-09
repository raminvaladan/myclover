import { Module } from '@nestjs/common'
import { AdminFinanceController } from './admin-finance.controller'
import { AdminFinanceService } from './admin-finance.service'
import { TreasuryScheduler } from './treasury.scheduler'
import { AlertsModule } from '../alerts/alerts.module'

@Module({
  imports: [AlertsModule],
  controllers: [AdminFinanceController],
  providers: [AdminFinanceService, TreasuryScheduler],
})
export class AdminFinanceModule {}
