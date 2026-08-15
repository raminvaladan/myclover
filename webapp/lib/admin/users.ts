import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveNetwork } from '@/lib/admin/network'
import { walletInternalKey } from '@/lib/internal-key'

/**
 * MY CLOVER — admin user-management data layer.
 *
 * SERVER-ONLY. Every query uses the service-role client (RLS bypassed) so the
 * admin sees every row. Monetary amounts are stored in "sun" (1 USDT = 1e6 sun)
 * and converted to whole units here. Wallet balances are NOT in the DB — they
 * live on-chain and are fetched live from the Go wallet service.
 */

const SUN = 1_000_000
export const toUnit = (sun: number | null | undefined) => Number(sun || 0) / SUN

const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

const oneOf = <T,>(v: T | T[] | null): T | null =>
  Array.isArray(v) ? v[0] ?? null : v ?? null

export interface WalletBalance { usdt: number; trx: number }

/** Live on-chain balance from the wallet service. Returns null if it's unreachable. */
export async function getWalletBalance(address: string | null | undefined, userId: string): Promise<WalletBalance | null> {
  if (!address) return null
  try {
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': userId }, cache: 'no-store' }
    )
    if (!res.ok) return null
    const d = await res.json()
    return { usdt: Number(d.usdt_balance || 0), trx: Number(d.trx_balance || 0) }
  } catch {
    return null
  }
}

/* ─────────────────────────── list ─────────────────────────── */

export type UserStatus = 'active' | 'suspended' | 'banned'
export type UserRole = 'user' | 'creator' | 'admin'

export interface UserRow {
  id: string
  username: string | null
  display_name: string | null
  email: string | null
  avatar_url: string | null
  role: UserRole
  status: UserStatus
  withdrawalDisabled: boolean
  frozenUsdt: number
  points: number
  lotteries: number       // lotteries created
  participations: number  // tickets bought
  wins: number
  lastLoginAt: string | null
  loginCount: number
  createdAt: string
  country: string | null
}

export interface ListUsersResult {
  rows: UserRow[]
  total: number
  page: number
  perPage: number
  counts: { all: number; active: number; suspended: number; banned: number; creators: number; admins: number }
}

export interface ListUsersParams {
  search?: string
  status?: UserStatus | 'all'
  role?: UserRole | 'all'
  sort?: 'recent' | 'lastLogin' | 'lotteries' | 'name'
  page?: number
  perPage?: number
}

