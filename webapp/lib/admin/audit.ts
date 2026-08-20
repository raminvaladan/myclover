/* eslint-disable @typescript-eslint/no-explicit-any */
import { createAdminClient } from '@/lib/supabase/admin'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

/**
 * MY CLOVER — admin audit-log data layer (phase 5, read-only).
 *
 * SERVER-ONLY. Every query uses the service-role client (RLS bypassed). The
 * `audit_logs` rows are written by the admin Server Actions in `actions.ts` /
 * `finance-actions.ts` (one row per mutation: who / what / on-what / metadata).
 * This module only READS them — it never writes, so viewing the log does not
 * itself create log noise.
 */

const oneOf = <T,>(v: T | T[] | null | undefined): T | null =>
  Array.isArray(v) ? (v[0] ?? null) : (v ?? null)

/** Truncate a long id/address/hash for compact display: T1234…ABCD */
const short = (s: unknown) => {
  const v = String(s ?? '')
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v
}

export type AuditCategory = 'user' | 'lottery' | 'finance' | 'comment' | 'broadcast' | 'game' | 'marketplace' | 'other'

/** Categories shown as filter chips (in display order). */
export const AUDIT_CATEGORIES: { value: AuditCategory; label: string }[] = [
  { value: 'user', label: 'Users' },
  { value: 'lottery', label: 'Lotteries' },
  { value: 'finance', label: 'Finance' },
  { value: 'comment', label: 'Comments' },
  { value: 'broadcast', label: 'Broadcast' },
  { value: 'game', label: 'Games' },
  // AD2. Without a chip the category exists and is unreachable — the filter would be the one place a
  // money verdict is invisible.
  { value: 'marketplace', label: 'Marketplace' },
]

/**
 * A category can span more than one `resource` value — the games actions write `game` for registry
 * edits and `game_match` for verdicts, and an operator filtering "Games" means both. Anything not
 * listed here filters on its own name, which is how every pre-Phase-7 category already behaved.
 */
const CATEGORY_RESOURCES: Partial<Record<AuditCategory, string[]>> = {
  game: ['game', 'game_match'],
  // Marketplace AD2. A dispute verdict has audited under resource `dispute` since M4 and fell through
  // to `other` — filed under a chip nobody clicks, with no deep link, which for the one action here
  // that MOVES REAL FUNDS is the wrong place for it. Escrow and auction are listed alongside for the
  // day something audits under them.
  marketplace: ['dispute', 'escrow', 'auction'],
  // Broadcast covers both announcement surfaces: the in-app notification feed and the Telegram channel.
  // Keep this in step with categoryOf() below — a resource that maps into a category here but not there
  // would appear under the filter and then be labelled as something else in the row.
  broadcast: ['broadcast', 'telegram', 'social'],
}

/** Known action taxonomy — powers the grouped "action" filter dropdown. */
export const AUDIT_ACTION_GROUPS: { label: string; actions: string[] }[] = [
  { label: 'User', actions: [
    'user.profile_update', 'user.username_change', 'user.email_change', 'user.password_set',
    'user.password_reset_link', 'user.avatar_change', 'user.role_change', 'user.points_adjust',
    'user.pro_grant', 'user.pro_revoke', 'user.status_change', 'user.withdrawal_disable',
    'user.withdrawal_enable', 'user.freeze_set', 'user.force_logout', 'user.session_terminate',
    'user.sessions_terminate_all', 'user.message_sent',
  ] },
  { label: 'Lottery', actions: [
    'lottery.edit', 'lottery.pin', 'lottery.unpin', 'lottery.hide', 'lottery.unhide',
    'lottery.force_draw', 'lottery.cancel',
  ] },
  { label: 'Comment', actions: ['comment.delete', 'comment.restore', 'comment.ban', 'comment.unban', 'comment.moderation_update'] },
  { label: 'Broadcast', actions: [
    'broadcast.send', 'telegram.post',
    'social.directory_post', 'social.channel_add', 'social.channel_update', 'social.channel_delete',
    'social.schedule_update', 'social.polling_update', 'social.group_cleanup',
  ] },
  // `finance.withdraw` and `finance.gas_topup` are retired actions — kept here (and in the formatter
  // below) so historical audit rows still render with a label instead of a raw key.
  { label: 'Finance', actions: [
    'finance.wallet_generate', 'finance.wallet_set_active', 'finance.wallet_delete', 'finance.sweep',
    'finance.withdraw', 'finance.gas_topup', 'finance.settings_update',
  ] },
  { label: 'Games', actions: [
    'game.section_toggle', 'game.settings_update', 'game.registry_update',
    'game.open_dispute', 'game.void_match', 'game.award_match',
  ] },
]

