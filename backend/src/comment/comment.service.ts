import {
  Injectable, Inject, NotFoundException,
  ForbiddenException, BadRequestException,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'
import {
  findFirstViolation, normalizeRules, userFriendlyMessage,
  type ModerationRules,
} from './comment-moderation'

/** Human-readable mute expiry, always in UTC so it's unambiguous. */
function formatUntil(iso: string): string {
  return (
    new Date(iso).toLocaleString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
    }) + ' UTC'
  )
}

@Injectable()
export class CommentService {
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
  ) {}

  // ── moderation rules cache (60s) — avoids a settings query on every comment ──
  private rulesCache: { rules: ModerationRules; at: number } | null = null

  private async getModerationRules(): Promise<ModerationRules> {
    const now = Date.now()
    if (this.rulesCache && now - this.rulesCache.at < 60_000) return this.rulesCache.rules
    const { data } = await this.supabase
      .from('platform_settings').select('value').eq('key', 'comment_moderation').maybeSingle()
    const rules = normalizeRules(data?.value)
    this.rulesCache = { rules, at: now }
    return rules
  }

  /** Gate a would-be comment: timed ban first, then the content filter (block & warn). */
  private async assertCanComment(userId: string, body: string) {
    const { data: u } = await this.supabase
      .from('users').select('comment_banned_until').eq('id', userId).single()
    const until = u?.comment_banned_until
    if (until && new Date(until).getTime() > Date.now())
      throw new ForbiddenException(`You're muted from commenting until ${formatUntil(until)}.`)

    const violation = findFirstViolation(body, await this.getModerationRules())
    if (violation) throw new BadRequestException(userFriendlyMessage(violation.kind))
  }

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

    // moderation: timed ban + content filter (rejects with a clear message)
    await this.assertCanComment(userId, body)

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
