import { createAdminClient } from '@/lib/supabase/admin'
import { toUnit, getWalletBalance, type WalletBalance } from '@/lib/admin/users'

/**
 * MY CLOVER — admin lottery-management data layer. SERVER-ONLY (service-role).
 * Amounts are stored in "sun" (1 USDT = 1e6) and returned in whole USDT.
 * The lottery's collected funds live on-chain in its own wallet
 * (lottery_wallet_address); balance is fetched live from the Go wallet service.
 */

const oneOf = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

export type LotteryStatus = 'draft' | 'active' | 'drawing' | 'refunding' | 'completed' | 'cancelled' | 'refunded'

export interface LotteryRow {
  id: string
  title: string
  status: LotteryStatus
  type: string                  // 'time_based' | 'target_based'
  creator: string
  creatorId: string
  collectedUsdt: number
  ticketPriceUsdt: number
  ticketsSold: number
  maxTickets: number | null
  targetNative: number | null   // native-coin funding target (target_based only)
  winnerCount: number
  endsAt: string | null
  createdAt: string
  pinned: boolean
  hidden: boolean
}

export interface ListLotteriesResult {
  rows: LotteryRow[]
  total: number
  page: number
  perPage: number
  counts: { all: number; active: number; drawing: number; refunds: number; completed: number; draft: number; cancelled: number; pinned: number; hidden: number }
}

export interface ListLotteriesParams {
  search?: string
  status?: LotteryStatus | 'all' | 'pinned' | 'hidden' | 'refunds'
  sort?: 'recent' | 'collected' | 'ending' | 'tickets'
  page?: number
  perPage?: number
}

export async function listLotteries(params: ListLotteriesParams = {}): Promise<ListLotteriesResult> {
  const db = createAdminClient()
  const { search = '', status = 'all', sort = 'recent', page = 1, perPage = 25 } = params

  const { data } = await db
    .from('lotteries')
    .select('id, title, status, type, target_amount, ticket_price, total_collected, tickets_sold, max_tickets, winner_count, ends_at, created_at, pinned, hidden, creator_id, creator:users!lotteries_creator_id_fkey(username, display_name)')
    .order('created_at', { ascending: false })

  const all = (data || []) as any[]

  const counts = {
    all: all.length,
    active: all.filter((l) => l.status === 'active').length,
    drawing: all.filter((l) => l.status === 'drawing').length,
    refunds: all.filter((l) => l.status === 'refunding' || l.status === 'refunded').length,
    completed: all.filter((l) => l.status === 'completed').length,
    draft: all.filter((l) => l.status === 'draft').length,
    cancelled: all.filter((l) => l.status === 'cancelled').length,
    pinned: all.filter((l) => l.pinned).length,
    hidden: all.filter((l) => l.hidden).length,
  }

  let rows: LotteryRow[] = all.map((l) => {
    const c = oneOf(l.creator)
    return {
      id: l.id,
      title: l.title,
      status: l.status,
      type: l.type || 'time_based',
      creator: c?.display_name || c?.username || '—',
      creatorId: l.creator_id,
      collectedUsdt: toUnit(l.total_collected),
      ticketPriceUsdt: toUnit(l.ticket_price),
      ticketsSold: Number(l.tickets_sold || 0),
      maxTickets: l.max_tickets,
      targetNative: l.target_amount != null ? toUnit(l.target_amount) : null,
      winnerCount: Number(l.winner_count || 0),
      endsAt: l.ends_at,
      createdAt: l.created_at,
      pinned: !!l.pinned,
      hidden: !!l.hidden,
    }
  })

  // filter
  if (status === 'pinned') rows = rows.filter((r) => r.pinned)
  else if (status === 'hidden') rows = rows.filter((r) => r.hidden)
  else if (status === 'refunds') rows = rows.filter((r) => r.status === 'refunding' || r.status === 'refunded')
  else if (status !== 'all') rows = rows.filter((r) => r.status === status)
  if (search.trim()) {
    const q = search.trim().toLowerCase()
    rows = rows.filter((r) =>
      (r.title || '').toLowerCase().includes(q) ||
      (r.creator || '').toLowerCase().includes(q) ||
      r.id.toLowerCase().includes(q)
    )
  }

  // sort (pinned always float to the top within the current view)
  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    switch (sort) {
      case 'collected': return b.collectedUsdt - a.collectedUsdt
      case 'tickets': return b.ticketsSold - a.ticketsSold
      case 'ending': return (a.endsAt || '9999').localeCompare(b.endsAt || '9999')
      default: return (b.createdAt || '').localeCompare(a.createdAt || '')
    }
  })

  const total = rows.length
  const start = (page - 1) * perPage
  return { rows: rows.slice(start, start + perPage), total, page, perPage, counts }
}