export async function listUsers(params: ListUsersParams = {}): Promise<ListUsersResult> {
  const db = createAdminClient()
  const { search = '', status = 'all', role = 'all', sort = 'recent', page = 1, perPage = 25 } = params

  const [usersR, lotteriesR, ticketsR, winnersR] = await Promise.all([
    db.from('users').select('id, username, display_name, email, avatar_url, role, status, withdrawal_disabled, frozen_amount, points, last_login_at, login_count, created_at, country'),
    db.from('lotteries').select('creator_id'),
    db.from('lottery_tickets').select('user_id'),
    db.from('lottery_winners').select('user_id'),
  ])

  const tally = (rows: { [k: string]: string }[] | null, key: string) => {
    const m = new Map<string, number>()
    for (const r of rows || []) m.set(r[key], (m.get(r[key]) || 0) + 1)
    return m
  }
  const lotteryBy = tally(lotteriesR.data as any, 'creator_id')
  const ticketBy = tally(ticketsR.data as any, 'user_id')
  const winBy = tally(winnersR.data as any, 'user_id')

  const all = (usersR.data || []) as any[]

  const counts = {
    all: all.length,
    active: all.filter((u) => u.status === 'active').length,
    suspended: all.filter((u) => u.status === 'suspended').length,
    banned: all.filter((u) => u.status === 'banned').length,
    creators: all.filter((u) => u.role === 'creator').length,
    admins: all.filter((u) => u.role === 'admin').length,
  }

  let rows: UserRow[] = all.map((u) => ({
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    email: u.email,
    avatar_url: u.avatar_url,
    role: u.role,
    status: u.status,
    withdrawalDisabled: !!u.withdrawal_disabled,
    frozenUsdt: toUnit(u.frozen_amount),
    points: Number(u.points || 0),
    lotteries: lotteryBy.get(u.id) || 0,
    participations: ticketBy.get(u.id) || 0,
    wins: winBy.get(u.id) || 0,
    lastLoginAt: u.last_login_at,
    loginCount: Number(u.login_count || 0),
    createdAt: u.created_at,
    country: u.country ?? null,
  }))

  // ── filter ──
  if (status !== 'all') rows = rows.filter((r) => r.status === status)
  if (role !== 'all') rows = rows.filter((r) => r.role === role)
  if (search.trim()) {
    const q = search.trim().toLowerCase()
    rows = rows.filter((r) =>
      (r.username || '').toLowerCase().includes(q) ||
      (r.display_name || '').toLowerCase().includes(q) ||
      (r.email || '').toLowerCase().includes(q) ||
      r.id.toLowerCase().includes(q)
    )
  }

  // ── sort ──
  rows.sort((a, b) => {
    switch (sort) {
      case 'lastLogin': return (b.lastLoginAt || '').localeCompare(a.lastLoginAt || '')
      case 'lotteries': return b.lotteries - a.lotteries
      case 'name': return (a.display_name || a.username || '').localeCompare(b.display_name || b.username || '')
      default: return (b.createdAt || '').localeCompare(a.createdAt || '')
    }
  })

  const total = rows.length
  const start = (page - 1) * perPage
  rows = rows.slice(start, start + perPage)

  return { rows, total, page, perPage, counts }
}

/* ─────────────────────────── detail ─────────────────────────── */

export interface UserDetail {
  user: {
    id: string
    username: string | null
    display_name: string | null
    email: string | null
    bio: string | null
    avatar_url: string | null
    role: UserRole
    status: UserStatus
    withdrawalDisabled: boolean
    frozenUsdt: number
    points: number
    referralCode: string | null
    followers: number
    following: number
    totalReferrals: number
    loginCount: number
    lastLoginAt: string | null
    createdAt: string
    country: string | null
  }
  wallet: { address: string | null; network: string | null; balance: WalletBalance | null; walletOffline: boolean }
  stats: {
    lotteriesCreated: number
    totalRaisedUsdt: number
    participations: number
    ticketsBought: number
    spentUsdt: number
    wins: number
    totalWonUsdt: number
    depositsUsdt: number
    withdrawalsUsdt: number
    /** tickets this user PAID FOR that belong to somebody else */
    giftsSent: number
    /** tickets this user HOLDS that somebody else paid for — these still count as their own entries,
     *  because the owner is who the draw reads */
    giftsReceived: number
  }
  lotteries: { id: string; title: string; status: string; collectedUsdt: number; ticketPriceUsdt: number; ticketsSold: number; endsAt: string | null; timezone: string | null; createdAt: string }[]
  participations: { lotteryId: string; title: string; tickets: number; spentUsdt: number; status: string }[]
  wins: { id: string; lotteryId: string; title: string; place: number; prizeUsdt: number; paid: boolean; wonAt: string }[]
  transactions: { id: string; type: string; status: string; amount: number; currency: string; txHash: string | null; createdAt: string }[]
  conversations: { id: string; withName: string; withId: string; lastMessage: string | null; lastMessageAt: string | null }[]
  audit: { id: string; action: string; createdAt: string; metadata: any }[]
}

