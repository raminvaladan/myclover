import { Body, Controller, Post, UseGuards } from '@nestjs/common'
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard'
import { AdminGuard } from '../lottery/guards/admin.guard'
import { CapabilityGuard } from '../lottery/guards/capability.guard'
import { CurrentUser } from '../auth/decorators/current-user.decorator'
import { AdminFinanceService } from './admin-finance.service'
import { GenerateWalletDto, SetActiveWalletDto, DeleteWalletDto, SweepDto, GasTopupDto } from './dto/admin-finance.dto'

/**
 * Admin treasury endpoints — all under /api/v1/admin/finance. Gated by AdminGuard AND the
 * `finance.settings` capability (allow/owner): CapabilityGuard closes the direct-API bypass so an
 * approval-level finance admin can't move funds straight from the API — their requests must go
 * through the approval queue and run under an approver's session.
 */
@Controller('admin/finance')
@UseGuards(JwtAuthGuard, AdminGuard, CapabilityGuard('finance.settings'))
export class AdminFinanceController {
  constructor(private readonly svc: AdminFinanceService) {}

  // POST /api/v1/admin/finance/wallets/generate
  @Post('wallets/generate')
  generate(@CurrentUser() me: { id: string }, @Body() dto: GenerateWalletDto) {
    return this.svc.generateWallet(dto.role, dto.label, me.id)
  }

  // POST /api/v1/admin/finance/wallets/set-active
  @Post('wallets/set-active')
  setActive(@Body() dto: SetActiveWalletDto) {
    return this.svc.setActiveWallet(dto.id, dto.role)
  }

  // POST /api/v1/admin/finance/wallets/delete
  @Post('wallets/delete')
  deleteWallet(@Body() dto: DeleteWalletDto) {
    return this.svc.deleteWallet(dto.id, dto.role)
  }

  // POST /api/v1/admin/finance/sweep
  @Post('sweep')
  sweep(@Body() dto: SweepDto) {
    return this.svc.sweep(dto.amountUsdt)
  }

  // POST /api/v1/admin/finance/gas-topup
  @Post('gas-topup')
  gasTopup(@Body() dto: GasTopupDto) {
    return this.svc.gasTopup(dto.toAddress, dto.amountTrx)
  }
}
