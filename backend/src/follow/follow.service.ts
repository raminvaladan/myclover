import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'

@Injectable()
export class FollowService {
  private readonly logger = new Logger(FollowService.name)

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
  ) {}

  // ─── Follow ───────────────────────────────────────────────────────────────
  async follow(followerId: string, followingId: string) {
    this.logger.log(`follow: ${followerId} → ${followingId}`)

    if (followerId === followingId)
      throw new BadRequestException('نمی‌تونی خودت رو دنبال کنی')

    const { data: target, error: targetErr } = await this.supabase
      .from('users')
      .select('id, username')
      .eq('id', followingId)
      .single()

    if (targetErr || !target) {
      this.logger.warn(`follow: target user not found: ${followingId}, err: ${targetErr?.message}`)
      throw new NotFoundException('کاربر پیدا نشد')
    }

    const { error } = await this.supabase
      .from('follows')
      .insert({ follower_id: followerId, following_id: followingId })

    if (error) {
      this.logger.error(`follow insert error — code: ${error.code}, msg: ${error.message}, details: ${error.details}`)
      if (error.code === '23505')
        throw new ConflictException('قبلاً این کاربر رو دنبال کردی')
      throw new BadRequestException(`خطا در دنبال کردن: ${error.message}`)
    }

    try {
      const { data: followerUser } = await this.supabase
        .from('users')
        .select('username')
        .eq('id', followerId)
        .single()

      if (followerUser) {
        await this.notificationService.send({
          userId: followingId,
          type: 'new_follower' as any,
          title: '👤 New Follower',
          body: `@${followerUser.username} started following you.`,
          data: { follower_id: followerId, username: followerUser.username },
        })
      }
    } catch (e) {
      this.logger.warn('follow notification failed', e)
    }

    return { success: true, message: 'با موفقیت دنبال شد' }
  }

  // ─── Unfollow ─────────────────────────────────────────────────────────────
  async unfollow(followerId: string, followingId: string) {
    const { error, data } = await this.supabase
      .from('follows')
      .delete()
      .eq('follower_id', followerId)
      .eq('following_id', followingId)
      .select()

    if (error) throw new BadRequestException('خطا در unfollow')
    if (!data || data.length === 0) throw new NotFoundException('این کاربر رو دنبال نمی‌کنی')

    return { success: true, message: 'با موفقیت unfollow شد' }
  }

  // ─── Check follow status ──────────────────────────────────────────────────
  async isFollowing(followerId: string, followingId: string): Promise<boolean> {
    const { count } = await this.supabase
      .from('follows')
      .select('*', { count: 'exact', head: true })
      .eq('follower_id', followerId)
      .eq('following_id', followingId)

    return (count ?? 0) > 0
  }

  // ─── Public profile ───────────────────────────────────────────────────────
  async getProfile(username: string, viewerUserId?: string) {
    const { data: user, error } = await this.supabase
      .from('user_public_profiles')
      .select('*')
      .eq('username', username)
      .single()

    if (error || !user)
      throw new NotFoundException('کاربر پیدا نشد')

    let is_following = false
    if (viewerUserId && viewerUserId !== user.id) {
      is_following = await this.isFollowing(viewerUserId, user.id)
    }

    const { data: activeLotteries } = await this.supabase
      .from('lotteries')
      .select('id, title, status, ticket_price, tickets_sold, ends_at, winner_count, cover_image')
      .eq('creator_id', user.id)
      .in('status', ['active', 'completed'])
      .order('created_at', { ascending: false })
      .limit(6)

    // bio lives on `users` (not the public projection view) — fetch it separately
    const { data: extra } = await this.supabase
      .from('users')
      .select('bio')
      .eq('id', user.id)
      .single()

    return {
      ...user,
      bio: extra?.bio ?? null,
      is_following,
      is_self: viewerUserId === user.id,
      active_lotteries: activeLotteries ?? [],
    }
  }

  // ─── Followers list ───────────────────────────────────────────────────────
  async getFollowers(userId: string, page = 1, limit = 20) {
    const offset = (page - 1) * limit

    const { data, error, count } = await this.supabase
      .from('follows')
      .select(
        `follower:follower_id ( id, username, display_name, avatar_url, role, followers_count, following_count )`,
        { count: 'exact' },
      )
      .eq('following_id', userId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (error) throw new BadRequestException('خطا در دریافت followers')

    return {
      data: (data ?? []).map((r: any) => r.follower),
      total: count ?? 0,
      page,
      limit,
    }
  }

  // ─── Following list ───────────────────────────────────────────────────────
  async getFollowing(userId: string, page = 1, limit = 20) {
    const offset = (page - 1) * limit

    const { data, error, count } = await this.supabase
      .from('follows')
      .select(
        `following:following_id ( id, username, display_name, avatar_url, role, followers_count, following_count )`,
        { count: 'exact' },
      )
      .eq('follower_id', userId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (error) throw new BadRequestException('خطا در دریافت following')

    return {
      data: (data ?? []).map((r: any) => r.following),
      total: count ?? 0,
      page,
      limit,
    }
  }

  // ─── Search users ─────────────────────────────────────────────────────────
  async searchUsers(query: string, viewerUserId?: string, limit = 10) {
    if (!query || query.trim().length < 1) return []

    const { data, error } = await this.supabase
      .from('users')
      .select('id, username, display_name, avatar_url, role, followers_count, following_count, social_platform, social_handle')
      .ilike('username', `%${query.trim()}%`)
      .neq('id', viewerUserId ?? '00000000-0000-0000-0000-000000000000')
      .order('followers_count', { ascending: false })
      .limit(limit)

    if (error) throw new BadRequestException('خطا در جستجو')

    if (viewerUserId && data && data.length > 0) {
      const { data: followedIds } = await this.supabase
        .from('follows')
        .select('following_id')
        .eq('follower_id', viewerUserId)
        .in('following_id', data.map((u: any) => u.id))

      const followedSet = new Set((followedIds ?? []).map((f: any) => f.following_id))
      return (data ?? []).map((u: any) => ({ ...u, is_following: followedSet.has(u.id) }))
    }

    return (data ?? []).map((u: any) => ({ ...u, is_following: false }))
  }
}
