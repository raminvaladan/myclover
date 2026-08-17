import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveNetwork } from '@/lib/admin/network'
import { toUnit, getWalletBalance, type WalletBalance } from '@/lib/admin/users'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { walletInternalKey } from '@/lib/internal-key'

/**
 * MY CLOVER — admin finance / wallet-management data layer. SERVER-ONLY.
 *
 * Every query uses the service-role client (RLS bypassed). Monetary amounts are
 * stored in "sun" (1 USDT = 1e6; TRX is also tracked in sun) and converted with
 * `toUnit`. On-chain balances/transactions are NOT in the DB — they live on the
 * TRON chain and are fetched live from the Go wallet service (graceful when down).
 *
 * Platform-owned wallets are tracked in `platform_wallets` (roles: platform_fee /
 * pro / cold_external — the gas wallet was retired in Phase 6). Their on-chain
 * transactions are recorded against the system user `00000000-…-001`, so they
 * never appear in user-facing feeds.
 *
 * Data volumes are small today, so we page through the rows and aggregate in TS
 * (same approach as stats.ts). If `transactions` grows large, move the heavy
 * reductions into a Postgres view / RPC — the return shapes can stay the same.
 */

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001'
const WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'

/** `{game_slug}_wallet` rows are per-game wallets — see GAME_WALLET_ROLE. */
export type WalletRole = 'platform_fee' | 'pro' | 'cold_external' | (string & {})
/** The roles whose ENTIRE balance is the platform's, and can therefore be swept wholesale. */
export type SweepRole = 'platform_fee' | 'pro'

export const SWEEP_ROLES: SweepRole[] = ['platform_fee', 'pro']
export const ROLE_TITLE: Record<SweepRole, string> = { platform_fee: 'Platform fee', pro: 'Pro' }

/** A per-game wallet's role. Matched by shape in all three places that care — here, the engine's
 *  ValidateManageableRole, and the platform_wallets CHECK — so a new game needs no edit. */
export const GAME_WALLET_ROLE = /^[a-z][a-z0-9_]*_wallet$/
export const isGameWalletRole = (r: string) => GAME_WALLET_ROLE.test(r)
export const gameSlugOfRole = (r: string) => r.replace(/_wallet$/, '')

/**
 * The marketplace's escrow wallets (M3, plan §2.5). They deliberately carry the `%_wallet` shape so
 * `platform_wallets`' existing CHECK and the admin generate action both accept them with no edit —
 * but that shape is ALSO how a per-game wallet is recognised, so without naming them here an operator
 * would see a pot of escrowed customer money labelled as if it were a game.
 * ⚠️ These are NOT sweepable wholesale: most of the balance is owed to sellers and winners, so they
 *    are absent from `SWEEP_ROLES` and stay absent until the sweep can compute the platform's share.
 */
export const ESCROW_WALLET_ROLES = ['lottery_escrow_wallet', 'auction_escrow_wallet'] as const
export const isEscrowWalletRole = (r: string) => (ESCROW_WALLET_ROLES as readonly string[]).includes(r)

/** "backgammon_wallet" → "Backgammon". Used wherever a wallet needs a human name. */
export function roleDisplayName(role: string): string {
  if (role === 'platform_fee') return 'Platform fee'
  if (role === 'pro') return 'Pro'
  if (role === 'cold_external') return 'Cold storage'
  if (role === 'lottery_escrow_wallet') return 'Lottery escrow'
  if (role === 'auction_escrow_wallet') return 'Auction escrow'
  const slug = gameSlugOfRole(role).replace(/_/g, ' ')
  return slug.charAt(0).toUpperCase() + slug.slice(1)
}

/* ───────────────────────────── the USD rate ───────────────────────────── */

/**
 * What one native coin is worth in USD, for the ≈$ figures on the finance screens.
 *
 * 🩸 This used to be `platform_settings.trx_usd_rate`, a number seeded '0.12' in June and never touched
 * again. Every treasury balance in the admin panel was multiplied by it, so against a real TRX price of
 * ~0.33 the whole treasury was displayed at roughly a THIRD of its value — and displayed confidently,
 * which is the part that makes a stale constant worse than no figure at all.
 *
 * The platform already runs a live, cached, fail-closed oracle for ticket pricing. This asks THAT, and
 * falls back to the stored number only when it cannot be reached — reporting which one it used, so the
 * UI can mark a fallback figure as approximate instead of passing it off as current.
 */
