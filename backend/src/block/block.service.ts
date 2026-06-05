import {
  Injectable, Inject, NotFoundException,
  BadRequestException, Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

export interface BlockStatus {
  blocking: boolean    // me → other  (I blocked them)
  blocked_by: boolean  // other → me  (they blocked me)
}

@Injectable()
export class BlockService {
  private readonly logger = new Logger(BlockService.name)

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
  ) {}

  // ─── Block a user (idempotent) ──────────────────────────────────────────────
  async block(blockerId: string, blockedId: string) {
    if (blockerId === blockedId)
      throw new BadRequestException('نمی‌تونی خودت رو بلاک کنی')

    const { data: target } = await this.supabase
      .from('users').select('id').eq('id', blockedId).maybeSingle()
    if (!target) throw new NotFoundException('کاربر پیدا نشد')

    const { error } = await this.supabase
      .from('user_blocks')
      .insert({ blocker_id: blockerId, blocked_id: blockedId })

    // 23505 = already blocked → treat as success (idempotent)
    if (error && error.code !== '23505') {
      this.logger.error(`block insert error — ${error.code}: ${error.message}`)
      throw new BadRequestException('خطا در بلاک کردن')
    }

    return { success: true, blocked: true }
  }

  // ─── Unblock ────────────────────────────────────────────────────────────────
  async unblock(blockerId: string, blockedId: string) {
    const { error } = await this.supabase
      .from('user_blocks')
      .delete()
      .eq('blocker_id', blockerId)
      .eq('blocked_id', blockedId)

    if (error) throw new BadRequestException('خطا در آنبلاک کردن')
    return { success: true, blocked: false }
  }

  // ─── List users I've blocked (for the account "Privacy & Safety" card) ──────
  async listBlocked(blockerId: string) {
    const { data, error } = await this.supabase
      .from('user_blocks')
      .select('created_at, blocked:blocked_id ( id, username, display_name, avatar_url )')
      .eq('blocker_id', blockerId)
      .order('created_at', { ascending: false })

    if (error) throw new BadRequestException('خطا در دریافت لیست بلاک‌ها')

    return (data ?? []).map((r: any) => ({
      id: r.blocked?.id,
      username: r.blocked?.username,
      display_name: r.blocked?.display_name,
      avatar_url: r.blocked?.avatar_url,
      blocked_at: r.created_at,
    }))
  }

  // ─── Block status between me and another user ───────────────────────────────
  async getStatus(meId: string, otherId: string): Promise<BlockStatus> {
    if (meId === otherId) return { blocking: false, blocked_by: false }

    const { data } = await this.supabase
      .from('user_blocks')
      .select('blocker_id, blocked_id')
      .or(
        `and(blocker_id.eq.${meId},blocked_id.eq.${otherId}),` +
        `and(blocker_id.eq.${otherId},blocked_id.eq.${meId})`,
      )

    let blocking = false, blocked_by = false
    for (const r of (data ?? [])) {
      if (r.blocker_id === meId) blocking = true
      else blocked_by = true
    }
    return { blocking, blocked_by }
  }

  // ─── True if a block exists in EITHER direction (used to gate messaging) ────
  async areBlocked(a: string, b: string): Promise<boolean> {
    if (a === b) return false
    const { count } = await this.supabase
      .from('user_blocks')
      .select('id', { count: 'exact', head: true })
      .or(
        `and(blocker_id.eq.${a},blocked_id.eq.${b}),` +
        `and(blocker_id.eq.${b},blocked_id.eq.${a})`,
      )
    return (count ?? 0) > 0
  }
}
