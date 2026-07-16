import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveNetwork } from '@/lib/admin/network'

/**
 * MY CLOVER — admin dashboard aggregates.
 *
 * SERVER-ONLY. All figures are computed with the service-role client so they span
 * EVERY row (RLS bypassed). Amounts in the DB are stored in "sun" (1 USDT = 1e6 sun);
 * everything returned here is already converted to USDT.
 *
 * Network scoping: figures derived from `transactions` (fees, deposits, withdrawals,
 * tx-by-type, revenue series, recent transactions) are filtered to the platform's
 * ACTIVE TRON network so testnet and mainnet money are never mixed. Counts that have no
 * `network` column (users, lotteries, tickets, winners, prize volume) stay platform-wide
 * — segregating those would require stamping lotteries with a network (a Phase 4 item).
 *
 * Data volumes are small (hundreds of rows) so we fetch the needed columns and
 * aggregate in TS. If any table grows large, move the heavy reductions into a
 * Postgres view / RPC and call it here instead — the return shape can stay the same.
 */

const SUN = 1_000_000
const toUsdt = (sun: number | null | undefined) => Number(sun || 0) / SUN

type DayPoint = { label: string; value: number }

function lastNDays(n: number) {
  const d = new Date()
  d.setUTCHours(0, 0, 0, 0)
  const out: { key: string; label: string }[] = []
  for (let i = n - 1; i >= 0; i--) {
    const day = new Date(d.getTime() - i * 86_400_000)
    out.push({
      key: day.toISOString().slice(0, 10),
      label: `${day.getUTCDate()}/${day.getUTCMonth() + 1}`,
    })
  }
  return out
}

function bucketByDay(
  days: { key: string; label: string }[],
  rows: { at: string | null | undefined; val?: number }[]
): DayPoint[] {
  const map = new Map(days.map((d) => [d.key, 0]))
  for (const r of rows) {
    if (!r.at) continue
    const key = new Date(r.at).toISOString().slice(0, 10)
    if (map.has(key)) map.set(key, (map.get(key) || 0) + (r.val ?? 1))
  }
  return days.map((d) => ({ label: d.label, value: map.get(d.key) || 0 }))
}

const oneOf = <T,>(v: T | T[] | null): T | null =>
  Array.isArray(v) ? v[0] ?? null : v ?? null

export interface DashboardStats {
  generatedAt: string
  kpi: {
    users: number
    usersByRole: { user: number; creator: number; admin: number }
    activeUsers: number
    suspended: number
    banned: number
    lotteriesLaunched: number
    activeLotteries: number
    tickets: number
    winners: number
    volumeUsdt: number
    platformFeesUsdt: number
    creatorFeesUsdt: number
    prizesPaidUsdt: number
    prizesPendingUsdt: number
    depositsUsdt: number
    withdrawalsUsdt: number
    /** Creators on a live paid-or-gifted plan (creator_subscriptions), NOT the retired USDT "Pro". */
    activeCreatorPlans: number
  }
  lotteryStatus: DayPoint[]
  txByType: { label: string; count: number; usdt: number }[]
  series: { newUsers: DayPoint[]; tickets: DayPoint[]; revenue: DayPoint[] }
  recentLotteries: {
    id: string
    title: string
    status: string
    collectedUsdt: number
    tickets: number
    createdAt: string
    creator: string
  }[]
  recentTransactions: {
    id: string
    type: string
    status: string
    usdt: number
    createdAt: string
    user: string
  }[]
  topCreators: { creator: string; lotteries: number; volumeUsdt: number }[]
}

const LOTTERY_STATUSES = ['active', 'completed', 'drawing', 'draft', 'cancelled', 'refunded'] as const