export interface UsdRate {
  usdPerNative: number | null
  source: 'oracle' | 'fallback' | 'none'
}

export async function getUsdRate(fallback: number): Promise<UsdRate> {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  try {
    const res = await fetch(`${base}/api/v1/games/rate?symbol=${PLATFORM_NATIVE_SYMBOL}`, {
      // 60s matches the oracle's own cache TTL: asking more often cannot produce a fresher number.
      next: { revalidate: 60 },
    })
    if (res.ok) {
      const d = await res.json()
      const n = Number(d?.usdPerNative)
      if (Number.isFinite(n) && n > 0) return { usdPerNative: n, source: 'oracle' }
    }
  } catch { /* fall through — a missing rate must never break the finance page */ }
  return Number.isFinite(fallback) && fallback > 0
    ? { usdPerNative: fallback, source: 'fallback' }
    : { usdPerNative: null, source: 'none' }
}

/* ───────────────────────────── settings ───────────────────────────── */

/**
 * Cold-storage config for ONE money-holding wallet. Sweeping is the only way funds leave the treasury,
 * and a sweep can only ever pay `coldWalletAddress` — a destination registered ahead of time, never one
 * supplied with the request. Each role carries its own so Pro income and platform fees stay separate
 * on-chain.
 */
export interface RoleTreasurySettings {
  coldWalletAddress: string | null
  sweepThreshold: number      // native units; auto-sweep + the "ready to sweep" nudge fire at/above this
  sweepReserve: number        // native units deliberately left behind in the hot wallet
  autoSweepEnabled: boolean
  coldUpdatedAt: string | null // when the cold address was last written (platform_settings.updated_at)
}

export interface PlatformSettings {
  roles: Record<SweepRole, RoleTreasurySettings>
  gasLowThresholdTrx: number
  trxUsdRate: number
  autoAlertEnabled: boolean
}

/** platform_settings keys per role — platform_fee keeps the original un-prefixed names. */
const ROLE_KEYS: Record<SweepRole, { cold: string; threshold: string; reserve: string; auto: string }> = {
  platform_fee: {
    cold: 'cold_wallet_address', threshold: 'sweep_threshold_usdt',
    reserve: 'sweep_reserve_usdt', auto: 'auto_sweep_enabled',
  },
  pro: {
    cold: 'pro_cold_wallet_address', threshold: 'pro_sweep_threshold_usdt',
    reserve: 'pro_sweep_reserve_usdt', auto: 'pro_auto_sweep_enabled',
  },
}

const DEFAULT_THRESHOLD = 20000
const DEFAULT_RESERVE = 0

export async function getSettings(): Promise<PlatformSettings> {
  const db = createAdminClient()
  const { data } = await db.from('platform_settings').select('key, value, updated_at')
  const rows = (data || []) as { key: string; value: unknown; updated_at: string | null }[]
  const m = new Map<string, unknown>(rows.map((r) => [r.key, r.value]))
  const at = new Map<string, string | null>(rows.map((r) => [r.key, r.updated_at]))

  const str = (k: string, d: string | null) => {
    const v = m.get(k)
    return typeof v === 'string' && v.trim() ? v.trim() : d
  }
  const numv = (k: string, d: number) => {
    const v = m.get(k)
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? n : d
  }
  const boolv = (k: string, d: boolean) => {
    const v = m.get(k)
    return typeof v === 'boolean' ? v : d
  }

  const role = (r: SweepRole): RoleTreasurySettings => {
    const k = ROLE_KEYS[r]
    return {
      coldWalletAddress: str(k.cold, null),
      sweepThreshold: numv(k.threshold, DEFAULT_THRESHOLD),
      sweepReserve: numv(k.reserve, DEFAULT_RESERVE),
      autoSweepEnabled: boolv(k.auto, false),
      coldUpdatedAt: at.get(k.cold) ?? null,
    }
  }

  return {
    roles: { platform_fee: role('platform_fee'), pro: role('pro') },
    gasLowThresholdTrx: numv('gas_low_threshold_trx', 50),
    trxUsdRate: numv('trx_usd_rate', 0.12),
    autoAlertEnabled: boolv('auto_alert_enabled', false),
  }
}

