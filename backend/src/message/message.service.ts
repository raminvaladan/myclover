import {
  Injectable, Inject, NotFoundException,
  BadRequestException, ForbiddenException, Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name)

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
  ) {}

  async getOrCreateConversation(myId: string, otherUserId: string) {
    if (myId === otherUserId)
      throw new BadRequestException('نمی‌تونی با خودت چت کنی')

    const { data: other } = await this.supabase
      .from('users').select('id, username').eq('id', otherUserId).single()
    if (!other) throw new NotFoundException('کاربر پیدا نشد')

    const { data: existing } = await this.supabase
      .from('conversations')
      .select('*')
      .or(
        `and(participant1.eq.${myId},participant2.eq.${otherUserId}),` +
        `and(participant1.eq.${otherUserId},participant2.eq.${myId})`
      )
      .maybeSingle()

    if (existing) return existing

    const { data: created, error } = await this.supabase
      .from('conversations')
      .insert({ participant1: myId, participant2: otherUserId })
      .select().single()

    if (error) throw new BadRequestException(error.message)
    return created
  }

  async getMyConversations(myId: string) {
    const { data, error } = await this.supabase
      .from('conversations')
      .select(`
        id, last_message, last_message_at, created_at,
        participant1, participant2,
        p1:participant1(id, username),
        p2:participant2(id, username)
      `)
      .or(`participant1.eq.${myId},participant2.eq.${myId}`)
      .order('last_message_at', { ascending: false, nullsFirst: false })

    if (error) throw new BadRequestException(error.message)

    const convIds = (data ?? []).map((c: any) => c.id)
    const unreadMap: Record<string, number> = {}
    if (convIds.length > 0) {
      const { data: unreadRows } = await this.supabase
        .from('messages')
        .select('conversation_id')
        .in('conversation_id', convIds)
        .eq('is_read', false)
        .neq('sender_id', myId)

      for (const r of (unreadRows ?? [])) {
        unreadMap[r.conversation_id] = (unreadMap[r.conversation_id] ?? 0) + 1
      }
    }

    return (data ?? []).map((c: any) => {
      const other = c.participant1 === myId ? c.p2 : c.p1
      return {
        id: c.id,
        other_user: other,
        last_message: c.last_message,
        last_message_at: c.last_message_at,
        created_at: c.created_at,
        unread_count: unreadMap[c.id] ?? 0,
      }
    })
  }

  async getMessages(myId: string, conversationId: string, cursor?: string) {
    await this.assertParticipant(myId, conversationId)

    let query = this.supabase
      .from('messages')
      .select('id, body, sender_id, is_read, edited_at, deleted_at, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(40) as any

    if (cursor) query = query.lt('created_at', cursor)

    const { data, error } = await query
    if (error) throw new BadRequestException(error.message)

    // mark as read
    await this.supabase
      .from('messages')
      .update({ is_read: true })
      .eq('conversation_id', conversationId)
      .eq('is_read', false)
      .neq('sender_id', myId)

    return (data ?? []).reverse()
  }

  async sendMessage(myId: string, conversationId: string, body: string) {
    await this.assertParticipant(myId, conversationId)
    const trimmed = body?.trim()
    if (!trimmed || trimmed.length > 2000)
      throw new BadRequestException('متن پیام نامعتبر است')

    const { data, error } = await this.supabase
      .from('messages')
      .insert({ conversation_id: conversationId, sender_id: myId, body: trimmed })
      .select().single()

    if (error) throw new BadRequestException(error.message)
    return data
  }

  async editMessage(myId: string, messageId: string, body: string) {
    const msg = await this.assertOwner(myId, messageId)
    if (msg.deleted_at) throw new BadRequestException('پیام حذف شده است')
    const trimmed = body?.trim()
    if (!trimmed || trimmed.length > 2000)
      throw new BadRequestException('متن پیام نامعتبر است')

    const { data, error } = await this.supabase
      .from('messages')
      .update({ body: trimmed, edited_at: new Date().toISOString() })
      .eq('id', messageId).select().single()

    if (error) throw new BadRequestException(error.message)
    return data
  }

  async deleteMessage(myId: string, messageId: string) {
    await this.assertOwner(myId, messageId)
    const { data, error } = await this.supabase
      .from('messages')
      .update({ deleted_at: new Date().toISOString(), body: '🗑 Deleted message' })
      .eq('id', messageId).select().single()

    if (error) throw new BadRequestException(error.message)
    return data
  }

  async getUnreadCount(myId: string): Promise<{ count: number }> {
    const { data: convs } = await this.supabase
      .from('conversations').select('id')
      .or(`participant1.eq.${myId},participant2.eq.${myId}`)

    if (!convs || convs.length === 0) return { count: 0 }

    const { count } = await this.supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('conversation_id', convs.map((c: any) => c.id))
      .eq('is_read', false)
      .neq('sender_id', myId)

    return { count: count ?? 0 }
  }

  private async assertParticipant(userId: string, convId: string) {
    const { data } = await this.supabase
      .from('conversations').select('id').eq('id', convId)
      .or(`participant1.eq.${userId},participant2.eq.${userId}`)
      .maybeSingle()
    if (!data) throw new ForbiddenException('دسترسی ندارید')
    return data
  }

  private async assertOwner(userId: string, messageId: string) {
    const { data } = await this.supabase
      .from('messages').select('*').eq('id', messageId).maybeSingle()
    if (!data) throw new NotFoundException('پیام پیدا نشد')
    if (data.sender_id !== userId) throw new ForbiddenException('فقط صاحب پیام می‌تونه این کار رو بکنه')
    return data
  }
}
