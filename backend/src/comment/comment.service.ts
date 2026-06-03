import {
  Injectable, Inject, NotFoundException,
  ForbiddenException, BadRequestException,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'

@Injectable()
export class CommentService {
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
  ) {}

  // ── لیست کامنت‌های یه لاتاری ──────────────────────────────────────────────
  async getComments(lotteryId: string) {
    const { data: lottery } = await this.supabase
      .from('lotteries').select('id, creator_id').eq('id', lotteryId).single()
    if (!lottery) throw new NotFoundException('Lottery not found')

    const { data, error } = await this.supabase
      .from('lottery_comments')
      .select(`
        id, lottery_id, user_id, parent_id, body, created_at, updated_at,
        users!inner ( username, display_name, avatar_url )
      `)
      .eq('lottery_id', lotteryId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })

    if (error) throw new BadRequestException(error.message)

    const topLevel = (data ?? []).filter(c => !c.parent_id)
    const replies  = (data ?? []).filter(c =>  c.parent_id)

    return topLevel.map(c => ({
      ...c,
      replies: replies.filter(r => r.parent_id === c.id),
      // creator_id رو برمی‌گردونیم تا frontend بدونه کی creator هست
      lottery_creator_id: lottery.creator_id,
    }))
  }

  // ── ارسال کامنت یا reply ──────────────────────────────────────────────────
  async createComment(
    lotteryId: string,
    userId: string,
    body: string,
    parentId?: string,
  ) {
    const { data: lottery } = await this.supabase
      .from('lotteries').select('id, status').eq('id', lotteryId).single()
    if (!lottery) throw new NotFoundException('Lottery not found')

    const allowed = ['active', 'completed', 'drawing', 'refunded', 'cancelled']
    if (!allowed.includes(lottery.status))
      throw new BadRequestException('Cannot comment on a draft lottery')

    if (parentId) {
      const { data: parent } = await this.supabase
        .from('lottery_comments')
        .select('id, lottery_id, parent_id')
        .eq('id', parentId)
        .is('deleted_at', null)
        .single()
      if (!parent) throw new NotFoundException('Parent comment not found')
      if (parent.lottery_id !== lotteryId)
        throw new BadRequestException('Parent comment belongs to different lottery')
      if (parent.parent_id)
        throw new BadRequestException('Nested replies are not allowed')
    }

    const { data, error } = await this.supabase
      .from('lottery_comments')
      .insert({
        lottery_id: lotteryId,
        user_id: userId,
        body: body.trim(),
        parent_id: parentId ?? null,
      })
      .select(`
        id, lottery_id, user_id, parent_id, body, created_at,
        users!inner ( username, display_name, avatar_url )
      `)
      .single()

    if (error) throw new BadRequestException(error.message)

    // notifications — fire & forget
    if (data) {
      try {
        const username = (data as any).users?.username ?? 'Someone'

        if (parentId) {
          // reply: notify صاحب کامنت پدر
          const [{ data: parentComment }, { data: lot }] = await Promise.all([
            this.supabase
              .from('lottery_comments').select('user_id').eq('id', parentId).single(),
            this.supabase
              .from('lotteries').select('title, creator_id').eq('id', lotteryId).single(),
          ])
          if (parentComment && parentComment.user_id !== userId && lot) {
            this.notificationService.notifyCommentReply(
              parentComment.user_id, username, lot.title, lotteryId, data.id, body,
            ).catch(() => {})
          }
        } else {
          // کامنت جدید: notify creator لاتاری
          const { data: lot } = await this.supabase
            .from('lotteries').select('title, creator_id').eq('id', lotteryId).single()
          if (lot && lot.creator_id !== userId) {
            this.notificationService.notifyCommentPosted(
              lot.creator_id, username, lot.title, lotteryId, data.id, body,
            ).catch(() => {})
          }
        }
      } catch { /* notification failure نباید کامنت رو block کنه */ }
    }

    return data
  }

  // ── حذف کامنت (soft delete) ──────────────────────────────────────────────
  // صاحب کامنت یا creator لاتاری می‌تونن حذف کنن
  async deleteComment(commentId: string, userId: string) {
    const { data: comment } = await this.supabase
      .from('lottery_comments')
      .select('id, user_id, deleted_at, lottery_id')
      .eq('id', commentId)
      .single()

    if (!comment) throw new NotFoundException('Comment not found')
    if (comment.deleted_at) throw new BadRequestException('Comment already deleted')

    const isOwner = comment.user_id === userId
    if (!isOwner) {
      // creator لاتاری هم می‌تونه حذف کنه
      const { data: lot } = await this.supabase
        .from('lotteries').select('creator_id').eq('id', comment.lottery_id).single()
      if (lot?.creator_id !== userId)
        throw new ForbiddenException('Only the comment owner or lottery creator can delete this comment')
    }

    const { error } = await this.supabase
      .from('lottery_comments')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', commentId)

    if (error) throw new BadRequestException(error.message)
    return { success: true }
  }
}
