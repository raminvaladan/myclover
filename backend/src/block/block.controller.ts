import {
  Controller, Get, Post, Delete,
  Param, ParseUUIDPipe, HttpCode, HttpStatus,
} from '@nestjs/common'
import { BlockService } from './block.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'

@Controller('blocks')
export class BlockController {
  constructor(private readonly svc: BlockService) {}

  // GET /api/v1/blocks  — users I've blocked
  @Get()
  list(@CurrentUser() me: { id: string }) {
    return this.svc.listBlocked(me.id)
  }

  // GET /api/v1/blocks/status/:userId
  @Get('status/:userId')
  status(
    @CurrentUser() me: { id: string },
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.svc.getStatus(me.id, userId)
  }

  // POST /api/v1/blocks/:userId  — block
  @Post(':userId')
  @HttpCode(HttpStatus.OK)
  block(
    @CurrentUser() me: { id: string },
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.svc.block(me.id, userId)
  }

  // DELETE /api/v1/blocks/:userId  — unblock
  @Delete(':userId')
  @HttpCode(HttpStatus.OK)
  unblock(
    @CurrentUser() me: { id: string },
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.svc.unblock(me.id, userId)
  }
}
