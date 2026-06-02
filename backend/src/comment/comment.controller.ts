import {
  Controller, Get, Post, Delete,
  Param, Body, HttpCode, HttpStatus,
} from '@nestjs/common'
import { CommentService } from './comment.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'
import { IsString, IsOptional, IsUUID, MaxLength, MinLength } from 'class-validator'

class CreateCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  body: string

  @IsOptional()
  @IsUUID()
  parent_id?: string
}

@Controller('lotteries/:lotteryId/comments')
export class CommentController {
  constructor(private readonly commentService: CommentService) {}

  // GET /api/v1/lotteries/:lotteryId/comments
  @Get()
  @HttpCode(HttpStatus.OK)
  getComments(@Param('lotteryId') lotteryId: string) {
    return this.commentService.getComments(lotteryId)
  }

  // POST /api/v1/lotteries/:lotteryId/comments
  @Post()
  @HttpCode(HttpStatus.CREATED)
  createComment(
    @Param('lotteryId') lotteryId: string,
    @Body() dto: CreateCommentDto,
    @CurrentUser() me: { id: string },
  ) {
    return this.commentService.createComment(
      lotteryId, me.id, dto.body, dto.parent_id,
    )
  }

  // DELETE /api/v1/lotteries/:lotteryId/comments/:commentId
  @Delete(':commentId')
  @HttpCode(HttpStatus.OK)
  deleteComment(
    @Param('commentId') commentId: string,
    @CurrentUser() me: { id: string },
  ) {
    return this.commentService.deleteComment(commentId, me.id)
  }
}