export async function getUserDetail(id: string): Promise<UserDetail | null> {
  const db = createAdminClient()

  const { data: u } = await db
    .from('users')
    .select('id, username, display_name, email, bio, avatar_url, role, status, withdrawal_disabled, frozen_amount, points, referral_code, followers_count, following_count, total_referrals, login_count, last_login_at, created_at, country')
    .eq('id', id)
    .single()
  if (!u) return null

  // Users hold one wallet PER network (multi-chain), so an unscoped .maybeSingle() throws "multiple
  // rows" and shows no wallet. Display the active-network wallet (unique per user+network).
  const net = await getActiveNetwork()
  // NOTE: the legacy `subscriptions` table is deliberately NOT read here. It backed the old USDT
  // "Pro" purchase, which Creator Access replaced; nothing grants quota from it any more. Creator
  // plan + bonus quota is read by getUserCreatorQuota() in ./creator-grants.ts.
  const [walletR, lotteriesR, ticketsR, winnersR, txR, convR, auditR, giftsSentR] = await Promise.all([
    db.from('wallets').select('deposit_address, network').eq('user_id', id).eq('network', net.dbValue).eq('is_active', true).maybeSingle(),
    db.from('lotteries').select('id, title, status, total_collected, tickets_sold, ends_at, timezone, created_at, ticket_price').eq('creator_id', id).order('created_at', { ascending: false }),
    // `purchased_by` rides along on the tickets this user OWNS, so "gifts received" costs no extra query.
    db.from('lottery_tickets').select('lottery_id, purchased_by, lottery:lotteries!lottery_tickets_lottery_id_fkey(title, ticket_price, status)').eq('user_id', id),
    db.from('lottery_winners').select('id, lottery_id, place, prize_amount, paid_at, tx_hash, won_at, lottery:lotteries!lottery_winners_lottery_id_fkey(title)').eq('user_id', id).order('won_at', { ascending: false }),
    db.from('transactions').select('id, type, status, amount, currency, tx_hash, created_at').eq('user_id', id).order('created_at', { ascending: false }).limit(60),
    db.from('conversations').select('id, participant1, participant2, last_message, last_message_at, p1:users!conversations_participant1_fkey(id, username, display_name), p2:users!conversations_participant2_fkey(id, username, display_name)').or(`participant1.eq.${id},participant2.eq.${id}`).order('last_message_at', { ascending: false, nullsFirst: false }),
    db.from('audit_logs').select('id, action, created_at, metadata').eq('resource', 'user').eq('resource_id', id).order('created_at', { ascending: false }).limit(20),
    // Tickets this user PAID FOR that belong to somebody else. `head: true` + `count` asks the database
    // for the number and returns no rows — the figure is a stat, and there is no reason to ship a
    // gifter's whole ticket list across the wire to produce it.
    db.from('lottery_tickets').select('id', { count: 'exact', head: true }).eq('purchased_by', id),
  ])

  const wallet = walletR.data as { deposit_address: string | null; network: string | null } | null
  const balance = wallet?.deposit_address ? await getWalletBalance(wallet.deposit_address, id) : null

  // ── created lotteries ──
  const lotteries = (lotteriesR.data || []) as any[]
  const totalRaisedUsdt = lotteries.reduce((s, l) => s + toUnit(l.total_collected), 0)

  // ── participations (group tickets by lottery) ──
  const partMap = new Map<string, { lotteryId: string; title: string; tickets: number; spentUsdt: number; status: string }>()
  for (const t of (ticketsR.data || []) as any[]) {
    const l = oneOf(t.lottery)
    const cur = partMap.get(t.lottery_id) || { lotteryId: t.lottery_id, title: l?.title || '—', tickets: 0, spentUsdt: 0, status: l?.status || '—' }
    cur.tickets += 1
    // A ticket somebody ELSE paid for cost this user nothing, so it must not be added to what they
    // spent. The ticket still counts as a participation and a full entry — the draw reads the owner —
    // but "spent" is a money figure an operator acts on, and gifts would have inflated it silently.
    if (!t.purchased_by) cur.spentUsdt += toUnit(l?.ticket_price)
    partMap.set(t.lottery_id, cur)
  }
  const participations = [...partMap.values()].sort((a, b) => b.tickets - a.tickets)
  const ticketsBought = participations.reduce((s, p) => s + p.tickets, 0)
  const spentUsdt = participations.reduce((s, p) => s + p.spentUsdt, 0)

  // ── gifts ──
  // Received: of the tickets this user holds, the ones somebody else paid for. They remain full
  // participations and full entries — the draw reads the OWNER — which is why `ticketsBought` above
  // still counts them and the UI calls that figure "tickets held" rather than "bought".
  const giftsReceived = ((ticketsR.data || []) as { purchased_by?: string | null }[]).filter((t) => t.purchased_by).length
  const giftsSent = giftsSentR.count ?? 0

  // ── wins ──
  const wins = ((winnersR.data || []) as any[]).map((w) => ({
    id: w.id,
    lotteryId: w.lottery_id,
    title: oneOf(w.lottery)?.title || '—',
    place: Number(w.place || 0),
    prizeUsdt: toUnit(w.prize_amount),
    // paid = CONFIRMED on-chain (paid_at), not merely broadcast — a payout carries its hash from the
    // moment it is sent, so a hash alone is "sending", not "paid".
    paid: !!w.paid_at,
    wonAt: w.won_at,
  }))
  const totalWonUsdt = wins.reduce((s, w) => s + w.prizeUsdt, 0)

  // ── transactions + money rollups ──
  const txs = (txR.data || []) as any[]
  let depositsUsdt = 0, withdrawalsUsdt = 0
  for (const t of txs) {
    if (t.status !== 'completed') continue
    if (t.type === 'deposit' && (t.currency || 'USDT') === 'USDT') depositsUsdt += toUnit(t.amount)
    else if (t.type === 'withdrawal' && (t.currency || 'USDT') === 'USDT') withdrawalsUsdt += toUnit(t.amount)
  }
  const transactions = txs.map((t) => ({
    id: t.id, type: t.type, status: t.status, amount: toUnit(t.amount),
    currency: t.currency || 'USDT', txHash: t.tx_hash, createdAt: t.created_at,
  }))

  // ── conversations ──
  const conversations = ((convR.data || []) as any[]).map((c) => {
    const other = c.participant1 === id ? oneOf(c.p2) : oneOf(c.p1)
    return {
      id: c.id,
      withId: other?.id || '',
      withName: other?.display_name || other?.username || '—',
      lastMessage: c.last_message,
      lastMessageAt: c.last_message_at,
    }
  })

  return {
    user: {
      id: u.id, username: u.username, display_name: u.display_name, email: u.email, bio: u.bio,
      avatar_url: u.avatar_url, role: u.role, status: u.status,
      withdrawalDisabled: !!u.withdrawal_disabled, frozenUsdt: toUnit(u.frozen_amount),
      points: Number(u.points || 0), referralCode: u.referral_code,
      followers: Number(u.followers_count || 0), following: Number(u.following_count || 0),
      totalReferrals: Number(u.total_referrals || 0),
      loginCount: Number(u.login_count || 0), lastLoginAt: u.last_login_at, createdAt: u.created_at,
      country: u.country ?? null,
    },
    wallet: { address: wallet?.deposit_address || null, network: wallet?.network || null, balance, walletOffline: !!wallet?.deposit_address && balance === null },
    stats: {
      lotteriesCreated: lotteries.length, totalRaisedUsdt,
      participations: participations.length, ticketsBought, spentUsdt,
      wins: wins.length, totalWonUsdt, depositsUsdt, withdrawalsUsdt,
      giftsSent, giftsReceived,
    },
    lotteries: lotteries.map((l) => ({
      id: l.id, title: l.title, status: l.status, collectedUsdt: toUnit(l.total_collected),
      ticketPriceUsdt: toUnit(l.ticket_price),
      ticketsSold: Number(l.tickets_sold || 0), endsAt: l.ends_at, timezone: l.timezone ?? null, createdAt: l.created_at,
    })),
    participations,
    wins,
    transactions,
    conversations,
    audit: ((auditR.data || []) as any[]).map((a) => ({ id: a.id, action: a.action, createdAt: a.created_at, metadata: a.metadata })),
  }
}