/* ───────────────────────── platform wallets ───────────────────────── */

export interface PlatformWallet {
  id: string                    // platform_wallets registry id
  role: WalletRole
  walletId: string | null       // wallets.id holding the encrypted seed (null for cold)
  address: string
  label: string | null
  isActive: boolean
  createdAt: string
  balance: WalletBalance | null // live on-chain { usdt, trx }
  offline: boolean              // wallet service unreachable
  inUsdt: number                // USDT received (DB ledger)
  outUsdt: number               // USDT sent out (DB ledger)
  txCount: number
}

export async function getPlatformWallets(): Promise<PlatformWallet[]> {
  const db = createAdminClient()
  // Only the ACTIVE network's wallets. Both testnet (tron_nile) and mainnet (tron_mainnet) platform
  // wallets live in this one table, so an unfiltered read shows 2× the wallets (e.g. a stale testnet
  // fee+pro pair alongside the live mainnet pair). Scope to the active network's dbValue.
  const networkDbValue = (await getActiveNetwork()).dbValue
  const { data: regs } = await db
    .from('platform_wallets')
    .select('id, role, wallet_id, address, label, is_active, created_at')
    .eq('network', networkDbValue)
    .order('is_active', { ascending: false })
    .order('created_at', { ascending: false })

  const rows = (regs || []) as any[]
  if (rows.length === 0) return []

  const addrs = rows.map((r) => r.address)
  const [{ data: txData }, balances] = await Promise.all([
    db
      .from('transactions')
      .select('amount, currency, status, from_address, to_address')
      .or(`from_address.in.(${addrs.join(',')}),to_address.in.(${addrs.join(',')})`),
    Promise.all(rows.map((r) => getWalletBalance(r.address, SYSTEM_USER_ID))),
  ])
  const txs = (txData || []) as any[]

  return rows.map((r, i) => {
    let inUsdt = 0, outUsdt = 0, txCount = 0
    for (const t of txs) {
      const isIn = t.to_address === r.address
      const isOut = t.from_address === r.address
      if (!isIn && !isOut) continue
      txCount++
      // Native-coin-only: count every COMPLETED settlement tx regardless of the currency label. Native
      // fee inflows / sweep outflows now carry currency='TRX' (currency = lottery.token), while
      // deposits/withdrawals keep the DB default 'USDT' — all denote native movement, so the old
      // USDT-only filter would silently drop the native rows and understate the wallet's flow.
      if (t.status !== 'completed') continue
      const u = toUnit(t.amount)
      if (isIn) inUsdt += u
      if (isOut) outUsdt += u
    }
    const balance = balances[i]
    return {
      id: r.id, role: r.role, walletId: r.wallet_id, address: r.address,
      label: r.label, isActive: r.is_active, createdAt: r.created_at,
      balance, offline: balance === null, inUsdt, outUsdt, txCount,
    }
  })
}

/* ─────────────────────── per-game wallets: whose money is it ─────────────────────── */

/**
 * A game wallet's balance, split into the part the platform owns and the part it owes.
 *
 * <b>Why this exists at all:</b> a game wallet is the only treasury wallet whose balance is not simply
 * the platform's. Between a match's two settlement legs it holds a loser's stake that is already owed
 * to a winner. "Sweep the balance" is therefore a wrong instruction here, and a screen that only showed
 * a balance would be inviting exactly that mistake — so the screen shows the split, and the sweep is
 * gated on the same number server-side.
 *
 * Everything is native whole coins. `balance === null` means the wallet service did not answer; that is
 * NOT zero, and the UI must not render it as a healthy empty wallet.
 */