/* ─────────────────────────── detail ─────────────────────────── */

export interface LotteryDetail {
  id: string
  title: string
  description: string | null
  status: LotteryStatus
  type: string
  creator: string
  creatorId: string
  coverImage: string | null
  category: string | null
  shareCode: string | null
  pinned: boolean
  hidden: boolean
  ticketPriceUsdt: number
  maxTickets: number | null
  targetNative: number | null   // native-coin funding target (target_based only)
  winnerCount: number
  winnersConfig: { place: number; percent: number }[]
  startsAt: string | null
  endsAt: string | null
  drawnAt: string | null
  timezone: string | null   // creator's canonical IANA zone for displaying endsAt (Model B)
  createdAt: string
  views: number
  commentCount: number
  fees: { platform: number; creator: number; winners: number; referral: number }
  money: {
    collectedUsdt: number
    prizePoolUsdt: number
    platformFeeUsdt: number
    creatorFeeUsdt: number
    paidOutUsdt: number
    wallet: { address: string | null; balance: WalletBalance | null; offline: boolean }
  }
  drawSeed: string | null
  /** how many of the tickets below were bought by somebody other than their owner */
  giftCount: number
  // `paidBy` is null for an ordinary purchase and names the payer for a gift. The owner is still the
  // participant — they are the only one of the two who can win — so the row is unchanged apart from
  // saying who footed it.
  participants: { userId: string; name: string; ticket: number; entries: number; at: string; paidBy: { userId: string; name: string } | null }[]
  // paid = confirmed on-chain; sending = broadcast, awaiting the reconciler's verdict. Not the same thing.
  winners: { userId: string; name: string; place: number; prizeUsdt: number; percent: number; pool: string | null; paid: boolean; sending: boolean; txHash: string | null }[]
  transactions: { id: string; type: string; status: string; usdt: number; currency: string; txHash: string | null; createdAt: string }[]
  pendingClaims: { id: string; user: string; amountUsdt: number; status: string; kind: 'prize' | 'refund' }[]
  comments: { id: string; user: string; body: string; deleted: boolean; createdAt: string }[]
}

