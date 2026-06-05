import {
  Injectable, Inject, NotFoundException,
  BadRequestException, ForbiddenException, Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { BlockService } from '../block/block.service'

const MAX_BULK = 200

@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name)

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly blocks: BlockService,
  ) {}

  async getOrCreateConversation(myId: string, otherUserId: string) {
    if (myId === otherUserId)
      throw new BadRequestException('نمی‌تونی با خودت چت کنی')

    const { data: other } = await this.supabase
      .from('users').select('id, username').eq('id', otherUserId).single()
    if (!other) throw new NotFoundException('کاربر پیدا نشد')

    // block gate: can't start a conversation if either side has blocked the other
    const status = await this.blocks.getStatus(myId, otherUserId)
    if (status.blocking)
      throw new ForbiddenException('این کاربر رو بلاک کردی. برای پیام دادن اول از بلاک خارجش کن.')
    if (status.blocked_by)
      throw new ForbiddenException('این کاربر اجازهٔ پیام دادن به تو رو نداده.')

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

    // conversations this user "deleted" stay hidden until a newer message arrives
    const clearMap: Record<string, string> = {}
    if (convIds.length > 0) {
      const { data: clears } = await this.supabase
        .from('conversation_clears')
        .select('conversation_id, cleared_at')
        .eq('user_id', myId)
        .in('conversation_id', convIds)
      for (const c of (clears ?? [])) clearMap[c.conversation_id] = c.cleared_at
    }

    return (data ?? [])
      .filter((c: any) => {
        const cleared = clearMap[c.id]
        if (!cleared) return true
        if (!c.last_message_at) return false
        return new Date(c.last_message_at).getTime() > new Date(cleared).getTime()
      })
      .map((c: any) => {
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

    // if this user "deleted" the chat, only show messages created after that point
    const { data: clearRow } = await this.supabase
      .from('conversation_clears')
      .select('cleared_at')
      .eq('user_id', myId)
      .eq('conversation_id', conversationId)
      .maybeSingle()

    let query = this.supabase
      .from('messages')
      .select('id, body, sender_id, is_read, edited_at, deleted_at, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(40) as any

    if (clearRow?.cleared_at) query = query.gt('created_at', clearRow.cleared_at)
    if (cursor) query = query.lt('created_at', cursor)

    const { data, error } = await query
    if (error) throw new BadRequestException(error.message)

    const rows = (data ?? []) as any[]

    // hide messages this user has "deleted for me"
    let visible = rows
    if (rows.length > 0) {
      const { data: hidden } = await this.supabase
        .from('message_hidden')
        .select('message_id')
        .eq('user_id', myId)
        .in('message_id', rows.map((m) => m.id))
      if (hidden && hidden.length > 0) {
        const hiddenSet = new Set(hidden.map((h: any) => h.message_id))
        visible = rows.filter((m) => !hiddenSet.has(m.id))
      }
    }

    // mark as read
    await this.supabase
      .from('messages')
      .update({ is_read: true })
      .eq('conversation_id', conversationId)
      .eq('is_read', false)
      .neq('sender_id', myId)

    return visible.reverse()
  }

  async sendMessage(myId: string, conversationId: string, body: string) {
    const otherId = await this.assertParticipant(myId, conversationId)
    const trimmed = body?.trim()
    if (!trimmed || trimmed.length > 2000)
      throw new BadRequestException('متن پیام نامعتبر است')

    // block gate: no new messages while a block exists in either direction
    if (otherId && await this.blocks.areBlocked(myId, otherId))
      throw new ForbiddenException('این گفتگو بسته شده — یکی از طرفین دیگری رو بلاک کرده.')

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

  // ─── Bulk: "delete for me" (hide selected messages from my own view only) ───
  async bulkHide(myId: string, ids: string[]) {
    const clean = [...new Set((ids ?? []).filter(Boolean))].slice(0, MAX_BULK)
    if (clean.length === 0) return { hidden: 0 }

    // only allow hiding messages from conversations I'm a participant of
    const { data: rows } = await this.supabase
      .from('messages')
      .select('id, conversation:conversation_id ( participant1, participant2 )')
      .in('id', clean)

    const allowed = (rows ?? [])
      .filter((r: any) => r.conversation?.participant1 === myId || r.conversation?.participant2 === myId)
      .map((r: any) => r.id)

    if (allowed.length === 0) return { hidden: 0 }

    const { error } = await this.supabase
      .from('message_hidden')
      .upsert(
        allowed.map((message_id: string) => ({ user_id: myId, message_id })),
        { onConflict: 'user_id,message_id', ignoreDuplicates: true },
      )

    if (error) throw new BadRequestException('خطا در حذف پیام‌ها')
    return { hidden: allowed.length }
  }

  // ─── Bulk: "unsend for everyone" (soft-delete my own messages) ──────────────
  async bulkUnsend(myId: string, ids: string[]) {
    const clean = [...new Set((ids ?? []).filter(Boolean))].slice(0, MAX_BULK)
    if (clean.length === 0) return { unsent: 0 }

    const { data, error } = await this.supabase
      .from('messages')
      .update({ deleted_at: new Date().toISOString(), body: '🗑 Deleted message' })
      .in('id', clean)
      .eq('sender_id', myId)
      .is('deleted_at', null)
      .select('id')

    if (error) throw new BadRequestException('خطا در حذف پیام‌ها')
    return { unsent: (data ?? []).length }
  }

  // ─── "Delete chat" for me: hide selected conversations from my own inbox ────
  async clearConversations(myId: string, ids: string[]) {
    const clean = [...new Set((ids ?? []).filter(Boolean))].slice(0, MAX_BULK)
    if (clean.length === 0) return { cleared: 0 }

    // only allow clearing conversations I'm a participant of
    const { data: rows } = await this.supabase
      .from('conversations')
      .select('id, participant1, participant2')
      .in('id', clean)

    const allowed = (rows ?? [])
      .filter((c: any) => c.participant1 === myId || c.participant2 === myId)
      .map((c: any) => c.id)

    if (allowed.length === 0) return { cleared: 0 }

    const now = new Date().toISOString()
    const { error } = await this.supabase
      .from('conversation_clears')
      .upsert(
        allowed.map((conversation_id: string) => ({ user_id: myId, conversation_id, cleared_at: now })),
        { onConflict: 'user_id,conversation_id' },
      )

    if (error) throw new BadRequestException('خطا در حذف گفتگوها')
    return { cleared: allowed.length }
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

  // Returns the OTHER participant's id (or null) after asserting access.
  private async assertParticipant(userId: string, convId: string): Promise<string | null> {
    const { data } = await this.supabase
      .from('conversations').select('participant1, participant2').eq('id', convId)
      .or(`participant1.eq.${userId},participant2.eq.${userId}`)
      .maybeSingle()
    if (!data) throw new ForbiddenException('دسترسی ندارید')
    return data.participant1 === userId ? data.participant2 : data.participant1
  }

  private async assertOwner(userId: string, messageId: string) {
    const { data } = await this.supabase
      .from('messages').select('*').eq('id', messageId).maybeSingle()
    if (!data) throw new NotFoundException('پیام پیدا نشد')
    if (data.sender_id !== userId) throw new ForbiddenException('فقط صاحب پیام می‌تونه این کار رو بکنه')
    return data
  }
}