export async function getDashboardStats(): Promise<DashboardStats> {
  const db = createAdminClient()
  const days = lastNDays(30)
  const networkDbValue = (await getActiveNetwork()).dbValue // scope money figures to the active network

  const [usersR, lotteriesR, ticketsR, winnersR, txR, subsR, recentTxR] = await Promise.all([
    db.from('users').select('created_at, role, status'),
    db
      .from('lotteries')
      .select('status, total_collected, created_at, tickets_sold, creator_id, title, id, creator:users!lotteries_creator_id_fkey(username, display_name)')
      .order('created_at', { ascending: false }),
    db.from('lottery_tickets').select('purchased_at'),
    db.from('lottery_winners').select('prize_amount, paid_at, tx_hash'),
    db.from('transactions').select('type, status, amount, created_at').eq('network', networkDbValue),
    // Creator plans, NOT the parked legacy `subscriptions` table — that backed the retired USDT "Pro"
    // purchase and has had no writer since the admin Pro tool was removed, so counting it pinned this
    // KPI at a permanent 0.
    db.from('creator_subscriptions').select('status, expires_at'),
    db
      .from('transactions')
      .select('id, type, status, amount, created_at, user:users!transactions_user_id_fkey(username, display_name)')
      .eq('network', networkDbValue)
      .order('created_at', { ascending: false })
      .limit(12),
  ])

  const users = (usersR.data || []) as { created_at: string; role: string; status: string }[]
  const lotteries = (lotteriesR.data || []) as {
    status: string
    total_collected: number | null
    created_at: string
    tickets_sold: number | null
    creator_id: string
    title: string
    id: string
    creator: { username: string | null; display_name: string | null } | { username: string | null; display_name: string | null }[] | null
  }[]
  const tickets = (ticketsR.data || []) as { purchased_at: string }[]
  const winners = (winnersR.data || []) as { prize_amount: number | null; paid_at: string | null; tx_hash: string | null }[]
  const txs = (txR.data || []) as { type: string; status: string; amount: number | null; created_at: string }[]
  const subs = (subsR.data || []) as { status: string; expires_at: string | null }[]
  const recentTx = (recentTxR.data || []) as {
    id: string
    type: string
    status: string
    amount: number | null
    created_at: string
    user: { username: string | null; display_name: string | null } | { username: string | null; display_name: string | null }[] | null
  }[]

  // ── users ──
  const usersByRole = { user: 0, creator: 0, admin: 0 }
  let activeUsers = 0, suspended = 0, banned = 0
  for (const u of users) {
    if (u.role in usersByRole) usersByRole[u.role as keyof typeof usersByRole]++
    if (u.status === 'active') activeUsers++
    else if (u.status === 'suspended') suspended++
    else if (u.status === 'banned') banned++
  }

  // ── lotteries ──
  const statusCounts = new Map<string, number>()
  let activeLotteries = 0, draft = 0, volumeSun = 0
  const creatorAgg = new Map<string, { name: string; lotteries: number; volume: number }>()
  for (const l of lotteries) {
    statusCounts.set(l.status, (statusCounts.get(l.status) || 0) + 1)
    if (l.status === 'active') activeLotteries++
    if (l.status === 'draft') draft++
    volumeSun += Number(l.total_collected || 0)
    const c = oneOf(l.creator)
    const name = c?.display_name || c?.username || '—'
    const cur = creatorAgg.get(l.creator_id) || { name, lotteries: 0, volume: 0 }
    cur.lotteries++
    cur.volume += Number(l.total_collected || 0)
    cur.name = name
    creatorAgg.set(l.creator_id, cur)
  }

  // ── winners / prizes ──
  // paid_at ONLY: a payout carries its tx_hash from the moment it is broadcast, but is only paid once the
  // reconciler confirms it on-chain. A hash therefore means "sent, outcome unknown" — which belongs in
  // pending, not paid. (Counting it would also book a reverted transfer as paid until reconciliation.)
  let prizesPaidSun = 0, prizesPendingSun = 0
  for (const w of winners) {
    const amt = Number(w.prize_amount || 0)
    if (w.paid_at) prizesPaidSun += amt
    else prizesPendingSun += amt
  }

  // ── transactions: fees / deposits / withdrawals / by-type ──
  const isDone = (s: string) => s === 'completed'
  let platformFeesSun = 0, creatorFeesSun = 0, depositsSun = 0, withdrawalsSun = 0
  const typeAgg = new Map<string, { count: number; sun: number }>()
  for (const t of txs) {
    const amt = Number(t.amount || 0)
    const cur = typeAgg.get(t.type) || { count: 0, sun: 0 }
    cur.count++
    cur.sun += amt
    typeAgg.set(t.type, cur)
    if (!isDone(t.status)) continue
    if (t.type === 'platform_fee') platformFeesSun += amt
    else if (t.type === 'creator_fee') creatorFeesSun += amt
    else if (t.type === 'deposit') depositsSun += amt
    else if (t.type === 'withdrawal') withdrawalsSun += amt
  }

  // an expired row keeps status='active' until the scheduler sweeps it, so check the clock too —
  // this mirrors what SubscriptionService treats as the caller's live plan
  const activeCreatorPlans = subs.filter(
    (s) => s.status === 'active' && !!s.expires_at && new Date(s.expires_at) > new Date(),
  ).length

  return {
    generatedAt: new Date().toISOString(),
    kpi: {
      users: users.length,
      usersByRole,
      activeUsers,
      suspended,
      banned,
      lotteriesLaunched: lotteries.length - draft,
      activeLotteries,
      tickets: tickets.length,
      winners: winners.length,
      volumeUsdt: toUsdt(volumeSun),
      platformFeesUsdt: toUsdt(platformFeesSun),
      creatorFeesUsdt: toUsdt(creatorFeesSun),
      prizesPaidUsdt: toUsdt(prizesPaidSun),
      prizesPendingUsdt: toUsdt(prizesPendingSun),
      depositsUsdt: toUsdt(depositsSun),
      withdrawalsUsdt: toUsdt(withdrawalsSun),
      activeCreatorPlans,
    },
    lotteryStatus: LOTTERY_STATUSES.map((s) => ({ label: s, value: statusCounts.get(s) || 0 })),
    txByType: [...typeAgg.entries()]
      .map(([label, v]) => ({ label, count: v.count, usdt: toUsdt(v.sun) }))
      .sort((a, b) => b.count - a.count),
    series: {
      newUsers: bucketByDay(days, users.map((u) => ({ at: u.created_at }))),
      tickets: bucketByDay(days, tickets.map((t) => ({ at: t.purchased_at }))),
      revenue: bucketByDay(
        days,
        txs
          .filter((t) => t.type === 'platform_fee' && isDone(t.status))
          .map((t) => ({ at: t.created_at, val: toUsdt(t.amount) }))
      ),
    },
    recentLotteries: lotteries.slice(0, 8).map((l) => {
      const c = oneOf(l.creator)
      return {
        id: l.id,
        title: l.title,
        status: l.status,
        collectedUsdt: toUsdt(l.total_collected),
        tickets: Number(l.tickets_sold || 0),
        createdAt: l.created_at,
        creator: c?.display_name || c?.username || '—',
      }
    }),
    recentTransactions: recentTx.map((t) => {
      const u = oneOf(t.user)
      return {
        id: t.id,
        type: t.type,
        status: t.status,
        usdt: toUsdt(t.amount),
        createdAt: t.created_at,
        user: u?.display_name || u?.username || '—',
      }
    }),
    topCreators: [...creatorAgg.values()]
      .sort((a, b) => b.volume - a.volume)
      .slice(0, 5)
      .map((c) => ({ creator: c.name, lotteries: c.lotteries, volumeUsdt: toUsdt(c.volume) })),
  }
}