export async function getLotteryDetail(id: string): Promise<LotteryDetail | null> {
  const db = createAdminClient()
  const { data: l } = await db
    .from('lotteries')
    .select('*, category:lottery_categories(name), creator:users!lotteries_creator_id_fkey(username, display_name)')
    .eq('id', id)
    .single()
  if (!l) return null

  const [ticketsR, winnersR, txR, prizeR, refundR, commentsR] = await Promise.all([
    // TWO embeds of `users` from one table, so BOTH must name their FK: lottery_tickets now references
    // users twice (owner and payer) and an unhinted `users(...)` would be ambiguous — PostgREST rejects
    // the whole query, which shows up as an empty participants table rather than an error.
    db.from('lottery_tickets').select('user_id, ticket_number, referral_entries, purchased_at, purchased_by, user:users!lottery_tickets_user_id_fkey(username, display_name), payer:users!lottery_tickets_purchased_by_fkey(username, display_name)').eq('lottery_id', id).order('ticket_number').limit(200),
    db.from('lottery_winners').select('user_id, place, prize_amount, prize_percent, draw_pool, draw_seed, paid_at, tx_hash, user:users!lottery_winners_user_id_fkey(username, display_name)').eq('lottery_id', id).order('place'),
    db.from('transactions').select('id, type, status, amount, currency, tx_hash, created_at').eq('lottery_id', id).order('created_at', { ascending: false }).limit(80),
    db.from('prize_claims').select('id, prize_amount, status, user:users!prize_claims_user_id_fkey(username, display_name)').eq('lottery_id', id),
    db.from('refund_claims').select('id, refund_amount, status, user:users!refund_claims_user_id_fkey(username, display_name)').eq('lottery_id', id),
    db.from('lottery_comments').select('id, body, deleted_at, created_at, user:users!lottery_comments_user_id_fkey(username, display_name)').eq('lottery_id', id).order('created_at', { ascending: false }).limit(100),
  ])

  const collected = toUnit(l.total_collected)
  const fees = {
    platform: Number(l.platform_fee_percent || 0),
    creator: Number(l.creator_fee_percent || 0),
    winners: Number(l.winners_percent || 0),
    referral: Number(l.referral_boost_percent || 0),
  }

  const winners = ((winnersR.data || []) as any[]).map((w) => {
    const u = oneOf(w.user)
    return {
      userId: w.user_id, name: u?.display_name || u?.username || '—',
      place: Number(w.place || 0), prizeUsdt: toUnit(w.prize_amount), percent: Number(w.prize_percent || 0),
      // paid = CONFIRMED on-chain (paid_at). A payout carries its tx_hash from the moment it is broadcast,
      // so a hash alone means "sending", not "paid".
      pool: w.draw_pool, paid: !!w.paid_at, sending: !w.paid_at && !!w.tx_hash, txHash: w.tx_hash,
    }
  })
  const drawSeed = ((winnersR.data || []) as any[]).find((w) => w.draw_seed)?.draw_seed || null

  const txs = (txR.data || []) as any[]
  const paidOutUsdt = txs.filter((t) => t.status === 'completed' && ['prize', 'creator_fee', 'platform_fee', 'refund'].includes(t.type)).reduce((s, t) => s + toUnit(t.amount), 0)

  const wallet = l.lottery_wallet_address
    ? await getWalletBalance(l.lottery_wallet_address, l.creator_id)
    : null

  const prizeClaims = ((prizeR.data || []) as any[]).filter((c) => c.status === 'pending').map((c) => ({
    id: c.id, user: oneOf(c.user)?.display_name || oneOf(c.user)?.username || '—', amountUsdt: toUnit(c.prize_amount), status: c.status, kind: 'prize' as const,
  }))
  const refundClaims = ((refundR.data || []) as any[]).filter((c) => c.status !== 'completed').map((c) => ({
    id: c.id, user: oneOf(c.user)?.display_name || oneOf(c.user)?.username || '—', amountUsdt: toUnit(c.refund_amount), status: c.status, kind: 'refund' as const,
  }))

  return {
    id: l.id, title: l.title, description: l.description, status: l.status, type: l.type,
    creator: oneOf(l.creator)?.display_name || oneOf(l.creator)?.username || '—', creatorId: l.creator_id,
    coverImage: l.cover_image, category: oneOf(l.category)?.name || null, shareCode: l.share_code,
    pinned: !!l.pinned, hidden: !!l.hidden,
    ticketPriceUsdt: toUnit(l.ticket_price), maxTickets: l.max_tickets,
    targetNative: l.target_amount != null ? toUnit(l.target_amount) : null,
    winnerCount: Number(l.winner_count || 0),
    winnersConfig: Array.isArray(l.winners_config) ? l.winners_config : [],
    startsAt: l.starts_at, endsAt: l.ends_at, drawnAt: l.drawn_at, timezone: l.timezone ?? null, createdAt: l.created_at,
    views: Number(l.views || 0), commentCount: Number(l.comment_count || 0),
    fees,
    money: {
      collectedUsdt: collected,
      prizePoolUsdt: collected * fees.winners / 100,
      platformFeeUsdt: collected * fees.platform / 100,
      creatorFeeUsdt: collected * fees.creator / 100,
      paidOutUsdt,
      wallet: { address: l.lottery_wallet_address || null, balance: wallet, offline: !!l.lottery_wallet_address && wallet === null },
    },
    drawSeed,
    giftCount: ((ticketsR.data || []) as { purchased_by?: string | null }[]).filter((t) => t.purchased_by).length,
    participants: ((ticketsR.data || []) as any[]).map((t) => {
      const u = oneOf(t.user)
      const p = oneOf(t.payer)
      return {
        userId: t.user_id,
        name: u?.display_name || u?.username || '—',
        ticket: Number(t.ticket_number || 0),
        entries: Number(t.referral_entries || 1),
        at: t.purchased_at,
        paidBy: t.purchased_by ? { userId: String(t.purchased_by), name: p?.display_name || p?.username || '—' } : null,
      }
    }),
    winners,
    transactions: txs.map((t) => ({ id: t.id, type: t.type, status: t.status, usdt: toUnit(t.amount), currency: t.currency || 'USDT', txHash: t.tx_hash, createdAt: t.created_at })),
    pendingClaims: [...prizeClaims, ...refundClaims],
    comments: ((commentsR.data || []) as any[]).map((c) => {
      const u = oneOf(c.user)
      return { id: c.id, user: u?.display_name || u?.username || '—', body: c.body, deleted: !!c.deleted_at, createdAt: c.created_at }
    }),
  }
}
