import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, Query, HttpCode, HttpStatus,
} from '@nestjs/common'
import { MessageService } from './message.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'

@Controller('messages')
export class MessageController {
  constructor(private readonly svc: MessageService) {}

  // GET /api/v1/messages/conversations
  @Get('conversations')
  getConversations(@CurrentUser() me: { id: string }) {
    return this.svc.getMyConversations(me.id)
  }

  // POST /api/v1/messages/conversations/:userId  — start/get conversation
  @Post('conversations/:userId')
  @HttpCode(HttpStatus.OK)
  startConversation(
    @CurrentUser() me: { id: string },
    @Param('userId') userId: string,
  ) {
    return this.svc.getOrCreateConversation(me.id, userId)
  }

  // GET /api/v1/messages/:conversationId
  @Get(':conversationId')
  getMessages(
    @CurrentUser() me: { id: string },
    @Param('conversationId') convId: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.svc.getMessages(me.id, convId, cursor)
  }

  // POST /api/v1/messages/:conversationId
  @Post(':conversationId')
  send(
    @CurrentUser() me: { id: string },
    @Param('conversationId') convId: string,
    @Body() body: { body: string },
  ) {
    return this.svc.sendMessage(me.id, convId, body.body)
  }

  // PATCH /api/v1/messages/msg/:messageId
  @Patch('msg/:messageId')
  edit(
    @CurrentUser() me: { id: string },
    @Param('messageId') msgId: string,
    @Body() body: { body: string },
  ) {
    return this.svc.editMessage(me.id, msgId, body.body)
  }

  // DELETE /api/v1/messages/msg/:messageId
  @Delete('msg/:messageId')
  @HttpCode(HttpStatus.OK)
  delete(
    @CurrentUser() me: { id: string },
    @Param('messageId') msgId: string,
  ) {
    return this.svc.deleteMessage(me.id, msgId)
  }

  // GET /api/v1/messages/unread/count
  @Get('unread/count')
  unreadCount(@CurrentUser() me: { id: string }) {
    return this.svc.getUnreadCount(me.id)
  }
}