export interface GameWalletSplit {
  gameSlug: string
  gameName: string
  role: string
  /**
   * 🚨 `null` means this game has NO wallet on the ACTIVE network — not that the balance is unknown.
   * Platform wallets are registered per (role, network), so switching to mainnet does not carry a
   * testnet wallet across; until one is minted here, staked play and tournaments for this game
   * refuse to start. The screen must offer to generate it rather than hide the game.
   */
  address: string | null
  walletId: string | null
  balance: number | null
  owedToWinners: number
  matchesInFlight: number
  liveHolds: number
  rakeEarned: number
  rakeSwept: number
  stakesCollected: number
  payoutsSent: number
  reserve: number
  threshold: number
  destination: string | null
  autoSweepEnabled: boolean
  /** balance − owed − reserve, floored at 0. null when the balance is unknown. */
  sweepable: number | null
}

const sun = (v: unknown) => Number(v ?? 0) / 1e6

/**
 * Every game's wallet position on the ACTIVE network — including the games that do not have one yet.
 *
 * 🩸 It used to read only `game_wallets_on_network`, which joins games to wallets and therefore drops
 * any game whose wallet has not been minted on this network. That made the one state an operator most
 * needs to see invisible: after the 2026-08-03 mainnet cutover the escrow existed only on testnet, so
 * this returned `[]`, the whole "Game wallets" section disappeared from Settings, and the games screen's
 * "generate one in Finance → Settings" pointed at a button that was not on the page. The wallet could
 * not be created from the admin panel at all. Now the games table is the spine and the wallet is the
 * optional part, so a missing wallet renders as an offer to generate it.
 */
export async function getGameWallets(): Promise<GameWalletSplit[]> {
  const db = createAdminClient()
  const network = (await getActiveNetwork()).dbValue

  const [{ data: regs }, { data: gameRows }] = await Promise.all([
    db.rpc('game_wallets_on_network', { p_network: network }),
    db.from('games').select('slug, name_i18n, sort_order').order('sort_order'),
  ])
  const rows = (regs || []) as { game_slug: string; game_name: string; role: string; address: string; wallet_id: string | null; label: string | null }[]
  const bySlug = new Map(rows.map((r) => [r.game_slug, r]))
  const gameList = ((gameRows || []) as { slug: string; name_i18n: Record<string, string> | null; sort_order: number | null }[])
    .map((g) => ({ slug: g.slug, name: g.name_i18n?.en || g.slug }))
  if (gameList.length === 0) return []

  // The four sweep knobs live under `{role}_*`, derived rather than listed — same reason as everywhere
  // else in this feature: a game added later must not need an edit here.
  const { data: settingRows } = await db.from('platform_settings').select('key, value')
  const s = new Map<string, unknown>(((settingRows || []) as { key: string; value: unknown }[]).map((r) => [r.key, r.value]))
  const sNum = (k: string, d: number) => { const n = Number(s.get(k)); return Number.isFinite(n) ? n : d }
  const sStr = (k: string) => { const v = s.get(k); return typeof v === 'string' && v.trim() ? v.trim() : null }

  return Promise.all(gameList.map(async (g) => {
    const r = bySlug.get(g.slug)
    // The role a game's wallet MUST carry, whether or not it exists — `{slug}_wallet`, the same shape
    // the API validates and the DB CHECK allows. Derived, so a new game needs no edit here.
    const role = r?.role ?? `${g.slug}_wallet`

    // No wallet on this network: report the gap plainly. Zeroes here are facts (nothing has been
    // collected through a wallet that does not exist), but `balance`/`sweepable` stay null because
    // "unknown" and "nothing" must not look alike on a money screen.
    if (!r) {
      return {
        gameSlug: g.slug,
        gameName: g.name,
        role,
        address: null,
        walletId: null,
        balance: null,
        owedToWinners: 0,
        matchesInFlight: 0,
        liveHolds: 0,
        rakeEarned: 0,
        rakeSwept: 0,
        stakesCollected: 0,
        payoutsSent: 0,
        reserve: sNum(`${role}_sweep_reserve`, 5),
        threshold: sNum(`${role}_sweep_threshold`, 50),
        destination: sStr(`${role}_cold_wallet_address`),
        autoSweepEnabled: s.get(`${role}_auto_sweep_enabled`) === true,
        sweepable: null,
      }
    }

    const [{ data: acctRows }, bal] = await Promise.all([
      db.rpc('game_wallet_accounting', { p_game_slug: r.game_slug, p_network: network }),
      getWalletBalance(r.address, SYSTEM_USER_ID),
    ])
    const a = (Array.isArray(acctRows) ? acctRows[0] : acctRows) || {}
    const owed = sun(a.owed_to_winners_sun)
    const reserve = sNum(`${r.role}_sweep_reserve`, 5)
    const balance = bal ? bal.trx : null
    return {
      gameSlug: r.game_slug,
      gameName: r.game_name,
      role: r.role,
      address: r.address,
      walletId: r.wallet_id,
      balance,
      owedToWinners: owed,
      matchesInFlight: Number(a.matches_in_flight ?? 0),
      liveHolds: sun(a.live_holds_sun),
      rakeEarned: sun(a.rake_earned_sun),
      rakeSwept: sun(a.rake_swept_sun),
      stakesCollected: sun(a.stakes_collected_sun),
      payoutsSent: sun(a.payouts_sent_sun),
      reserve,
      threshold: sNum(`${r.role}_sweep_threshold`, 50),
      destination: sStr(`${r.role}_cold_wallet_address`),
      autoSweepEnabled: s.get(`${r.role}_auto_sweep_enabled`) === true,
      sweepable: balance === null ? null : Math.max(0, balance - owed - reserve),
    }
  }))
}