/** Money / security / privilege actions — flagged + highlighted in the UI. */
const HIGH_RISK = new Set<string>([
  'user.role_change', 'user.status_change', 'user.freeze_set', 'user.withdrawal_disable',
  'user.password_set', 'user.email_change', 'user.points_adjust', 'user.force_logout',
  'user.sessions_terminate_all', 'lottery.force_draw', 'lottery.cancel', 'comment.ban',
  // Games: awarding a disputed match moves real TRX between two accounts; voiding one refunds both;
  // opening the section changes what every visitor can reach. The other games actions are ordinary.
  'game.award_match', 'game.void_match', 'game.section_toggle',
  // A channel post leaves the platform: thousands of outside subscribers receive it, it gets forwarded
  // and quoted, and deleting it later does not unsend it. Irreversible and public is the same reason the
  // rest of this set is here.
  'telegram.post',
])
// every `finance.*` action is high-risk too (treasury config / on-chain money movement)

function categoryOf(resource: string | null, action: string): AuditCategory {
  const r = (resource || action.split('.')[0] || '').toLowerCase()
  if (r === 'user' || r === 'lottery' || r === 'finance' || r === 'comment' || r === 'broadcast') return r
  if (r === 'game' || r === 'game_match') return 'game'
  // Keep in step with CATEGORY_RESOURCES above — a resource that maps into a category there but not
  // here would appear under the filter and then be labelled as something else in the row.
  if (r === 'dispute' || r === 'escrow' || r === 'auction' || r === 'marketplace') return 'marketplace'
  // Telegram posts file under Broadcast: an operator filtering "announcements" means both the in-app
  // feed and the channel, and splitting them would hide half the answer behind a chip nobody clicks.
  if (r === 'telegram' || r === 'social') return 'broadcast'
  return 'other'
}

function riskOf(action: string): 'high' | 'normal' {
  if (action.startsWith('finance.')) return 'high'
  return HIGH_RISK.has(action) ? 'high' : 'normal'
}

type Meta = Record<string, any> | null

