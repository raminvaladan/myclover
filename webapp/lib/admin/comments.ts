import { createAdminClient } from '@/lib/supabase/admin'
import { findFirstViolation, normalizeRules, type ModerationRules, type Violation } from './comment-moderation'

/**
 * MY CLOVER — admin comment-moderation data layer. SERVER-ONLY (service-role).
 * Reads comments across all lotteries with their author + lottery, flags any that
 * violate the *current* moderation rules, and surfaces active comment-bans. The
 * dataset is small (one row per comment) so we filter/sort/paginate in-memory,
 * matching the pattern in `lotteries.ts`.
 */

const oneOf = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

export type CommentFilter = 'all' | 'visible' | 'deleted' | 'flagged'
export type CommentSort = 'recent' | 'oldest'

export interface CommentRow {
  id: string
  body: string
  deleted: boolean
  isReply: boolean
  createdAt: string
  user: { id: string; name: string; username: string | null; avatarUrl: string | null }
  lottery: { id: string; title: string } | null
  flag: Violation | null
}

export interface CommentBanRow {
  userId: string
  name: string
  username: string | null
  avatarUrl: string | null
  until: string
  reason: string | null
}

export interface CommentStats {
  total: number
  visible: number
  deleted: number
  bannedUsers: number
}

export interface ListCommentsParams {
  search?: string
  filter?: CommentFilter
  sort?: CommentSort
  page?: number
  perPage?: number
}

export interface ListCommentsResult {
  rows: CommentRow[]
  total: number
  page: number
  perPage: number
  counts: { all: number; visible: number; deleted: number; flagged: number }
}

/** Current moderation rules (defaults to empty if the settings row is missing). */
export async function getCommentModeration(): Promise<ModerationRules> {
  const db = createAdminClient()
  const { data } = await db
    .from('platform_settings').select('value').eq('key', 'comment_moderation').maybeSingle()
  return normalizeRules(data?.value)
}

export async function listComments(params: ListCommentsParams = {}): Promise<ListCommentsResult> {
  const { search = '', filter = 'all', sort = 'recent', page = 1, perPage = 30 } = params
  const db = createAdminClient()

  const [{ data }, rules] = await Promise.all([
    db
      .from('lottery_comments')
      .select(
        'id, body, parent_id, deleted_at, created_at, ' +
        'user:users!lottery_comments_user_id_fkey(id, username, display_name, avatar_url), ' +
        'lottery:lotteries!lottery_comments_lottery_id_fkey(id, title)',
      )
      .order('created_at', { ascending: false })
      .limit(2000),
    getCommentModeration(),
  ])

  const all: CommentRow[] = ((data || []) as any[]).map((c) => {
    const u = oneOf(c.user)
    const l = oneOf(c.lottery)
    const deleted = !!c.deleted_at
    return {
      id: c.id,
      body: c.body,
      deleted,
      isReply: !!c.parent_id,
      createdAt: c.created_at,
      user: {
        id: u?.id ?? '',
        name: u?.display_name || u?.username || '—',
        username: u?.username ?? null,
        avatarUrl: u?.avatar_url ?? null,
      },
      lottery: l ? { id: l.id, title: l.title } : null,
      // only flag live comments — a deleted one is already handled
      flag: deleted ? null : findFirstViolation(c.body || '', rules),
    }
  })

  const counts = {
    all: all.length,
    visible: all.filter((c) => !c.deleted).length,
    deleted: all.filter((c) => c.deleted).length,
    flagged: all.filter((c) => c.flag).length,
  }

  let rows = all
  if (filter === 'visible') rows = rows.filter((c) => !c.deleted)
  else if (filter === 'deleted') rows = rows.filter((c) => c.deleted)
  else if (filter === 'flagged') rows = rows.filter((c) => c.flag)

  const q = search.trim().toLowerCase()
  if (q) {
    rows = rows.filter(
      (c) =>
        (c.body || '').toLowerCase().includes(q) ||
        c.user.name.toLowerCase().includes(q) ||
        (c.user.username || '').toLowerCase().includes(q) ||
        (c.lottery?.title || '').toLowerCase().includes(q),
    )
  }

  if (sort === 'oldest') rows = [...rows].reverse() // base order is newest-first

  const total = rows.length
  const start = (page - 1) * perPage
  return { rows: rows.slice(start, start + perPage), total, page, perPage, counts }
}

/** Users currently muted from commenting (ban in the future). */
export async function listCommentBans(): Promise<CommentBanRow[]> {
  const db = createAdminClient()
  const { data } = await db
    .from('users')
    .select('id, username, display_name, avatar_url, comment_banned_until, comment_ban_reason')
    .gt('comment_banned_until', new Date().toISOString())
    .order('comment_banned_until', { ascending: true })

  return ((data || []) as any[]).map((u) => ({
    userId: u.id,
    name: u.display_name || u.username || '—',
    username: u.username ?? null,
    avatarUrl: u.avatar_url ?? null,
    until: u.comment_banned_until,
    reason: u.comment_ban_reason ?? null,
  }))
}

export async function getCommentStats(): Promise<CommentStats> {
  const db = createAdminClient()
  const nowIso = new Date().toISOString()
  const [totalR, deletedR, bannedR] = await Promise.all([
    db.from('lottery_comments').select('id', { count: 'exact', head: true }),
    db.from('lottery_comments').select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null),
    db.from('users').select('id', { count: 'exact', head: true }).gt('comment_banned_until', nowIso),
  ])
  const total = totalR.count || 0
  const deleted = deletedR.count || 0
  return { total, visible: total - deleted, deleted, bannedUsers: bannedR.count || 0 }
}
