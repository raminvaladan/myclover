import {
  Controller,
  Post,
  Delete,
  Get,
  Param,
  Query,
  ParseUUIDPipe,
  ParseIntPipe,
  DefaultValuePipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common'
import { FollowService } from './follow.service'
import { CurrentUser } from '../auth/decorators/current-user.decorator'
import { Public } from '../auth/decorators/public.decorator'

@Controller('follow')
export class FollowController {
  constructor(private readonly followService: FollowService) {}

  // POST /follow/:userId
  @Post(':userId')
  @HttpCode(HttpStatus.OK)
  follow(
    @CurrentUser() me: { id: string },
    @Param('userId', ParseUUIDPipe) targetId: string,
  ) {
    return this.followService.follow(me.id, targetId)
  }

  // DELETE /follow/:userId
  @Delete(':userId')
  @HttpCode(HttpStatus.OK)
  unfollow(
    @CurrentUser() me: { id: string },
    @Param('userId', ParseUUIDPipe) targetId: string,
  ) {
    return this.followService.unfollow(me.id, targetId)
  }

  // GET /follow/profile/:username  — پروفایل عمومی (public)
  @Public()
  @Get('profile/:username')
  getProfile(
    @Param('username') username: string,
    @CurrentUser() me: { id: string } | undefined,
  ) {
    return this.followService.getProfile(username, me?.id)
  }

  // GET /follow/search?q=  — باید قبل از :userId/... باشه
  @Public()
  @Get('search')
  searchUsers(
    @Query('q') query: string,
    @CurrentUser() me: { id: string } | undefined,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ) {
    return this.followService.searchUsers(query ?? '', me?.id, Math.min(limit, 30))
  }

  // GET /follow/:userId/followers
  @Public()
  @Get(':userId/followers')
  getFollowers(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.followService.getFollowers(userId, page, Math.min(limit, 50))
  }

  // GET /follow/:userId/following
  @Public()
  @Get(':userId/following')
  getFollowing(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.followService.getFollowing(userId, page, Math.min(limit, 50))
  }
}