/** Human one-liner per action, derived from its metadata. */
function summarize(action: string, m: Meta): string {
  const x = m || {}
  switch (action) {
    case 'user.role_change': return `role → ${x.role}`
    case 'user.status_change': return `status → ${x.status}`
    case 'user.points_adjust': {
      const d = x.delta
      const sign = typeof d === 'number' && d > 0 ? '+' : ''
      return `${sign}${d ?? '?'} pts${x.balance != null ? ` (→ ${x.balance})` : ''}`
    }
    case 'user.freeze_set': return Number(x.frozenUsdt) > 0 ? `freeze ${x.frozenUsdt} ${PLATFORM_NATIVE_SYMBOL}` : 'unfreeze'
    case 'user.withdrawal_disable': return 'withdrawals disabled'
    case 'user.withdrawal_enable': return 'withdrawals enabled'
    case 'user.pro_grant': return `+${x.days}d Pro`
    case 'user.pro_revoke': return 'Pro revoked'
    case 'user.email_change': return `email → ${x.email}`
    case 'user.username_change': return `@${x.username}`
    case 'user.profile_update': return `edited ${Object.keys(x).join(', ') || 'profile'}`
    case 'user.password_set': return 'password set'
    case 'user.password_reset_link': return 'reset link generated'
    case 'user.avatar_change': return 'avatar changed'
    case 'user.force_logout': return 'forced logout'
    case 'user.session_terminate': return 'session terminated'
    case 'user.sessions_terminate_all': return 'all sessions terminated'
    case 'user.message_sent': return 'sent a message'
    case 'lottery.edit': return `edited ${Object.keys(x).join(', ') || 'lottery'}`
    case 'lottery.pin': return 'pinned'
    case 'lottery.unpin': return 'unpinned'
    case 'lottery.hide': return 'hidden'
    case 'lottery.unhide': return 'unhidden'
    case 'lottery.force_draw': return 'forced draw'
    case 'lottery.cancel': return 'cancelled'
    case 'comment.delete': return x.bulk ? `${x.count ?? '?'} comments deleted` : 'comment deleted'
    case 'comment.restore': return x.bulk ? `${x.count ?? '?'} comments restored` : 'comment restored'
    case 'comment.ban': {
      if (!x.until) return 'muted from commenting'
      const d = new Date(x.until)
      const when = isNaN(d.getTime()) ? String(x.until)
        : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
      return `muted until ${when}`
    }
    case 'comment.unban': return 'mute lifted'
    case 'comment.moderation_update':
      return `filter: links ${x.blockLinks ? 'on' : 'off'} · ${x.domains ?? 0} domains · ${x.words ?? 0} words`
    case 'broadcast.send': return `→ ${x.audience ?? 'all'} (${x.count ?? '?'} users)`
    case 'social.directory_post': return 'published the creator directory'
    case 'social.channel_add': return `added ${x.url ?? 'a channel'}${x.country ? ` (${x.country})` : ''}`
    case 'social.channel_update': return x.isActive === false ? 'hid a channel' : x.isActive === true ? 'showed a channel' : 'edited a channel'
    case 'social.channel_delete': return 'removed a channel'
    case 'social.polling_update': return x.enabled ? 'bot started reading Telegram updates' : 'bot stopped reading Telegram updates'
    // Kept: rows written before the switches were folded into one action still read correctly.
    case 'social.group_cleanup': return x.cleanupJoins ? 'clearing join notices in a group' : 'stopped clearing join notices'
    case 'social.group_bot_guard': return x.guardBots ? 'deleting other bots’ posts in a group' : 'stopped deleting other bots’ posts'
    case 'social.group_rule': {
      // Named in terms of what the group experiences, not the column that moved.
      const rules: Record<string, string> = {
        cleanupJoins: 'clearing join and leave notices',
        guardBots: 'deleting other bots’ posts',
        guardLinks: 'deleting members’ links',
        guardBotAdds: 'removing bots members add',
        lockTitle: 'locking the group name',
        blockMemberInvites: 'blocking member invites',
      }
      const rule = rules[String(x.rule)] ?? String(x.rule ?? 'a group rule')
      return x.on ? `started ${rule} in a group` : `stopped ${rule} in a group`
    }
    case 'social.schedule_update':
      return x.enabled ? `roundup on, every ${x.intervalDays ?? '?'}d` : 'roundup off'
    case 'telegram.post': {
      // The copy itself, because a channel post cannot be recalled and "posted to Telegram" tells an
      // auditor nothing about what went out.
      const preview = String(x.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 70)
      const kind = x.hasImage ? 'photo' : 'post'
      return preview ? `Telegram ${kind}: “${preview}${preview.length >= 70 ? '…' : ''}”` : `Telegram ${kind}`
    }
    case 'finance.wallet_generate': return `${x.role} · ${short(x.address)}`
    case 'finance.wallet_set_active': return `active → ${x.role}`
    case 'finance.sweep': return `${x.amount ?? '?'} ${PLATFORM_NATIVE_SYMBOL} · ${x.role === 'pro' ? 'Pro' : 'fee'} → ${short(x.to)}`
    case 'finance.withdraw': return `${x.amount ?? '?'} ${PLATFORM_NATIVE_SYMBOL} · ${x.role === 'pro' ? 'Pro' : 'fee'} → ${short(x.to)}`
    case 'finance.gas_topup': return `${x.amountTrx ?? '?'} TRX → ${short(x.to)}`
    case 'finance.settings_update': return `keys: ${(x.keys || []).join(', ') || '—'}`
    case 'game.section_toggle': return x.enabled ? 'Games section turned ON' : 'Games section turned OFF'
    // Match play Phase 10 put the cube on this action. It is the one key here that changes the RULES
    // rather than a number, so the log says so in words instead of leaving `cubeEnabled` in a list.
    case 'game.settings_update': {
      const keys: string[] = x.keys || []
      const cube = x.cube === undefined ? '' : ` · cube ${x.cube ? 'ON' : 'OFF'}`
      return `clock / match / fair play: ${keys.join(', ') || '—'}${cube}`
    }
    case 'game.registry_update': {
      const bits: string[] = []
      if (x.status) bits.push(`status → ${x.status}`)
      if (x.hidden_for_groups) bits.push(`hidden from ${(x.hidden_for_groups || []).join(', ') || 'nobody'}`)
      if (x.rake_bps != null) bits.push(`rake ${(Number(x.rake_bps) / 100).toFixed(2)}%`)
      return `${x.slug || 'game'}: ${bits.join(' · ') || 'edited'}`
    }
    case 'game.open_dispute': return `disputed — ${short(x.reason)}`
    case 'game.void_match': return `voided & refunded${x.outcome ? ` (${x.outcome})` : ''}`
    case 'game.award_match': return `awarded to ${short(x.winner)}`
    default: {
      const keys = Object.keys(x)
      return keys.length ? keys.slice(0, 3).map((k) => `${k}: ${short(x[k])}`).join(' · ') : ''
    }
  }
}