/* ─────────────────────────── wallet ledger ─────────────────────────── */

export interface OnchainTrxTx {
  tx_hash: string
  type: 'in' | 'out'
  amount_trx: number
  amount_sun: number
  from: string
  to: string
  timestamp: number
}

export interface LedgerTx {
  id: string
  type: string
  status: string
  amount: number          // whole units (USDT or TRX)
  currency: string
  dir: 'in' | 'out'
  txHash: string | null
  note: string | null
  createdAt: string
}

export interface WalletLedger {
  wallet: PlatformWallet
  notes: string | null
  ledger: LedgerTx[]
  onchainTrx: OnchainTrxTx[]
  reconciliation: {
    inUsdt: number
    outUsdt: number
    expectedUsdt: number          // in − out (DB ledger)
    onchainUsdt: number | null    // live balance
    diffUsdt: number | null       // onchain − expected
  }
}

async function getOnchainTrxTxs(address: string): Promise<OnchainTrxTx[]> {
  try {
    const res = await fetch(
      `${WALLET_SERVICE}/api/v1/wallets/address/${address}/trx-transactions`,
      { headers: { 'X-Internal-Key': walletInternalKey(), 'X-User-ID': SYSTEM_USER_ID }, cache: 'no-store' }
    )
    if (!res.ok) return []
    const d = await res.json()
    return (d.data || []) as OnchainTrxTx[]
  } catch {
    return []
  }
}

