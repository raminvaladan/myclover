import {
  Controller,
  Get,
  Post,
  Param,
  HttpCode,
  HttpStatus,
} from '@nestjs/common'
import { SubscriptionService } from './subscription.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'

@Controller('subscription')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  // GET /api/v1/subscription/status
  @Get('status')
  getStatus(@CurrentUser() me: { id: string }) {
    return this.subscriptionService.getStatus(me.id)
  }

  // POST /api/v1/subscription/purchase-pro
  @Post('purchase-pro')
  @HttpCode(HttpStatus.OK)
  purchasePro(@CurrentUser() me: { id: string }) {
    return this.subscriptionService.purchasePro(me.id)
  }

  // GET /api/v1/subscription/purchase-status/:id
  // Poll a "processing" Pro purchase: pending (confirming) → active (done) → gone (failed).
  @Get('purchase-status/:id')
  getPurchaseStatus(@CurrentUser() me: { id: string }, @Param('id') id: string) {
    return this.subscriptionService.getPurchaseStatus(me.id, id)
  }

  // GET /api/v1/subscription/history
  @Get('history')
  getHistory(@CurrentUser() me: { id: string }) {
    return this.subscriptionService.getHistory(me.id)
  }
}
