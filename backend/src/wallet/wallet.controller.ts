import { Controller, Get } from '@nestjs/common'
import { WalletService } from './wallet.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'

@Controller('wallets')
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  // GET /api/v1/wallets/me
  @Get('me')
  getMe(@CurrentUser() me: { id: string }) {
    return this.walletService.getMyWallet(me.id)
  }

  // GET /api/v1/wallets/me/balance  → { usdt_balance, trx_balance, address }
  @Get('me/balance')
  getBalance(@CurrentUser() me: { id: string }) {
    return this.walletService.getBalance(me.id)
  }

  // GET /api/v1/wallets/me/transactions
  @Get('me/transactions')
  getTransactions(@CurrentUser() me: { id: string }) {
    return this.walletService.getMyTransactions(me.id)
  }
}