export async function getWalletLedger(id: string): Promise<WalletLedger | null> {
  const db = createAdminClient()
  const { data: reg } = await db
    .from('platform_wallets')
    .select('id, role, wallet_id, address, label, is_active, created_at, notes')
    .eq('id', id)
    .maybeSingle()
  if (!reg) return null

  const [balance, onchainTrx, txR] = await Promise.all([
    getWalletBalance(reg.address, SYSTEM_USER_ID),
    getOnchainTrxTxs(reg.address),
    db
      .from('transactions')
      .select('id, type, amount, currency, status, from_address, to_address, tx_hash, note, created_at')
      .or(`from_address.eq.${reg.address},to_address.eq.${reg.address}`)
      .order('created_at', { ascending: false })
      .limit(300),
  ])

  const txs = (txR.data || []) as any[]
  let inUsdt = 0, outUsdt = 0
  const ledger: LedgerTx[] = txs.map((t) => {
    const dir: 'in' | 'out' = t.to_address === reg.address ? 'in' : 'out'
    // Native-coin-only reconciliation: sum ALL completed txs. Native rows carry currency='TRX', legacy
    // /default rows 'USDT' — both are native movement measured against the native on-chain balance, so a
    // USDT-only filter would drop native fee/sweep rows and fabricate a false ledger↔chain discrepancy.
    if (t.status === 'completed') {
      if (dir === 'in') inUsdt += toUnit(t.amount)
      else outUsdt += toUnit(t.amount)
    }
    return {
      id: t.id, type: t.type, status: t.status, amount: toUnit(t.amount),
      currency: t.currency || 'USDT', dir, txHash: t.tx_hash, note: t.note, createdAt: t.created_at,
    }
  })

  const expectedUsdt = inUsdt - outUsdt
  // Native-coin-only: the wallet service reports the native TRX balance under both keys, so read the
  // explicitly-native field. `*Usdt` names here are legacy — every value is native TRX (sun→units).
  const onchainUsdt = balance?.trx ?? null

  return {
    wallet: {
      id: reg.id, role: reg.role, walletId: reg.wallet_id, address: reg.address,
      label: reg.label, isActive: reg.is_active, createdAt: reg.created_at,
      balance, offline: balance === null, inUsdt, outUsdt, txCount: txs.length,
    },
    notes: reg.notes ?? null,
    ledger,
    onchainTrx,
    reconciliation: {
      inUsdt, outUsdt, expectedUsdt, onchainUsdt,
      diffUsdt: onchainUsdt === null ? null : onchainUsdt - expectedUsdt,
    },
  }
}

/* ───────────────────────────── accounting ───────────────────────────── */

export type AcctPeriod = 'all' | '90d' | '30d' | '7d'

/**
 * All figures are in the platform's NATIVE settlement coin (TRX) — never USD. Native-coin-only settlement
 * means every recorded amount (fees, prizes, gas, ticket sales, user float) is already TRX in "sun", so
 * the P&L is denominated end-to-end in TRX with no oracle conversion. Scoped to the active network so
 * testnet and mainnet money are never mixed.
 */
export interface Accounting {
  period: AcctPeriod
  windowLabel: string
  networkLabel: string   // active network, e.g. "Mainnet" — the figures below are for this network only
  isTestnet: boolean
  revenue: { platformFees: number; total: number }
  costs: { gas: number; total: number }
  passthrough: { prizes: number; creatorFees: number; total: number }
  liabilities: { userFloat: number; pendingPrizeClaims: number; pendingWithdrawals: number; total: number }
  netProfit: number
  marginPct: number
  gmv: number
  takeRatePct: number
  series: { label: string; value: number }[]        // net profit per bucket (TRX)
  revenueSeries: { label: string; value: number }[] // platform-fee revenue per bucket (TRX)
}

const WINDOW_DAYS: Record<Exclude<AcctPeriod, 'all'>, number> = { '7d': 7, '30d': 30, '90d': 90 }
const WINDOW_LABEL: Record<AcctPeriod, string> = {
  all: 'All time', '90d': 'Last 90 days', '30d': 'Last 30 days', '7d': 'Last 7 days',
}

async function fetchAllCompletedTx(db: ReturnType<typeof createAdminClient>, networkDbValue: string) {
  const cols = 'type, amount, currency, user_id, created_at'
  const all: any[] = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from('transactions')
      .select(cols)
      .eq('status', 'completed')
      .eq('network', networkDbValue) // accounting P&L is scoped to the active network — never mix testnet + mainnet money
      .order('created_at', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error || !data || data.length === 0) break
    all.push(...data)
    if (data.length < pageSize) break
  }
  return all as { type: string; amount: number | null; currency: string | null; user_id: string; created_at: string }[]
}