/** Deep-link to the affected entity's admin page (so the log is actionable). */
function targetHref(category: AuditCategory, action: string, resourceId: string | null, m: Meta): string | null {
  switch (category) {
    case 'user': return resourceId ? `/admin/users/${resourceId}` : null
    case 'lottery': return resourceId ? `/admin/lotteries/${resourceId}` : null
    case 'comment':
      if (m?.lotteryId) return `/admin/lotteries/${m.lotteryId}`        // legacy per-lottery deletes
      if (resourceId && (action === 'comment.ban' || action === 'comment.unban')) return `/admin/users/${resourceId}`
      return '/admin/comments'
    case 'broadcast': return '/admin/broadcast'
    case 'finance': return '/admin/finance'
    // A verdict points at the match it ruled on; a registry edit points at the panel that made it.
    case 'game':
      return resourceId && (action === 'game.open_dispute' || action === 'game.void_match' || action === 'game.award_match')
        ? `/admin/games/matches/${resourceId}`
        : '/admin/games'
    // A verdict points at the dispute it ruled on; anything else at the control room.
    case 'marketplace':
      if (resourceId && action === 'marketplace.rule_dispute') return `/admin/marketplace/disputes/${resourceId}`
      if (resourceId && action.startsWith('auction.')) return `/admin/marketplace/auctions/${resourceId}`
      return '/admin/marketplace'
    default: return null
  }
}

export interface AuditRow {
  id: string
  createdAt: string
  action: string
  resource: string | null
  resourceId: string | null
  ipAddress: string | null
  metadata: Meta
  admin: { id: string | null; username: string | null; displayName: string | null; avatarUrl: string | null }
  category: AuditCategory
  risk: 'high' | 'normal'
  summary: string
  targetHref: string | null
}

export interface ListAuditParams {
  search?: string
  resource?: AuditCategory | 'all'
  action?: string | 'all'
  adminId?: string | 'all'
  from?: string   // 'YYYY-MM-DD'
  to?: string     // 'YYYY-MM-DD' (inclusive)
  page?: number
  perPage?: number
}

export interface ListAuditResult {
  rows: AuditRow[]
  total: number
  page: number
  perPage: number
  counts: Record<string, number>             // by category, for the filter chips
  admins: { id: string; label: string }[]    // for the "admin" filter dropdown
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function listAuditLogs(params: ListAuditParams = {}): Promise<ListAuditResult> {
  const db = createAdminClient()
  const {
    search = '', resource = 'all', action = 'all', adminId = 'all',
    from, to, page = 1, perPage = 50,
  } = params

  // ── main page query: DB-side filter + paginate + exact count of the filtered set ──
  let q = db
    .from('audit_logs')
    .select(
      'id, user_id, action, resource, resource_id, ip_address, metadata, created_at, ' +
      'admin:users!audit_logs_user_id_fkey(id, username, display_name, avatar_url)',
      { count: 'exact' },
    )
  if (resource !== 'all') {
    const resources = CATEGORY_RESOURCES[resource as AuditCategory]
    q = resources ? q.in('resource', resources) : q.eq('resource', resource)
  }
  if (action !== 'all') q = q.eq('action', action)
  if (adminId !== 'all') q = q.eq('user_id', adminId)
  if (from) q = q.gte('created_at', from)
  if (to) q = q.lte('created_at', `${to}T23:59:59.999Z`)
  const s = search.trim()
  if (s) {
    q = UUID_RE.test(s)
      ? q.or(`action.ilike.%${s}%,resource_id.eq.${s}`)
      : q.ilike('action', `%${s}%`)
  }

  const start = (page - 1) * perPage
  const { data, count, error } = await q
    .order('created_at', { ascending: false })
    .range(start, start + perPage - 1)
  if (error) throw new Error(error.message)

  const rows: AuditRow[] = ((data || []) as any[]).map((r) => {
    const a = oneOf(r.admin)
    const category = categoryOf(r.resource, r.action)
    const metadata: Meta = r.metadata && typeof r.metadata === 'object' ? r.metadata : null
    return {
      id: r.id,
      createdAt: r.created_at,
      action: r.action,
      resource: r.resource,
      resourceId: r.resource_id,
      ipAddress: r.ip_address,
      metadata,
      admin: {
        id: a?.id ?? null,
        username: a?.username ?? null,
        displayName: a?.display_name ?? null,
        avatarUrl: a?.avatar_url ?? null,
      },
      category,
      risk: riskOf(r.action),
      summary: summarize(r.action, metadata),
      targetHref: targetHref(category, r.action, r.resource_id, metadata),
    }
  })

  // ── category counts (global; single small two-column scan, like users.ts tally) ──
  const { data: resAll } = await db.from('audit_logs').select('resource, action')
  const counts: Record<string, number> = { all: 0, user: 0, lottery: 0, finance: 0, comment: 0, broadcast: 0, game: 0, other: 0 }
  for (const r of (resAll || []) as any[]) {
    counts.all++
    counts[categoryOf(r.resource, r.action)]++
  }

  // ── admins for the filter dropdown (few rows) ──
  const { data: adminsData } = await db
    .from('users').select('id, username, display_name').eq('role', 'admin').order('username')
  const admins = ((adminsData || []) as any[]).map((u) => ({
    id: u.id,
    label: u.display_name || u.username || u.id.slice(0, 8),
  }))

  return { rows, total: count || 0, page, perPage, counts, admins }
}