/** Build {key,label} buckets: daily for windowed periods, monthly for "all". */
function makeBuckets(period: AcctPeriod, earliestISO: string | null) {
  const out: { key: string; label: string }[] = []
  if (period !== 'all') {
    const n = WINDOW_DAYS[period]
    const d = new Date(); d.setUTCHours(0, 0, 0, 0)
    for (let i = n - 1; i >= 0; i--) {
      const day = new Date(d.getTime() - i * 86_400_000)
      out.push({ key: day.toISOString().slice(0, 10), label: `${day.getUTCDate()}/${day.getUTCMonth() + 1}` })
    }
    return { buckets: out, keyOf: (iso: string) => iso.slice(0, 10) }
  }
  const start = earliestISO ? new Date(earliestISO) : new Date()
  const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1))
  const now = new Date()
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  while (cur <= end) {
    out.push({ key: cur.toISOString().slice(0, 7), label: `${MON[cur.getUTCMonth()]} '${String(cur.getUTCFullYear()).slice(2)}` })
    cur.setUTCMonth(cur.getUTCMonth() + 1)
  }
  return { buckets: out, keyOf: (iso: string) => iso.slice(0, 7) }
}

export async function getAccounting(period: AcctPeriod = '30d'): Promise<Accounting> {
  const db = createAdminClient()
  const network = await getActiveNetwork()
  const [txs, claimsR, wdR] = await Promise.all([
    fetchAllCompletedTx(db, network.dbValue),
    db.from('prize_claims').select('prize_amount, status'),
    db.from('withdrawal_requests').select('amount, status'),
  ])

  const claims = (claimsR.data || []) as { prize_amount: number | null; status: string | null }[]
  const wds = (wdR.data || []) as { amount: number | null; status: string }[]

  const since = period === 'all' ? null : Date.now() - WINDOW_DAYS[period] * 86_400_000
  const inWindow = (iso: string) => since === null || new Date(iso).getTime() >= since

  // Native-coin-only: every completed settlement amount is the platform's native coin (TRX), stored in
  // "sun". `toUnit` gives whole TRX. There is no per-currency split any more — the old USDT/TRX branch
  // silently zeroed every fee/prize/GMV row once settlement moved to native, which is what made this
  // report read all-zeros. One native value per row, end to end.
  // ── windowed flows (revenue / cost / passthrough / GMV) ──
  let platformFees = 0, gas = 0, prizes = 0, creatorFees = 0, gmv = 0
  // ── lifetime user float (custodial liability), real users only ──
  let lifeDeposit = 0, lifeWithdraw = 0, lifeTicket = 0, lifePrize = 0, lifeCreator = 0

  for (const t of txs) {
    const v = toUnit(t.amount) // native TRX
    if (inWindow(t.created_at)) {
      switch (t.type) {
        case 'platform_fee': platformFees += v; break
        case 'prize': prizes += v; break
        case 'creator_fee': creatorFees += v; break
        case 'ticket_purchase': gmv += v; break
        case 'network_fee': case 'gas_topup': gas += v; break
      }
    }
    if (t.user_id !== SYSTEM_USER_ID && v > 0) {
      switch (t.type) {
        case 'deposit': lifeDeposit += v; break
        case 'withdrawal': lifeWithdraw += v; break
        case 'ticket_purchase': lifeTicket += v; break
        case 'prize': lifePrize += v; break
        case 'creator_fee': lifeCreator += v; break
      }
    }
  }

  // Revenue is platform fees only. Pro subscriptions were a USDT product and are retired (native-coin-only
  // pivot); folding a dead USD figure into a TRX total would reintroduce the currency mixing this fixes.
  const revenueTotal = platformFees
  const costsTotal = gas
  const netProfit = revenueTotal - costsTotal

  // liabilities (point-in-time, not windowed) — all native TRX
  const userFloat = Math.max(0, lifeDeposit - lifeWithdraw - lifeTicket + lifePrize + lifeCreator)
  const pendingPrizeClaims = claims
    .filter((c) => c.status === 'pending')
    .reduce((a, c) => a + toUnit(c.prize_amount), 0)
  const PENDING_WD = new Set(['completed', 'rejected', 'failed', 'cancelled'])
  const pendingWithdrawals = wds
    .filter((w) => !PENDING_WD.has(w.status))
    .reduce((a, w) => a + toUnit(w.amount), 0)

  // ── per-bucket series (net profit + platform-fee revenue), native TRX ──
  const earliest = txs.length ? txs[0].created_at : null
  const { buckets, keyOf } = makeBuckets(period, earliest)
  const revMap = new Map(buckets.map((b) => [b.key, 0]))
  const netMap = new Map(buckets.map((b) => [b.key, 0]))
  for (const t of txs) {
    if (!inWindow(t.created_at)) continue
    const k = keyOf(t.created_at)
    if (!revMap.has(k)) continue
    const v = toUnit(t.amount)
    if (t.type === 'platform_fee') { revMap.set(k, revMap.get(k)! + v); netMap.set(k, netMap.get(k)! + v) }
    else if (t.type === 'network_fee' || t.type === 'gas_topup') netMap.set(k, netMap.get(k)! - v)
  }

  return {
    period,
    windowLabel: WINDOW_LABEL[period],
    networkLabel: network.short,
    isTestnet: network.isTestnet,
    revenue: { platformFees, total: revenueTotal },
    costs: { gas, total: costsTotal },
    passthrough: { prizes, creatorFees, total: prizes + creatorFees },
    liabilities: {
      userFloat, pendingPrizeClaims, pendingWithdrawals,
      total: userFloat + pendingPrizeClaims + pendingWithdrawals,
    },
    netProfit,
    marginPct: revenueTotal > 0 ? (netProfit / revenueTotal) * 100 : 0,
    gmv,
    takeRatePct: gmv > 0 ? (platformFees / gmv) * 100 : 0,
    series: buckets.map((b) => ({ label: b.label, value: netMap.get(b.key) || 0 })),
    revenueSeries: buckets.map((b) => ({ label: b.label, value: revMap.get(b.key) || 0 })),
  }
}

/* ───────────────────────────── alerts ───────────────────────────── */

export type AlertLevel = 'warn' | 'info'
export interface FinanceAlert {
  level: AlertLevel
  kind: 'sweep_due' | 'no_platform_fee_wallet' | 'cold_unset' | 'wallet_offline'
  message: string
}

export async function getFinanceAlerts(): Promise<FinanceAlert[]> {
  const [wallets, settings] = await Promise.all([getPlatformWallets(), getSettings()])
  return computeAlerts(wallets, settings)
}

/** Pure: derive alerts from already-fetched wallets + settings (no extra I/O). */
export function computeAlerts(wallets: PlatformWallet[], settings: PlatformSettings): FinanceAlert[] {
  const alerts: FinanceAlert[] = []

  for (const role of SWEEP_ROLES) {
    const w = wallets.find((x) => x.role === role && x.isActive)
    const cfg = settings.roles[role]

    if (w?.balance && w.balance.usdt >= cfg.sweepThreshold) {
      alerts.push({
        level: 'warn', kind: 'sweep_due',
        message: `${ROLE_TITLE[role]} wallet holds ${w.balance.usdt.toLocaleString()} ${PLATFORM_NATIVE_SYMBOL} (≥ sweep threshold ${cfg.sweepThreshold.toLocaleString()}). Consider sweeping to cold storage.`,
      })
    }
    // A missing Pro wallet is normal (Pro is off), so only the fee wallet is nagged about.
    if (!w && role === 'platform_fee') {
      alerts.push({
        level: 'info', kind: 'no_platform_fee_wallet',
        message: 'No active platform-fee wallet yet — generate one in Settings so platform fees have a home.',
      })
    }
    // Only nag about an unset cold address for a role that actually has a wallet to sweep from.
    if (w && !cfg.coldWalletAddress) {
      alerts.push({
        level: 'info', kind: 'cold_unset',
        message: `No cold wallet address configured for the ${ROLE_TITLE[role].toLowerCase()} wallet. Set one in Settings — sweeping is the only way its funds can leave the treasury.`,
      })
    }
  }

  for (const w of wallets) {
    if (w.offline) {
      alerts.push({ level: 'info', kind: 'wallet_offline', message: `Live balance for the ${w.role} wallet is unavailable (wallet service offline).` })
      break
    }
  }
  return alerts
}
