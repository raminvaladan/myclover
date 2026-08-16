'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import LotteryCard from '@/components/ui/LotteryCard'
import LotteryFilterBar, { filterLotteries, emptyFilters, type LotteryFilterState } from '@/components/ui/LotteryFilterBar'
import BuyTicketModal from '@/components/lottery/BuyTicketModal'
import LottieIcon from '@/components/LottieIcon'
import PageLoader from '@/components/PageLoader'
import { QRCodeSVG } from 'qrcode.react'
import WithdrawModal from '@/components/wallet/WithdrawModal'
import ReceiptModal, { type ReceiptData } from '@/components/wallet/ReceiptModal'
import { TX_META, TX_KEY, TxIcon } from '@/components/wallet/TxIcon'
import TicketReceiptModal, { type TicketReceiptData } from '@/components/lottery/TicketReceiptModal'
import ChainSelect from '@/components/wallet/ChainSelect'
import { networkFromDbValue } from '@/lib/network'
import {
  type Chain, type Token, type AddressFormat, CHAIN_COLUMNS, TOKEN_COLUMNS,
  isServable, settlementTokens, addressFormatExample, chainIcon,
  PLATFORM_NATIVE_SYMBOL,
} from '@/lib/chains'
import AccountTab, { tierFor } from '@/components/dashboard/AccountTab'
import GiftsSentTab, { type SentGift, type GiftLotteryOption } from '@/components/dashboard/GiftsSentTab'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import CreatorBadge from '@/components/ui/CreatorBadge'

// Browse grid reveals cards in batches of this size (infinite scroll) rather than mounting all at once.
const BROWSE_BATCH = 9

interface UserProfile { username: string; email: string; referral_code: string; role: string; points: number; total_referrals: number; display_name: string | null; bio: string | null; avatar_url: string | null; username_changed_at: string | null; created_at: string; followers_count: number; following_count: number; creator_verified_at: string | null }
interface Wallet { deposit_address: string; network: string }
// Per-chain balance: the settlement stablecoin(s) + the native gas coin on one network.
// `tokens` holds EVERY active settlement token on the chain (e.g. USDT + USDC); `token`/`tokenSymbol`
// mirror the primary (first) one, kept for the aggregate total, the breakdown and withdraw.
interface TokenBalance { symbol: string; amount: number }
// `native` is what the CHAIN says. `available` is what is actually spendable once everything already
// committed out of that balance is subtracted — a live game stake, a signed-but-unconfirmed
// withdrawal, an admin freeze (marketplace M0, SQL `spendable_balance_parts`). Both are null when the
// API could not determine them, which is NOT zero: the card then just shows the chain figure.
interface ChainBalance { network: string; token: number; tokenSymbol: string; tokens: TokenBalance[]; native: number; nativeSymbol: string; available: number | null; held: number | null }
// A raw on-chain native movement (from the Go deposit monitor) — the source of truth for native
// deposits, which aren't always mirrored into the `transactions` ledger.
interface NativeMovement { tx_hash: string; type: 'in' | 'out'; amount_trx: number; amount_sun: number; from: string; to: string; timestamp: number }
interface Transaction { id: string; type: string; status: string; amount: number; currency: string; tx_hash: string; note: string; created_at: string; from_address?: string | null; to_address?: string | null; network?: string | null }
interface TicketTx { tx_hash: string | null; amount: number | null; confirmed_at: string | null; currency: string | null; network: string | null }
interface UserTicketData { id: string; ticket_number: string; ticket_code?: string; status?: string; purchased_at: string; transaction?: TicketTx | null; /** username of whoever bought this ticket FOR the viewer; null when they bought it themselves */ gifted_by?: string | null; lottery: { id: string; title: string; status: string; ends_at: string; ticket_price: number; token?: string | null; network?: string | null; type?: string | null; target_amount?: number | null } }
const groupTicketCode = (c?: string) => (c || '').replace(/(\d{4})(?=\d)/g, '$1 ')
interface PrizeClaimData { id: string; lottery_id: string; prize_amount: number; status: string; created_at: string; lottery: { title: string } }
interface MyLottery { id: string; title: string; description: string | null; status: string; type: string; ticket_price: number; tickets_sold: number; ends_at: string; total_collected: number; target_amount: number | null; cover_image: string | null; share_code: string | null }
interface ActiveLottery { id: string; title: string; description: string | null; status: string; type: string; ticket_price: number; tickets_sold: number; ends_at: string; winner_count: number; total_collected: number; target_amount?: number | null; creator_id: string; creator_username: string | null; cover_image: string | null; share_code: string | null; network?: string | null; token?: string | null; max_tickets?: number | null }

// A coin glyph for the dark wallet card. We only ship the chain logos as art (usdt.png was
// removed with the USDT retirement); every other token falls back to a translucent circle
// with its symbol, so new chains render correctly without needing a new image asset each time.
function CoinBadge({ symbol, code, size = 28 }: { symbol: string; code?: string; size?: number }) {
  // Prefer the chain's own logo (by code → base.png ≠ arb.png though both are ETH); fall back to the
  // symbol art, then a lettered circle. This is what puts the real network logo on the hero card.
  const src = (code && chainIcon(code)) || (symbol === 'TRX' ? '/icons/tron.png' : null)
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={symbol} width={size} height={size} style={{ display: 'block', flexShrink: 0, borderRadius: '50%' }} />
  }
  return (
    <span aria-label={symbol} style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.22)',
      color: '#fff', fontWeight: 700, fontSize: Math.max(8, Math.round(size * 0.3)), lineHeight: 1,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    }}>{symbol.slice(0, 4)}</span>
  )
}

// A per-CHAIN glyph for the light cards (balances-by-chain rows). Keyed by chain code so Base vs
// Arbitrum (both ETH) render their own art; unmapped chains fall back to a lettered circle.
function ChainGlyph({ code, symbol, size = 26 }: { code: string; symbol: string; size?: number }) {
  const src = chainIcon(code)
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={symbol} width={size} height={size} style={{ display: 'block', borderRadius: '50%', flexShrink: 0 }} />
  }
  return (
    <span aria-label={symbol} style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0, lineHeight: 1,
      background: 'var(--bg-input)', border: '1px solid var(--border)',
      color: 'var(--text-secondary)', fontWeight: 700, fontSize: Math.max(8, Math.round(size * 0.32)),
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    }}>{symbol.slice(0, 3)}</span>
  )
}

// ── ticket helpers ──────────────────────────────────────────────────────────
// statusStyle / txMeta / placeLabel live inside the component so their labels can
// use translations. These module-level maps hold only the colour/icon data.
const STATUS_COLOR: Record<string, { bg: string; color: string }> = {
  active:    { bg: 'rgba(46,107,80,0.12)',  color: '#2E6B50' },
  drawing:   { bg: 'rgba(199,146,38,0.16)', color: '#C79226' },
  completed: { bg: 'rgba(100,116,139,0.14)', color: '#64748b' },
  cancelled: { bg: 'rgba(192,73,47,0.10)',  color: '#C0492F' },
}
const STATUS_KEYS = new Set(['active', 'drawing', 'completed', 'cancelled', 'draft', 'closed'])
// Transaction-type display metadata (icon/tint/sign/i18n key/Lottie) + the <TxIcon>
// glyph now live in the shared module @/components/wallet/TxIcon, imported above, so the
// wallet cards here and the /transactions history page animate from one source of truth.
const placeMedal = (n: number) => n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : '🎖'

// live ticking countdown to a lottery's draw time — rendered as a gold pill with
// a clock glyph and segmented units. Ticks itself so only this node re-renders.
function Countdown({ endsAt }: { endsAt: string }) {
  const t = useTranslations('dashboard')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const diff = new Date(endsAt).getTime() - now
  const ended = diff <= 0
  const d = Math.floor(diff / 86_400_000)
  const h = Math.floor((diff % 86_400_000) / 3_600_000)
  const m = Math.floor((diff % 3_600_000) / 60_000)
  const s = Math.floor((diff % 60_000) / 1000)
  const units: [number, string][] = ended ? []
    : d > 0 ? [[d, 'd'], [h, 'h'], [m, 'm']]
      : h > 0 ? [[h, 'h'], [m, 'm'], [s, 's']]
        : [[m, 'm'], [s, 's']]
  const accent = ended ? '#64748b' : '#C79226'
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full py-1 pl-2 pr-2.5"
      style={{ background: ended ? 'rgba(100,116,139,0.10)' : 'rgba(199,146,38,0.10)', border: `1px solid ${ended ? 'rgba(100,116,139,0.22)' : 'rgba(199,146,38,0.26)'}` }}>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }} aria-hidden>
        <circle cx="12" cy="12" r="9" stroke={accent} strokeWidth="2.2" />
        <path d="M12 7.5V12l3 1.8" stroke={accent} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {ended ? (
        <span className="text-[11px] font-semibold" style={{ color: accent }}>{t('drawingSoon')}</span>
      ) : (
        <span className="inline-flex items-baseline gap-1" style={{ color: accent }}>
          {units.map(([val, u], i) => (
            <span key={i} className="inline-flex items-baseline">
              <span className="text-[12px] font-bold tabular-nums leading-none">{String(val).padStart(2, '0')}</span>
              <span className="text-[9px] font-semibold ml-px" style={{ opacity: 0.6 }}>{u}</span>
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

export default function DashboardPage() {
  const router = useRouter()
  const t = useTranslations('dashboard')
  const tStatus = useTranslations('status')
  const tTx = useTranslations('tx')
  const locale = useLocale()
  // labels translated here; module-level maps hold only colours/icons
  const statusStyle = (status: string): { label: string; bg: string; color: string } => {
    const c = STATUS_COLOR[status] ?? { bg: 'rgba(100,116,139,0.12)', color: '#64748b' }
    return { label: STATUS_KEYS.has(status) ? tStatus(status) : (status || '—'), ...c }
  }
  const txMeta = (type: string): { icon: string; label: string; positive: boolean; neutral?: boolean } => {
    const base = TX_META[type] ?? { icon: '↔', positive: false }
    return { ...base, label: TX_KEY[type] ? tTx(TX_KEY[type]) : type }
  }
  const placeLabel = (n: number) => {
    if (locale === 'fa') {
      const w = ['', 'اول', 'دوم', 'سوم', 'چهارم', 'پنجم', 'ششم', 'هفتم', 'هشتم', 'نهم', 'دهم']
      return w[n] ?? `${n}اُم`
    }
    return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`
  }
  const txStatusLabel = (s: string) => {
    switch (s) {
      case 'pending': return t('txStatus.pending')
      case 'completed': return t('txStatus.completed')
      case 'failed': return t('txStatus.failed')
      case 'processing': return t('txStatus.processing')
      default: return s
    }
  }
  const [tab, setTab] = useState('overview')
  // honor ?tab= from the sidebar (e.g. /dashboard?tab=tickets). No ?tab → Overview (home).
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (t && ['overview', 'wallet', 'lotteries', 'tickets', 'account', 'manage', 'create'].includes(t)) setTab(t)
  }, [])
  const [profile, setProfile] = useState<UserProfile | null>(null)
  // Multi-chain: a user can hold one wallet per network (eager-minted on every servable chain).
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [chains, setChains] = useState<Chain[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  const [activeNet, setActiveNet] = useState<string | null>(null)
  const [depositChain, setDepositChain] = useState('')
  // per-network balances (settlement token + native gas), keyed by chains.code
  const [balances, setBalances] = useState<Record<string, ChainBalance>>({})
  // Wallet hero card selection: which chain's native balance to show (one chain at a time — a
  // cross-chain "total" is meaningless once chains hold different native coins). Defaults to the
  // active network once wallets load. Native-coin-only: no per-chain token sub-selection.
  const [heroChain, setHeroChain] = useState<string>('')
  // Per-network filter for the Transactions card (mirrors the Activity feed, split by chain).
  const [txChain, setTxChain] = useState<string>('')
  // latest wallets/registry for the realtime handler closure (avoids re-subscribing)
  const walletsRef = useRef<Wallet[]>([])
  const chainsRef = useRef<Chain[]>([])
  const tokensRef = useRef<Token[]>([])
  // networks whose eager-mint failed this session (chain is_active in the DB but the Go rail isn't
  // wired yet) — skip them so we don't re-POST /api/wallet on every dashboard load.
  const deadNetworksRef = useRef<Set<string>>(new Set())
  const [transactions, setTransactions] = useState<Transaction[]>([])
  // On-chain native movements for the active TRON wallet (deposits etc. that the DB ledger may lack).
  const [nativeFeed, setNativeFeed] = useState<NativeMovement[]>([])
  const [myTickets, setMyTickets] = useState<UserTicketData[]>([])
  // Tickets this member bought FOR OTHER PEOPLE, grouped one row per payment (a batch of three is one
  // transfer at one price, not three purchases). Loaded alongside myTickets — same tab, one round trip.
  const [myGifts, setMyGifts] = useState<SentGift[]>([])
  const [ticketsView, setTicketsView] = useState<'mine' | 'gifts'>('mine')
  const [myWins, setMyWins] = useState<Record<string, { place: number; prize_amount: number; ticket_id: string | null }>>({})
  const [ticketsLoaded, setTicketsLoaded] = useState(false)
  const [ticketFilter, setTicketFilter] = useState<'all' | 'active' | 'completed'>('all')
  const [ticketSearch, setTicketSearch] = useState('')
  const [ticketPage, setTicketPage] = useState(1)
  const [ticketReceipt, setTicketReceipt] = useState<TicketReceiptData | null>(null)
  const [pendingClaims, setPendingClaims] = useState<PrizeClaimData[]>([])
  const [claimingId, setClaimingId] = useState<string | null>(null)
  const [myLotteries, setMyLotteries] = useState<MyLottery[]>([])
  const [myLotteriesLoaded, setMyLotteriesLoaded] = useState(false)
  const [activeLotteries, setActiveLotteries] = useState<ActiveLottery[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [copied, setCopied] = useState(false)
  const [authUserId, setAuthUserId] = useState('')
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  // the lottery whose shared 3-step buy popup (<BuyTicketModal>) is open — Browse/Overview cards now use
  // the SAME reserve → pay → on-chain-receipt flow as the lottery detail page (no more one-shot confirm).
  const [buyModal, setBuyModal] = useState<ActiveLottery | null>(null)
  const [lotteryFilters, setLotteryFilters] = useState<LotteryFilterState>(emptyFilters) // default: All statuses
  const [manageFilters, setManageFilters] = useState<LotteryFilterState>(emptyFilters)
  // lottery ids the current user already holds a ticket for → hides the Buy button on cards
  const [ownedLotteryIds, setOwnedLotteryIds] = useState<Set<string>>(new Set())
  // Creator lottery-quota status for the Overview usage card
  const [subStatus, setSubStatus] = useState<{ is_pro: boolean; subscription: { expires_at: string } | null; lottery_count_this_month: number; lottery_limit: number | null; lotteries_remaining: number | null } | null>(null)

  // Fetch each wallet's on-chain balance (settlement token + native gas) from the Go service.
  // network+token are passed so the Go registry routes to the right chain adapter; the TRON
  // path is byte-identical to before (defaults to USDT/TRX).
  const loadBalances = useCallback(async (ws: Wallet[], chainList: Chain[], _tokenList: Token[], fresh = false) => {
    const entries = await Promise.all(ws.map(async (w) => {
      const chain = chainList.find(c => c.code === w.network)
      // Native-coin-only: the spendable asset IS the chain's native coin (there is no separate settlement
      // token). One balance read per wallet; the native balance is both the balance and its own gas.
      const qs = new URLSearchParams({ address: w.deposit_address, network: w.network })
      if (fresh) qs.set('refresh', '1')
      const d = await fetch(`/api/balance?${qs}`).then(r => r.ok ? r.json() : null).catch(() => null)
      const native = Number(d?.native_balance ?? d?.trx_balance ?? 0)
      // || (not ??) so a blank symbol from an errored read falls back to the registry.
      const nativeSymbol = (d?.native_symbol as string) || chain?.native_symbol || 'TRX'
      // null (not 0) when the route couldn't scope the holds to this user + wallet — see /api/balance.
      const available = d?.available === null || d?.available === undefined ? null : Number(d.available)
      const held = d?.held === null || d?.held === undefined ? null : Number(d.held)
      const cb: ChainBalance = {
        network: w.network,
        token: native,
        tokenSymbol: nativeSymbol,
        tokens: [{ symbol: nativeSymbol, amount: native }],
        native,
        nativeSymbol,
        available,
        held,
      }
      return [w.network, cb] as const
    }))
    setBalances(Object.fromEntries(entries))
  }, [])

  const loadData = useCallback(async () => {
    const supabase = createClient()
    const { data: { user: authUser } } = await supabase.auth.getUser()
    if (!authUser) { router.push('/login'); return }
    setAuthUserId(authUser.id)
    // activeNet drives the primary wallet / withdraw target / picker defaults (the platform runs one
    // active network at a time). It NO LONGER filters the activity feed: the Activity card shows every
    // network the user has touched (cross-chain), and the per-network Transactions card re-filters that
    // same set by the selected chain.
    const activeNetDb: string | null = await fetch('/api/active-network')
      .then(r => r.json()).then(d => (d?.dbValue as string) ?? null).catch(() => null)
    setActiveNet(activeNetDb)
    const txQuery = supabase
      .from('transactions')
      .select('id,type,status,amount,currency,tx_hash,note,created_at,from_address,to_address,network')
      .eq('user_id', authUser.id)
    const [{ data: userData }, { data: walletRows }, { data: txData }, { data: ticketRows }, { data: chainRows }, { data: tokenRows }] = await Promise.all([
      supabase.from('users').select('username,email,referral_code,role,points,total_referrals,display_name,bio,avatar_url,username_changed_at,created_at,followers_count,following_count,creator_verified_at').eq('id', authUser.id).single(),
      supabase.from('wallets').select('deposit_address,network').eq('user_id', authUser.id).eq('is_active', true),
      txQuery.order('created_at', { ascending: false }).limit(50),
      supabase.from('lottery_tickets').select('lottery_id').eq('user_id', authUser.id),
      supabase.from('chains').select(CHAIN_COLUMNS).order('sort_order'),
      supabase.from('tokens').select(TOKEN_COLUMNS),
    ])
    setProfile(userData)
    const chainList = (chainRows ?? []) as Chain[]
    const tokenList = (tokenRows ?? []) as Token[]
    setChains(chainList); chainsRef.current = chainList
    setTokens(tokenList); tokensRef.current = tokenList
    setTransactions(txData ?? [])
    setOwnedLotteryIds(new Set((ticketRows ?? []).map((t: { lottery_id: string }) => t.lottery_id)))

    // Eager multi-chain wallets: ensure the user holds a wallet on every SERVABLE chain
    // (idempotent, best-effort). Today only the active TRON network is servable, so existing
    // users get a no-op; when Ramin activates a chain it fills in on the next load.
    let ws = (walletRows ?? []) as Wallet[]
    const have = new Set(ws.map(w => w.network))
    const missing = chainList.filter(c => isServable(c, activeNetDb) && !have.has(c.code) && !deadNetworksRef.current.has(c.code))
    if (missing.length) {
      await Promise.all(missing.map(async c => {
        try {
          // A failure here means the chain is DB-active but the Go rail isn't serving it yet
          // (activation window). Mark it dead for the session so we stop hammering /api/wallet.
          const r = await fetch('/api/wallet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ network: c.code }) })
          if (!r.ok) deadNetworksRef.current.add(c.code)
        } catch { deadNetworksRef.current.add(c.code) }
      }))
      const { data: reload } = await supabase.from('wallets').select('deposit_address,network').eq('user_id', authUser.id).eq('is_active', true)
      ws = (reload ?? ws) as Wallet[]
    }
    setWallets(ws); walletsRef.current = ws
    // Default the chain pickers to the active-network wallet (falls back to the first held wallet);
    // never override a live user selection.
    const defaultNet = ws.find(w => w.network === activeNetDb)?.network ?? ws[0]?.network ?? activeNetDb ?? ''
    setDepositChain(prev => prev || defaultNet)
    setHeroChain(prev => prev || defaultNet)
    setTxChain(prev => prev || defaultNet)

    loadBalances(ws, chainList, tokenList)
    // Native deposits aren't always written to the `transactions` ledger, so read the active TRON
    // wallet's on-chain movements directly — these get merged into the activity feed below.
    const tronW = ws.find(w => w.network === activeNetDb) ?? ws.find(w => chainList.find(c => c.code === w.network)?.family === 'tron')
    if (tronW) fetch(`/api/trx-transactions?address=${tronW.deposit_address}`).then(r => r.json()).then(d => setNativeFeed(d.data ?? [])).catch(() => {})
    else setNativeFeed([])
    setLoading(false)
  }, [router, loadBalances])

  useEffect(() => { loadData() }, [loadData])

  // ── Realtime ─────────────────────────────────────────────────────────────
  // event:'*' — INSERT for a new tx, and crucially UPDATE for a status flip. A withdrawal (or deposit)
  // is created 'pending' and the reconciler later flips it pending → completed/failed; without the
  // UPDATE branch the "realtime" feed showed the new row but never its resolution, so a settled
  // withdrawal read as 'pending' forever until a full reload. (Needs REPLICA IDENTITY FULL on
  // transactions for the user_id filter to match on UPDATE — see the 20260719140000 migration.)
  const onTxEvent = useCallback((eventType: string, row: Transaction) => {
    if (eventType === 'UPDATE') {
      setTransactions(prev => prev.map(t => (t.id === row.id ? { ...t, ...row } : t)))
      return
    }
    // INSERT — a new tx (deposit / prize / purchase / withdrawal). Prepend it, then pull a FRESH
    // on-chain balance immediately (bypassing the cache) so a user waiting for e.g. a deposit to land
    // never sees a stale number. Refresh every chain wallet's balance (cheap — one per network) + the
    // TRON on-chain feed (native deposits).
    setTransactions(prev => [row, ...prev].slice(0, 50))
    const ws = walletsRef.current
    if (ws.length) {
      loadBalances(ws, chainsRef.current, tokensRef.current, true)
      const tronW = ws.find(w => chainsRef.current.find(c => c.code === w.network)?.family === 'tron')
      if (tronW) fetch(`/api/trx-transactions?address=${tronW.deposit_address}&refresh=1`).then(r => r.json()).then(d => setNativeFeed(d.data ?? [])).catch(() => {})
    }
  }, [loadBalances])

  // Through useRealtimeChannel: realtime closes the channel the moment the JWT expires, once an hour,
  // and a bare `.subscribe()` never hears it. This feed going quiet is worse than a stale list —
  // the fresh on-chain balance read is chained to the INSERT above, so a landed deposit showed
  // neither the row NOR the new balance until a manual reload.
  useRealtimeChannel<Transaction>('txs', !!authUserId, [
    {
      event: '*', table: 'transactions', filter: `user_id=eq.${authUserId}`,
      handler: p => onTxEvent(p.eventType, p.new),
    },
  ], loadData)

  useResyncOnVisible(!!authUserId, loadData)

  // tickets feed the Overview KPIs/claims too, so load on overview as well as the tickets tab
  useEffect(() => {
    if ((tab === 'overview' || tab === 'tickets') && !ticketsLoaded) loadTickets()
  }, [tab])
  // hosted lotteries: manage tab always, overview only for creators (waits for profile)
  useEffect(() => {
    const wantMine = tab === 'manage' || (tab === 'overview' && isCreator)
    if (wantMine && myLotteries.length === 0) loadMyLotteries()
  }, [tab, profile])
  useEffect(() => { loadLotteries() }, [])
  // Pro status for the Overview membership card
  useEffect(() => {
    fetch('/api/subscription').then(r => r.json()).then(d => { if (d && !d.error) setSubStatus(d) }).catch(() => {})
  }, [])

  const loadTickets = async () => {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const [{ data: tickets }, { data: claims }, { data: wins }, { data: purchases }, { data: sent }] = await Promise.all([
      // NOTE the `!lottery_tickets_transaction_id_fkey` hint: there are TWO FKs between lottery_tickets and
      // transactions (ticket.transaction_id → tx, and tx.ticket_id → ticket), so an unhinted `transactions(...)`
      // embed is AMBIGUOUS and PostgREST rejects the whole query → the tickets tab silently showed "No tickets".
      supabase.from('lottery_tickets').select('id,ticket_number,ticket_code,status,purchased_at,lottery_id,transaction_id,purchased_by,lotteries(id,title,status,ends_at,ticket_price,token,network,type,target_amount),transactions!lottery_tickets_transaction_id_fkey(tx_hash,amount,confirmed_at,currency,network)').eq('user_id', user.id).order('purchased_at', { ascending: false }),
      supabase.from('prize_claims').select('id,lottery_id,prize_amount,status,created_at,lotteries(title)').eq('user_id', user.id).eq('status', 'pending'),
      supabase.from('lottery_winners').select('lottery_id,ticket_id,place,prize_amount').eq('user_id', user.id),
      // 🩸 A GIFTED ticket's transaction belongs to whoever PAID, and `transactions_select_own` scopes it to
      // them — so the embed above comes back NULL rather than erroring, and the receipt would have been
      // built with no hash and no explorer link. This RPC is the scoped way back to those five fields (plus
      // the counterpart's username, which `users` own-row RLS also hides). Self-purchases get the same rows,
      // so the merge below has one code path, not two.
      supabase.rpc('my_ticket_purchases'),
      // Tickets bought FOR someone else. Readable because `tickets_select_own` is
      // `user_id = uid OR purchased_by = uid`; the transaction embed works here without help, since on a
      // gift the payment belongs to the caller — it is the RECIPIENT's side that needs the RPC, not this one.
      supabase.from('lottery_tickets')
        .select('id,ticket_number,ticket_code,status,purchased_at,lottery_id,transaction_id,user_id,lotteries(id,title,ends_at,ticket_price,type,target_amount),transactions!lottery_tickets_transaction_id_fkey(tx_hash,amount,confirmed_at,currency,network)')
        .eq('purchased_by', user.id)
        .order('purchased_at', { ascending: false }),
    ])
    const byTicket = new Map<string, Record<string, unknown>>(
      (purchases ?? []).map((p: Record<string, unknown>) => [String(p.ticket_id), p]))
    setMyTickets((tickets ?? []).map((t: Record<string, unknown>) => {
      const embedded = t.transactions ? (Array.isArray(t.transactions) ? t.transactions[0] : t.transactions) : null
      const p = byTicket.get(String(t.id))
      return {
        id: String(t.id),
        ticket_number: String(t.ticket_number),
        ticket_code: t.ticket_code != null ? String(t.ticket_code) : undefined,
        status: t.status != null ? String(t.status) : undefined,
        purchased_at: String(t.purchased_at),
        lottery: t.lotteries ? (Array.isArray(t.lotteries) ? t.lotteries[0] : t.lotteries) : null,
        // Prefer the embed when RLS let it through; fall back to the RPC for a gift.
        transaction: embedded ?? (p?.tx_hash
          ? { tx_hash: p.tx_hash, amount: p.amount, confirmed_at: p.confirmed_at, currency: p.currency, network: p.network }
          : null),
        gifted_by: t.purchased_by != null ? (p?.payer_username != null ? String(p.payer_username) : '') : null,
      }
    }) as unknown as UserTicketData[])
    // ── gifts sent: ONE ROW PER PAYMENT, not per ticket ──
    // A gift of three tickets is a single on-chain transfer at a single price. Listing it three times
    // would invent three purchases and show the amount three times over, so the batch collapses on its
    // transaction id — the same grouping the ticket receipt already uses. A ticket still 'reserved' was
    // never paid for and will be released, so it is not a gift yet and is left out entirely.
    const giftRows = (sent ?? []).filter((t: Record<string, unknown>) => t.status === 'active' || t.status === 'confirming')
    const giftGroups = new Map<string, SentGift>()
    for (const t of giftRows as Record<string, unknown>[]) {
      const tx = t.transactions ? (Array.isArray(t.transactions) ? t.transactions[0] : t.transactions) as Record<string, unknown> : null
      const lot = t.lotteries ? (Array.isArray(t.lotteries) ? t.lotteries[0] : t.lotteries) as Record<string, unknown> : null
      const p = byTicket.get(String(t.id))
      // Fall back to the ticket id so a batch whose transaction has not been written yet still appears
      // as its own row instead of every such batch merging under one empty key.
      const key = t.transaction_id != null ? `tx:${String(t.transaction_id)}` : `tk:${String(t.id)}`
      const existing = giftGroups.get(key)
      if (existing) {
        if (t.ticket_code != null) existing.ticketCodes.push(String(t.ticket_code))
        if (t.status === 'confirming') existing.pending = true
        continue
      }
      giftGroups.set(key, {
        key,
        txId: t.transaction_id != null ? String(t.transaction_id) : null,
        txHash: tx?.tx_hash != null ? String(tx.tx_hash) : null,
        network: tx?.network != null ? String(tx.network) : null,
        // The tx amount is the batch TOTAL in native smallest units, so it is read once per group and
        // never summed across the tickets it already covers.
        amountNative: tx?.amount != null ? Number(tx.amount) / 1_000_000 : 0,
        symbol: tx?.currency != null ? String(tx.currency) : PLATFORM_NATIVE_SYMBOL,
        purchasedAt: String(t.purchased_at),
        pending: t.status === 'confirming',
        ticketCodes: t.ticket_code != null ? [String(t.ticket_code)] : [],
        recipient: {
          id: t.user_id != null ? String(t.user_id) : null,
          username: p?.owner_username != null ? String(p.owner_username) : null,
          displayName: p?.owner_display_name != null ? String(p.owner_display_name) : null,
          avatarUrl: p?.owner_avatar_url != null ? String(p.owner_avatar_url) : null,
        },
        lottery: lot ? {
          id: String(lot.id),
          title: String(lot.title),
          ticketPriceUsd: Number(lot.ticket_price ?? 0) / 1_000_000,
          endsAt: lot.ends_at != null ? String(lot.ends_at) : null,
          type: lot.type != null ? String(lot.type) : null,
          targetNative: lot.target_amount != null ? Number(lot.target_amount) / 1_000_000 : undefined,
        } : null,
      })
    }
    setMyGifts([...giftGroups.values()])
    setPendingClaims((claims ?? []).map((c: Record<string, unknown>) => ({ id: String(c.id), lottery_id: String(c.lottery_id), prize_amount: Number(c.prize_amount), status: String(c.status), created_at: String(c.created_at), lottery: c.lotteries ? (Array.isArray(c.lotteries) ? c.lotteries[0] : c.lotteries) : { title: '' } })) as unknown as PrizeClaimData[])
    setMyWins(Object.fromEntries((wins ?? []).map((w: Record<string, unknown>) => [String(w.lottery_id), { place: Number(w.place), prize_amount: Number(w.prize_amount), ticket_id: w.ticket_id != null ? String(w.ticket_id) : null }])))
    setTicketsLoaded(true)
  }
  const loadLotteries = async () => {
    // Browse all public lotteries (active + closed) via service-role API so we get
    // creator usernames (users RLS is own-row only). Status filter narrows client-side.
    try {
      const res = await fetch('/api/lotteries')
      const data = await res.json()
      setActiveLotteries(data.lotteries ?? [])
    } catch { setActiveLotteries([]) }
  }
  const loadMyLotteries = async () => {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data } = await supabase.from('lotteries').select('id,title,description,status,type,ticket_price,tickets_sold,ends_at,total_collected,target_amount,cover_image,share_code').eq('creator_id', user.id).order('created_at', { ascending: false })
    setMyLotteries(data ?? [])
    setMyLotteriesLoaded(true)
  }
  const handleCreateWallet = async () => {
    setCreating(true)
    try { const res = await fetch('/api/wallet', { method: 'POST' }); const data = await res.json(); if (!res.ok) throw new Error(data.error); await loadData() } catch { } finally { setCreating(false) }
  }
  const handleClaim = async (claimId: string) => {
    setClaimingId(claimId)
    try { const res = await fetch('/api/claim-prize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claim_id: claimId }) }); const data = await res.json(); if (!res.ok) throw new Error(data.error || t('claim.failed')); alert(t('claim.success', { hash: data.tx_hash?.slice(0, 12) ?? '' })); loadTickets(); loadData() } catch (e: unknown) { alert(`❌ ${(e as Error).message}`) } finally { setClaimingId(null) }
  }
  // withdraw wizard finished → show the receipt and refresh balances/activity
  const handleWithdrawResult = (r: ReceiptData) => {
    setReceipt(r)
    if (r.status === 'success') loadData()
  }
  // build a receipt from a USDT/DB transaction row (clicking the activity feed)
  const txToReceipt = (tx: Transaction): ReceiptData => {
    const m = txMeta(tx.type)
    return {
      status: tx.status === 'completed' ? 'success' : tx.status === 'failed' ? 'failed' : 'pending',
      title: m.label, asset: tx.currency || 'TRX', amount: tx.amount / 1_000_000,
      direction: m.positive ? 'in' : 'out', from: tx.from_address ?? null, to: tx.to_address ?? null,
      txHash: tx.tx_hash || null, networkCode: networkFromDbValue(tx.network), date: tx.created_at,
    }
  }
  // open the shared 3-step buy popup for a card (owners / already-holders can't buy — the button is disabled)
  const openBuy = (l: ActiveLottery) => {
    if (authUserId === l.creator_id) return   // only the creator is blocked; anyone else may buy as many tickets as they like
    setBuyModal(l)
  }
  // ── Multi-chain derived wallet/balance values ──────────────────────────────
  // primary = the active-network (TRON) wallet: drives the gas row + withdraw (TRON-only for v1).
  const primaryWallet = wallets.find(w => w.network === activeNet) ?? wallets[0] ?? null
  const primaryBalance = primaryWallet ? balances[primaryWallet.network] : undefined
  const depositWallet = wallets.find(w => w.network === depositChain) ?? null
  const depositMeta = chains.find(c => c.code === depositChain) ?? null
  const depositTokens = settlementTokens(tokens, depositChain)
  const depositTokenLabel = depositTokens.map(t => t.symbol).join(' / ') || depositMeta?.native_symbol || ''
  // The wallet dropdowns (hero, deposit, Transactions) offer ONLY the chains the user actually holds a
  // wallet on — which are exactly the networks the admin has activated. A user who minted a wallet
  // BEFORE a chain was turned off still holds that wallet row, so filter to chains that are currently
  // servable (admin-active), plus any chain the user still has a balance on (never hide funds).
  const visibleWallets = wallets.filter(w => {
    const c = chains.find(cc => cc.code === w.network)
    return (c ? isServable(c, activeNet) : false) || (balances[w.network]?.native ?? 0) > 0
  })
  const walletChainOptions = visibleWallets
    .map(w => chains.find(c => c.code === w.network))
    .filter((c): c is Chain => !!c)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(c => ({ code: c.code, label: c.display_name, icon: chainIcon(c.code) }))
  // Unified activity = the DB ledger + on-chain native movements the ledger lacks (mostly deposits —
  // native deposits aren't always written to `transactions`). Deduped by tx_hash so a withdrawal /
  // ticket purchase already in the ledger isn't shown twice, then sorted newest-first.
  const activeTronCode = activeNet ?? 'tron_nile'
  const dbHashes = new Set(transactions.map(t => t.tx_hash).filter(Boolean))
  const nativeAsTx: Transaction[] = nativeFeed
    .filter(f => f.tx_hash && !dbHashes.has(f.tx_hash))
    .map(f => ({
      id: `chain-${f.tx_hash}`,
      type: f.type === 'in' ? 'deposit' : 'withdrawal',
      status: 'completed',
      amount: f.amount_sun,
      currency: 'TRX',
      tx_hash: f.tx_hash,
      note: '',
      created_at: new Date(f.timestamp).toISOString(),
      from_address: f.from,
      to_address: f.to,
      network: activeTronCode,
    }))
  const allTransactions = [...transactions, ...nativeAsTx]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  // Per-network slice of the unified feed for the Transactions card.
  const txByNetwork = allTransactions.filter(tx => tx.network === txChain)
  // native-coin-only: the "balance" is the native coin. The aggregate view sums native across held wallets
  // (only meaningful within one chain today — TRON is the sole active network; a true cross-chain total in
  // one unit isn't possible once ETH/SOL/etc. hold different native coins).
  const balancesLoaded = Object.keys(balances).length > 0
  const totalStable = Object.values(balances).reduce((s, b) => s + b.native, 0)
  // The active network's native coin — used to label aggregate/native amounts (balances, prizes, collected)
  // that aren't tied to one specific lottery's chain. TRON-only today → 'TRX'.
  const activeNativeSymbol = chains.find(c => c.code === activeNet)?.native_symbol ?? primaryBalance?.nativeSymbol ?? 'TRX'
  // Hero card derived view: 'all' → aggregate across held wallets; else the selected chain's native balance.
  const heroBalance = heroChain === 'all' ? null : (balances[heroChain] ?? null)
  const heroChainMeta = heroChain === 'all' ? null : (chains.find(c => c.code === heroChain) ?? null)
  const heroAmount = heroChain === 'all' ? totalStable : (heroBalance?.native ?? 0)
  const heroTokenSymbol = heroChain === 'all'
    ? (primaryBalance?.nativeSymbol ?? 'TRX')
    : (heroBalance?.nativeSymbol ?? heroChainMeta?.native_symbol ?? 'TRX')
  // Marketplace M0. Only shown when something is ACTUALLY on hold, which for almost every user is
  // never — a permanent "0 on hold" line would be noise. The aggregate view has no held figure
  // because holds are per-network and summing across chains that hold different coins is meaningless.
  const heroHeld = heroChain === 'all' ? null : heroBalance?.held ?? null
  const heroAvailable = heroChain === 'all' ? null : heroBalance?.available ?? null
  const showHeld = heroHeld !== null && heroHeld > 0 && heroAvailable !== null
  // Address / withdraw target follow the selected chain (aggregate uses the active wallet).
  const heroGasBalance = heroChain === 'all' ? primaryBalance : heroBalance
  const heroGasWallet = heroChain === 'all' ? primaryWallet : (wallets.find(w => w.network === heroChain) ?? null)
  const heroGasSymbol = heroGasBalance?.nativeSymbol ?? heroChainMeta?.native_symbol ?? primaryBalance?.nativeSymbol ?? 'TRX'
  // Low-balance nudge (the native coin is also the gas). The threshold (10) is TRON-scaled; don't
  // false-alarm on ETH/SOL/POL/BNB magnitudes.
  const heroLowGas = heroGasSymbol === 'TRX' && !!heroGasBalance && heroGasBalance.native < 10
  // Withdraw runs on the platform's active (single) network; offer it on that wallet.
  const canWithdraw = !!heroGasWallet && heroGasWallet.network === activeNet

  const copyAddress = (addr?: string) => { const a = addr ?? primaryWallet?.deposit_address; if (!a) return; navigator.clipboard.writeText(a); setCopied(true); setTimeout(() => setCopied(false), 2000) }

  const fmt = (sun: number) => sun === 0 ? '0.00' : (sun / 1_000_000).toFixed(2)
  const shortHash = (h: string) => h ? `${h.slice(0, 8)}...${h.slice(-6)}` : '—'
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  // One activity row — shared by the all-networks Activity card and the per-network Transactions card.
  const renderTxRow = (tx: Transaction, i: number, arr: Transaction[]) => {
    const m = txMeta(tx.type)
    const amtColor = m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
    return (
      <div key={tx.id} onClick={() => setReceipt(txToReceipt(tx))}
        className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
        style={{ borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none', cursor: 'pointer' }}>
        <TxIcon type={tx.type} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{m.label}</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded-md" style={{ background: tx.status === 'completed' ? 'rgba(46,107,80,0.12)' : 'rgba(199,146,38,0.14)', color: tx.status === 'completed' ? 'var(--success)' : 'var(--gold)' }}>{txStatusLabel(tx.status)}</span>
          </div>
          <p className="text-[11px] mt-0.5 font-mono truncate" style={{ color: 'var(--text-secondary)' }}>{tx.tx_hash ? shortHash(tx.tx_hash) : (tx.note || '—')}</p>
          <p className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>{fmtDate(tx.created_at)}</p>
        </div>
        <div className="text-right flex-shrink-0">
          <p className="text-sm font-bold tabular-nums" style={{ color: amtColor }}>{m.positive ? '+' : '-'}{(tx.amount / 1_000_000).toFixed(m.neutral ? 4 : 2)}</p>
          <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{tx.currency || 'TRX'}</p>
        </div>
      </div>
    )
  }
  const isCreator = profile?.role === 'creator' || profile?.role === 'admin'
  const filteredActive = filterLotteries(activeLotteries, lotteryFilters)
  const filteredMine = filterLotteries(myLotteries, manageFilters)

  // ── browse grid: progressive reveal (infinite scroll) ──
  // The data is already in memory (fetched from /api/lotteries), so this is purely a RENDER-cost cap:
  // a large public grid no longer mounts up to 60 heavy cards on first paint — it starts with one batch
  // and reveals the next as a sentinel below the grid nears the viewport. Cheap, and it converges.
  const [browseVisible, setBrowseVisible] = useState(BROWSE_BATCH)
  const browseSentinel = useRef<HTMLDivElement | null>(null)
  // Any filter/search change re-slices from the top so the user isn't left deep in a stale list.
  useEffect(() => { setBrowseVisible(BROWSE_BATCH) }, [lotteryFilters])
  useEffect(() => {
    const el = browseSentinel.current
    if (!el) return
    // No IntersectionObserver (ancient browser) → reveal everything rather than trap the user at one batch.
    if (typeof IntersectionObserver === 'undefined') { setBrowseVisible(filteredActive.length); return }
    const io = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) setBrowseVisible((v) => v + BROWSE_BATCH) },
      { rootMargin: '600px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [browseVisible, filteredActive.length])

  // ── ticket summary derived state ──
  const isLive = (s?: string) => s === 'active' || s === 'drawing'
  const liveCount = myTickets.filter(t => isLive(t.lottery?.status)).length
  const spentSun = myTickets.reduce((s, t) => s + (t.lottery?.ticket_price ?? 0), 0)
  const winEntries = Object.values(myWins)
  const wonCount = winEntries.length
  const wonSun = winEntries.reduce((s, w) => s + w.prize_amount, 0)
  const ticketQuery = ticketSearch.trim().toLowerCase().replace(/\s+/g, '')
  const filteredTickets = myTickets.filter(t => {
    const passFilter = ticketFilter === 'all' ? true : ticketFilter === 'active' ? isLive(t.lottery?.status) : !isLive(t.lottery?.status)
    if (!passFilter) return false
    if (!ticketQuery) return true
    return (t.ticket_code ?? '').includes(ticketQuery)
      || String(t.ticket_number).includes(ticketQuery)
      || (t.transaction?.tx_hash ?? '').toLowerCase().includes(ticketQuery)
  })
  // Phase 3: paginate My Tickets at 20/page (page auto-clamps + resets to 1 on filter/search change).
  const TICKETS_PER_PAGE = 20
  const ticketPageCount = Math.max(1, Math.ceil(filteredTickets.length / TICKETS_PER_PAGE))
  const safeTicketPage = Math.min(ticketPage, ticketPageCount)
  const pagedTickets = filteredTickets.slice((safeTicketPage - 1) * TICKETS_PER_PAGE, safeTicketPage * TICKETS_PER_PAGE)

  // Every lottery this member has bought into — for THEMSELVES or for someone else — which is exactly
  // what the gifts filter promises. A Map keyed by id dedupes across the two sources, and the union is
  // what makes "filter by lottery" answer the question that was actually asked.
  const giftLotteryOptions: GiftLotteryOption[] = (() => {
    const m = new Map<string, string>()
    // NB `tk`/`g`, not `t` — `t` is the translation function in this scope, and shadowing it here made
    // the fallback below call a ticket.
    for (const tk of myTickets) if (tk.lottery?.id) m.set(tk.lottery.id, tk.lottery.title || t('lotteryFallback'))
    for (const g of myGifts) if (g.lottery?.id) m.set(g.lottery.id, g.lottery.title || t('lotteryFallback'))
    return [...m.entries()].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title))
  })()

  // The payer's own receipt for a gift. Built from the grouped row rather than from one ticket, because
  // the group already holds every code the single payment bought.
  const openGiftReceipt = (g: SentGift) => {
    const count = Math.max(g.ticketCodes.length, 1)
    const priceUsd = g.lottery?.ticketPriceUsd ?? 0
    setTicketReceipt({
      status: g.txHash && !g.pending ? 'success' : 'pending',
      lotteryTitle: g.lottery?.title ?? '',
      ticketCodes: g.ticketCodes,
      coinAmount: g.amountNative,
      coinSymbol: g.symbol,
      priceUsd,
      totalUsd: priceUsd * count,
      drawAt: g.lottery?.endsAt ?? null,
      purchasedAt: g.purchasedAt,
      txHash: g.txHash,
      networkCode: networkFromDbValue(g.network),
      lotteryType: g.lottery?.type ?? undefined,
      targetNative: g.lottery?.targetNative,
      giftedTo: g.recipient.username,
    })
  }

  // Open the ticket receipt (PDF / QR / share). Tickets bought together share one on-chain payment, so
  // group by tx hash → the receipt lists every number from that purchase with the total coin paid.
  const openTicketReceipt = (tk: UserTicketData) => {
    const hash = tk.transaction?.tx_hash || null
    const batch = hash ? myTickets.filter(x => x.transaction?.tx_hash === hash) : [tk]
    const codes = batch.map(x => x.ticket_code).filter(Boolean) as string[]
    const tx = tk.transaction
    const priceUsd = (tk.lottery?.ticket_price ?? 0) / 1_000_000
    const coinAmount = tx?.amount != null ? tx.amount / 1_000_000 : priceUsd
    setTicketReceipt({
      // a confirming ticket has a hash but hasn't settled — show it PENDING, not CONFIRMED
      status: hash && tk.status !== 'confirming' ? 'success' : 'pending',
      lotteryTitle: tk.lottery?.title ?? '',
      ticketCodes: codes.length ? codes : (tk.ticket_code ? [tk.ticket_code] : []),
      coinAmount,
      coinSymbol: tk.lottery?.token || tx?.currency || 'TRX',
      priceUsd,
      totalUsd: priceUsd * (codes.length || 1),
      drawAt: tk.lottery?.ends_at ?? null,
      purchasedAt: tx?.confirmed_at ?? tk.purchased_at,
      txHash: hash,
      networkCode: networkFromDbValue(tx?.network ?? tk.lottery?.network ?? null),
      lotteryType: tk.lottery?.type ?? undefined,
      targetNative: tk.lottery?.target_amount != null ? tk.lottery.target_amount / 1_000_000 : undefined,
      // This tab lists tickets the viewer OWNS, so a gift here is always one they received.
      giftedBy: tk.gifted_by || null,
    })
  }

  // ── shared "Buy ticket" footer for lottery cards (Browse + Overview · Discover) ──
  // Opens the SAME 3-step <BuyTicketModal> the detail page uses (reserve → pay → on-chain receipt).
  const buyFooter = (l: ActiveLottery) => {
    if (l.status !== 'active') return undefined
    // Multi-ticket policy: owning a ticket no longer blocks buying more — every active card stays
    // purchasable. Only the creator can't buy into their own lottery.
    const isOwn = authUserId === l.creator_id
    return (
      <button onClick={e => { e.stopPropagation(); openBuy(l) }}
        disabled={isOwn}
        className="w-full py-2.5 rounded-xl text-sm font-semibold"
        style={{ background: isOwn ? 'rgba(106,101,88,0.1)' : 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: isOwn ? 'var(--text-secondary)' : '#fff', border: isOwn ? '1px solid var(--border)' : 'none', cursor: isOwn ? 'not-allowed' : 'pointer' }}>
        {isOwn ? t('buy.yourLottery') : t('buy.buyTicket', { price: fmt(l.ticket_price) })}
      </button>
    )
  }

  // ── Overview derived data ──
  const overviewTier = tierFor(profile?.points ?? 0)
  const recentTx = transactions.slice(0, 5)
  const liveEntries = myTickets.filter(t => isLive(t.lottery?.status)).slice(0, 3)
  const myActiveLots = myLotteries.filter(l => l.status === 'active')
  const hostedSnapshot = (myActiveLots.length ? myActiveLots : myLotteries).slice(0, 3)
  const discover = activeLotteries.filter(l => l.status === 'active' && l.creator_id !== authUserId && !ownedLotteryIds.has(l.id)).slice(0, 3)
  const claimsTotalSun = pendingClaims.reduce((s, c) => s + c.prize_amount, 0)
  const subUsed = subStatus?.lottery_count_this_month ?? 0
  const subLimit = subStatus?.lottery_limit ?? 5
  const subUsagePct = Math.min(100, Math.round((subUsed / (subLimit || 5)) * 100))
  const quickActions = [
    ...(isCreator ? [{ icon: 'plus.png', label: t('quickActions.create'), go: () => router.push('/create') }] : []),
    { icon: 'voting.png', label: t('quickActions.browse'), go: () => setTab('lotteries') },
    { icon: 'wallet.png', label: t('quickActions.deposit'), go: () => setTab('wallet') },
    { icon: 'users.png', label: t('quickActions.invite'), go: () => setTab('account') },
  ].slice(0, 4)

  // Same loader the route's loading.tsx shows, in the same slot: the clover keeps spinning across the
  // hand-off from "next route streaming in" to "this page fetching its data".
  if (loading) return <PageLoader />


  return (
    <div className="min-h-screen pb-24" style={{ background: 'var(--bg-primary)' }}>

      {/* ── Header ── */}
      <div className="sticky top-0 z-30 px-4 py-3 flex items-center justify-between"
        style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => setTab('account')} className="flex items-center gap-3" style={{ cursor: 'pointer' }} title={t('viewAccount')}>
          <Avatar src={profile?.avatar_url} name={profile?.display_name || profile?.username} size={40} ring />
          <div className="text-left">
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('welcomeBack')}</p>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold">{profile?.display_name || profile?.username}</h1>
              {subStatus?.is_pro && <ProBadge size={16} />}
              {isCreator && <CreatorBadge size={17} title={t('creator')} />}
            </div>
          </div>
        </button>

      </div>

      {/* Content */}
      <div className="px-4 pt-4">

        {tab === 'overview' && (
          <div className="max-w-6xl mx-auto space-y-5">

            {/* ── action required: prize claim ── */}
            {pendingClaims.length > 0 && (
              <button onClick={() => setTab('tickets')}
                className="w-full rounded-2xl p-4 flex items-center gap-3 text-left transition-transform hover:-translate-y-0.5"
                style={{ background: 'linear-gradient(135deg,rgba(199,146,38,0.14),rgba(232,197,120,0.05))', border: '1px solid rgba(199,146,38,0.4)', cursor: 'pointer' }}>
                <span className="relative flex h-2.5 w-2.5 flex-shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-60" style={{ background: 'var(--gold)' }} />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5" style={{ background: 'var(--gold)' }} />
                </span>
                <span className="text-2xl flex-shrink-0">🏆</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold" style={{ color: '#9A6F12' }}>{t('claims.ready', { count: pendingClaims.length })}</p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('claims.waiting', { amount: fmt(claimsTotalSun), symbol: activeNativeSymbol })}</p>
                </div>
                <span className="text-sm font-bold flex-shrink-0" style={{ color: 'var(--gold)' }}>{t('claims.claim')}</span>
              </button>
            )}

            {/* ── KPI row ── */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {[
                { label: t('kpi.balance'), value: balancesLoaded ? totalStable.toFixed(2) : '—', sub: t('kpi.balanceSub', { symbol: primaryBalance?.nativeSymbol ?? 'TRX' }), icon: 'tron.png', lottie: '', tint: 'rgba(46,107,80,0.1)', gold: false, go: () => setTab('wallet') },
                { label: t('kpi.inPlay'), value: String(liveCount), sub: liveCount === 1 ? t('kpi.inPlayOne') : t('kpi.inPlayOther'), icon: 'ticket.png', lottie: '/lottie/buy_ticket.json', tint: 'rgba(46,107,80,0.1)', gold: false, go: () => setTab('tickets') },
                { label: t('kpi.totalWon'), value: fmt(wonSun), sub: t('kpi.totalWonSub', { count: wonCount, symbol: activeNativeSymbol }), icon: 'trophy.png', lottie: '/lottie/premium1.json', tint: 'rgba(199,146,38,0.12)', gold: true, go: () => setTab('tickets') },
                { label: t('kpi.points'), value: String(profile?.points ?? 0), sub: overviewTier.cur.name, icon: 'gem.png', lottie: '/lottie/Star.json', tint: 'rgba(199,146,38,0.12)', gold: false, go: () => setTab('account') },
              ].map(k => (
                <button key={k.label} onClick={k.go}
                  className="rounded-2xl p-4 text-left transition-transform hover:-translate-y-0.5"
                  style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                  <div className="flex items-center gap-2 mb-2.5">
                    <span className="inline-flex items-center justify-center rounded-xl flex-shrink-0" style={{ width: 34, height: 34, background: k.lottie ? 'transparent' : k.tint }}>
                      {k.lottie ? (
                        <LottieIcon src={k.lottie} loop style={{ width: 28, height: 28 }} />
                      ) : (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/icons/${k.icon}`} alt="" width={18} height={18} style={{ display: 'block' }} />
                        </>
                      )}
                    </span>
                    <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)', letterSpacing: '0.06em' }}>{k.label}</span>
                  </div>
                  <p className="text-2xl font-bold tabular-nums leading-none" style={{ color: k.gold ? 'var(--gold)' : 'var(--text-primary)' }}>{k.value}</p>
                  <p className="text-[11px] mt-1.5" style={{ color: 'var(--text-secondary)' }}>{k.sub}</p>
                </button>
              ))}
            </div>

            {/* ── main grid ── */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">

              {/* ── LEFT ── */}
              <div className="lg:col-span-8 space-y-5">

                {/* recent activity */}
                <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between px-5 py-3.5" style={{ borderBottom: '1px solid var(--border)' }}>
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('sections.recentActivity')}</p>
                    <button onClick={() => setTab('wallet')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>{t('sections.viewAll')}</button>
                  </div>
                  {recentTx.length === 0 ? (
                    <div className="px-5 py-10 text-center">
                      <LottieIcon src="/lottie/no_transactions.json" style={{ width: 128, height: 128, margin: '0 auto 4px' }} />
                      <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>{t('sections.noActivity')}</p>
                      <button onClick={() => setTab('wallet')} className="text-xs font-semibold px-4 py-2 rounded-lg" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.2)', cursor: 'pointer' }}>{t('sections.depositToStart')}</button>
                    </div>
                  ) : recentTx.map((tx, i) => {
                    const m = txMeta(tx.type)
                    const amtColor = m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
                    return (
                      <div key={tx.id} onClick={() => setReceipt(txToReceipt(tx))}
                        className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer' }}>
                        <TxIcon type={tx.type} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium">{m.label}</p>
                          <p className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>{fmtDate(tx.created_at)}</p>
                        </div>
                        <p className="text-sm font-bold tabular-nums flex-shrink-0" style={{ color: amtColor }}>{m.positive ? '+' : '-'}{(tx.amount / 1_000_000).toFixed(m.neutral ? 4 : 2)}</p>
                      </div>
                    )
                  })}
                </div>

                {/* live entries */}
                {liveEntries.length > 0 && (
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between px-5 py-3.5" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('sections.liveEntries')}</p>
                      <button onClick={() => setTab('tickets')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>{t('sections.allTickets')}</button>
                    </div>
                    {liveEntries.map((tk, i) => (
                      <div key={tk.id} onClick={() => router.push(`/lottery/${tk.lottery?.id}`)}
                        className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer' }}>
                        <LottieIcon src="/lottie/ticket2.json" style={{ width: 40, height: 40, flexShrink: 0 }} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{tk.lottery?.title ?? t('lotteryFallback')}</p>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('ticketLabel', { number: tk.ticket_number })}</p>
                        </div>
                        {tk.status === 'confirming'
                          ? <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold flex-shrink-0" style={{ background: 'rgba(199,146,38,0.14)', color: '#C79226' }}>{t('tickets.confirming')}</span>
                          : tk.lottery?.ends_at && <Countdown endsAt={tk.lottery.ends_at} />}
                      </div>
                    ))}
                  </div>
                )}

                {/* my lotteries (creators) */}
                {isCreator && (
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between px-5 py-3.5" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('sections.myLotteries')}</p>
                      <button onClick={() => setTab('manage')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>{t('sections.manage')}</button>
                    </div>
                    {!myLotteriesLoaded ? (
                      <div className="px-5 py-4 space-y-3">
                        {[0, 1].map(i => (
                          <div key={i} className="animate-pulse space-y-2">
                            <div className="h-3 rounded w-1/2" style={{ background: 'var(--bg-input)' }} />
                            <div className="h-2.5 rounded w-1/3" style={{ background: 'var(--bg-input)' }} />
                          </div>
                        ))}
                      </div>
                    ) : hostedSnapshot.length === 0 ? (
                      <div className="px-5 py-8 text-center">
                        <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>{t('sections.noHosted')}</p>
                        <button onClick={() => router.push('/create')} className="text-xs font-semibold px-4 py-2 rounded-lg" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('sections.createFirst')}</button>
                      </div>
                    ) : hostedSnapshot.map((l, i) => {
                      const sty = statusStyle(l.status)
                      return (
                        <div key={l.id} onClick={() => router.push(`/lottery/${l.id}`)}
                          className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                          style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer' }}>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              <p className="text-sm font-medium truncate">{l.title}</p>
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md flex-shrink-0" style={{ background: sty.bg, color: sty.color }}>{sty.label}</span>
                            </div>
                            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('sections.soldCollected', { sold: l.tickets_sold, amount: fmt(l.total_collected), symbol: activeNativeSymbol })}</p>
                          </div>
                          {l.status === 'active' && l.ends_at ? <Countdown endsAt={l.ends_at} /> : <span style={{ color: 'var(--text-secondary)', opacity: 0.4 }}>→</span>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* ── RIGHT ── */}
              <div className="lg:col-span-4 space-y-5">

                {/* monthly lottery usage (creators only) */}
                {isCreator && (
                  <div className="rounded-2xl p-5" style={{ background: 'linear-gradient(160deg,#FFFDF7,#FBF2D9)', border: '1px solid rgba(199,146,38,0.35)' }}>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('membership.title')}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ background: 'rgba(106,101,88,0.12)', color: 'var(--text-secondary)' }}>{subStatus?.lottery_limit == null ? t('membership.pro') : t('membership.free')}</span>
                    </div>
                    {subStatus?.lottery_limit == null ? (
                      <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{t('membership.unlimited')}</p>
                    ) : (
                      <>
                        <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>{t('membership.used', { used: subUsed, limit: subLimit || 5 })}</p>
                        <div className="h-2 rounded-full overflow-hidden" style={{ background: 'rgba(199,146,38,0.14)' }}>
                          <div className="h-full rounded-full" style={{ width: `${subUsagePct}%`, background: 'linear-gradient(90deg,#C79226,#E8C578)', transition: 'width .6s ease' }} />
                        </div>
                      </>
                    )}
                    <a href="/creator/plans" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold" style={{ color: '#9a6b1a' }}>
                      {t('membership.viewPlans')}
                    </a>
                  </div>
                )}

                {/* loyalty */}
                <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <LottieIcon src="/lottie/rewards.json" style={{ width: 26, height: 26 }} />
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('loyalty.title')}</span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold" style={{ background: `${overviewTier.cur.color}1f`, color: overviewTier.cur.color, border: `1px solid ${overviewTier.cur.color}44` }}>{overviewTier.cur.name}</span>
                  </div>
                  <div className="flex items-baseline gap-2 mb-3">
                    <span className="text-3xl font-bold tabular-nums" style={{ color: 'var(--accent)' }}>{profile?.points ?? 0}</span>
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('loyalty.points')}</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden mb-1.5" style={{ background: 'var(--bg-input)' }}>
                    <div className="h-full rounded-full" style={{ width: `${overviewTier.pct}%`, background: `linear-gradient(90deg,${overviewTier.cur.color},#C79226)`, transition: 'width .6s ease' }} />
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {overviewTier.next ? t.rich('loyalty.toNext', { count: overviewTier.toNext, tier: overviewTier.next.name, b: (c) => <b style={{ color: 'var(--gold)' }}>{c}</b> }) : t('loyalty.topTier')}
                  </p>
                </div>

                {/* quick actions */}
                <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <span className="text-xs font-semibold block mb-3" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('quickActions.title')}</span>
                  <div className="grid grid-cols-2 gap-2.5">
                    {quickActions.map(a => (
                      <button key={a.label} onClick={a.go}
                        className="flex flex-col items-center gap-1.5 py-3.5 rounded-xl transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ background: 'rgba(28,63,42,0.04)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/icons/${a.icon}`} alt="" width={20} height={20} style={{ display: 'block', opacity: 0.85 }} />
                        <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{a.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* ── discover lotteries ── */}
            {discover.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-3 px-1">
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('sections.discover')}</p>
                  <button onClick={() => setTab('lotteries')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>{t('sections.browseAll')}</button>
                </div>
                <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                  {discover.map(l => (
                    <LotteryCard key={l.id} id={l.id} title={l.title} description={l.description} status={l.status} type={l.type}
                      ticketPrice={l.ticket_price} ticketsSold={l.tickets_sold} totalCollected={l.total_collected} targetAmount={l.target_amount} endsAt={l.ends_at}
                      coverImage={l.cover_image} onClick={() => router.push(`/lottery/${l.id}`)} footer={buyFooter(l)} />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'wallet' && (
          <div className="max-w-5xl mx-auto space-y-5">

            {/* ══ Hero balance ══ */}
            <div className="rounded-3xl p-6 relative overflow-hidden"
              style={{ background: 'linear-gradient(135deg,#1C3F2A 0%,#22513A 55%,#2E6B50 100%)', boxShadow: '0 20px 55px -24px rgba(0,0,0,0.55)' }}>
              <div className="absolute pointer-events-none" aria-hidden
                style={{ top: 0, right: 0, width: 280, height: 280, background: 'radial-gradient(circle, rgba(232,197,120,0.18) 0%, transparent 68%)', transform: 'translate(28%,-32%)' }} />
              <div className="relative">
                <div className="flex items-center justify-between mb-5">
                  <div className="flex items-center gap-2.5">
                    <LottieIcon src="/lottie/wallet_glass.json" style={{ width: 44, height: 44, flexShrink: 0 }} />
                    <div>
                      <p className="text-xs font-semibold" style={{ color: 'rgba(255,255,255,0.6)', letterSpacing: '0.14em' }}>{t('wallet.totalBalance')}</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#7ee0a8' }} />
                        <span className="text-[11px]" style={{ color: 'rgba(255,255,255,0.55)' }}>{t('wallet.liveOnChain')}</span>
                      </div>
                    </div>
                  </div>
                  {visibleWallets.length > 1 ? (
                    <ChainSelect dark value={heroChain} options={walletChainOptions} onChange={setHeroChain} ariaLabel={t('wallet.totalBalance')} />
                  ) : (
                    <span className="text-[11px] px-2.5 py-1 rounded-full font-medium flex-shrink-0" style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.16)', color: '#fff' }}>
                      {primaryBalance?.nativeSymbol ?? 'TRX'}
                    </span>
                  )}
                </div>

                <div className="flex items-end gap-2 mb-1">
                  <div style={{ marginBottom: 7 }}><CoinBadge symbol={heroTokenSymbol} code={heroChain} size={30} /></div>
                  <span className="font-bold tabular-nums leading-none" style={{ fontSize: 46, color: '#fff' }}>{balancesLoaded ? heroAmount.toFixed(2) : '—'}</span>
                  <span className="text-base font-medium mb-1.5" style={{ color: 'rgba(255,255,255,0.6)' }}>{heroTokenSymbol}</span>
                </div>
                {/* The big number is what the CHAIN holds, so when part of it is committed elsewhere
                    the old flat "available" label was simply untrue. With a hold, the line names both
                    figures and says where the difference went; with none, the two are equal and it
                    reads exactly as before. */}
                {showHeld ? (
                  <p className="text-xs" style={{ color: 'rgba(255,255,255,0.62)' }}>
                    <span style={{ color: '#fff', fontWeight: 600 }}>{heroAvailable!.toFixed(2)} {heroTokenSymbol}</span>
                    {' '}{t('wallet.availableToSpend')}
                    <span style={{ color: 'rgba(255,255,255,0.4)' }}>{' · '}</span>
                    {t('wallet.onHold', { amount: heroHeld!.toFixed(2), symbol: heroTokenSymbol })}
                  </p>
                ) : (
                  <p className="text-xs" style={{ color: 'rgba(255,255,255,0.5)' }}>{t('wallet.available')}</p>
                )}

                <div className="h-px my-5" style={{ background: 'rgba(255,255,255,0.12)' }} />

                {primaryWallet ? (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex items-center justify-center rounded-xl flex-shrink-0" style={{ width: 38, height: 38, background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.14)' }}>
                        <CoinBadge symbol={heroGasSymbol} code={heroGasWallet?.network} size={22} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold font-mono truncate" style={{ color: '#fff', maxWidth: 200 }}>
                          {shortHash(heroGasWallet?.deposit_address ?? '')}
                        </p>
                        <p className="text-[11px]" style={{ color: heroLowGas ? '#ffc2b8' : 'rgba(255,255,255,0.5)' }}>
                          {heroLowGas ? t('wallet.lowGas') : t('wallet.liveOnChain')}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button onClick={() => copyAddress(heroGasWallet?.deposit_address)} disabled={!heroGasWallet} className="px-3.5 py-2 rounded-xl text-xs font-semibold"
                        style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.18)', color: '#fff', cursor: heroGasWallet ? 'pointer' : 'not-allowed', opacity: heroGasWallet ? 1 : 0.5 }}>
                        {copied ? t('wallet.copied') : t('wallet.copyAddress')}
                      </button>
                      {/* Withdraw runs on the platform's active (single) network. */}
                      {canWithdraw && (
                        <button onClick={() => setWithdrawOpen(true)}
                          className="px-4 py-2 rounded-xl text-xs font-bold"
                          style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', border: '1px solid rgba(232,197,120,0.5)', color: '#1C3F2A', cursor: 'pointer' }}>
                          {t('wallet.withdraw')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <button onClick={handleCreateWallet} disabled={creating} className="w-full rounded-xl py-3 text-sm font-bold"
                    style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: creating ? 'not-allowed' : 'pointer', opacity: creating ? 0.7 : 1 }}>
                    {creating ? t('wallet.creating') : t('wallet.createWallet')}
                  </button>
                )}
              </div>
            </div>

            {primaryWallet && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* ── LEFT: receive + per-chain balances ── */}
                <div className="lg:col-span-5 space-y-5">
                  <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between mb-4 gap-3">
                      <p className="text-xs font-semibold flex-shrink-0" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('wallet.depositReceive')}</p>
                      {/* Chain picker — only the active networks the user holds a wallet on. */}
                      <ChainSelect value={depositChain} options={walletChainOptions} onChange={setDepositChain} ariaLabel={t('wallet.depositReceive')} />
                    </div>
                    {depositWallet ? (
                      <>
                        <div className="flex justify-center mb-4">
                          <div style={{ background: '#fff', padding: 14, borderRadius: 18, border: '1px solid var(--border)', boxShadow: '0 10px 26px -16px rgba(0,0,0,0.3)' }}>
                            <QRCodeSVG value={depositWallet.deposit_address} size={150} level="M" fgColor="#1C3F2A" bgColor="#ffffff" />
                          </div>
                        </div>
                        <div className="flex items-center gap-2 rounded-xl px-3 py-2.5" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                          <span className="text-xs font-mono flex-1 truncate" title={depositWallet.deposit_address}>{depositWallet.deposit_address}</span>
                          <button onClick={() => copyAddress(depositWallet.deposit_address)} className="text-xs px-3 py-1.5 rounded-lg flex-shrink-0 font-medium"
                            style={{ background: copied ? 'rgba(46,107,80,0.15)' : 'var(--accent)', color: copied ? 'var(--success)' : '#fff', border: `1px solid ${copied ? 'rgba(46,107,80,0.3)' : 'var(--accent)'}`, cursor: 'pointer' }}>
                            {copied ? '✓' : t('wallet.copy')}
                          </button>
                        </div>
                        {depositMeta && (
                          <p className="text-[10px] font-mono mt-1.5 px-1" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>
                            {t('wallet.addressFormat', { format: addressFormatExample(depositMeta.address_format) })}
                          </p>
                        )}
                        {/* MONEY-CRITICAL: a deposit on the wrong network is unrecoverable. */}
                        <div className="flex items-start gap-2 mt-3 rounded-xl px-3 py-2.5" style={{ background: 'rgba(192,73,47,0.07)', border: '1px solid rgba(192,73,47,0.22)' }}>
                          <span className="text-sm leading-none mt-0.5">⚠️</span>
                          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {t.rich('wallet.wrongNetworkWarning', {
                              token: depositTokenLabel,
                              network: depositMeta?.display_name ?? '',
                              b: (c) => <b style={{ color: 'var(--error)' }}>{c}</b>,
                            })}
                          </p>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-center py-8" style={{ color: 'var(--text-secondary)' }}>{t('wallet.preparingAddress')}</p>
                    )}
                  </div>

                  {/* Unified balance breakdown — one row per chain wallet (native coin). */}
                  <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('wallet.balanceBreakdown')}</p>
                    <div className="space-y-2">
                      {visibleWallets.map(w => {
                        const b = balances[w.network]
                        const meta = chains.find(c => c.code === w.network)
                        const sym = b?.nativeSymbol ?? meta?.native_symbol ?? 'TRX'
                        const hasBalance = !!b && b.native > 0
                        return (
                          <div key={w.network} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors"
                            style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                            <ChainGlyph code={w.network} symbol={sym} size={30} />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold truncate">{meta?.display_name ?? w.network}</p>
                              <p className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>{sym}</p>
                            </div>
                            <div className="text-right flex-shrink-0">
                              <p className="text-sm font-bold tabular-nums" style={{ color: hasBalance ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                                {b ? b.native.toFixed(2) : '—'}
                              </p>
                              <p className="text-[10px]" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{sym}</p>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {/* ── RIGHT: activity ── */}
                <div className="lg:col-span-7 space-y-5">
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('wallet.activity')}</p>
                      <div className="flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                        <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('wallet.realtime')}</span>
                      </div>
                    </div>
                    {allTransactions.length === 0 ? (
                      <div className="py-12 text-center">
                        <LottieIcon src="/lottie/no_transactions.json" style={{ width: 128, height: 128, margin: '0 auto 4px' }} />
                        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('wallet.noTransactions')}</p>
                      </div>
                    ) : (
                      <div style={{ maxHeight: 720, overflowY: 'auto' }}>{allTransactions.map(renderTxRow)}</div>
                    )}
                    {allTransactions.length > 0 && (
                      <button onClick={() => router.push('/transactions')}
                        className="w-full text-center text-xs font-semibold py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer', background: 'transparent' }}>
                        {t('wallet.fullHistory')} →
                      </button>
                    )}
                  </div>

                  {/* Same activity, split by chain — pick a network to see only its in/out transactions. */}
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between gap-3 px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold flex-shrink-0" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('wallet.transactions')}</p>
                      {walletChainOptions.length > 0 && (
                        <ChainSelect value={txChain} options={walletChainOptions} onChange={setTxChain} ariaLabel={t('wallet.transactions')} />
                      )}
                    </div>
                    <div style={{ maxHeight: 720, overflowY: 'auto' }}>
                      {txByNetwork.length === 0 ? (
                        <div className="py-12 text-center">
                          <LottieIcon src="/lottie/no_transactions.json" style={{ width: 128, height: 128, margin: '0 auto 4px' }} />
                          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('wallet.noTransactions')}</p>
                        </div>
                      ) : txByNetwork.map(renderTxRow)}
                    </div>
                    {/* View all → full history scoped to the selected network (mirrors the ACTIVITY card). */}
                    {txByNetwork.length > 0 && (
                      <button onClick={() => router.push(`/transactions?network=${encodeURIComponent(txChain)}`)}
                        className="w-full text-center text-xs font-semibold py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer', background: 'transparent' }}>
                        {t('wallet.fullHistory')} →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'lotteries' && (
          <div className="space-y-4 max-w-6xl mx-auto">
            <p className="text-xs font-medium px-1" style={{ color: 'var(--text-secondary)' }}>{t('browse.title')}</p>
            <LotteryFilterBar value={lotteryFilters} onChange={setLotteryFilters} resultCount={filteredActive.length} showCreator />
            {activeLotteries.length === 0 ? (
              <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <LottieIcon src="/lottie/non_data.json" style={{ width: 150, height: 150 }} />
                <p className="text-base font-semibold mt-1" style={{ color: 'var(--text-primary)' }}>{t('browse.none')}</p>
                <p className="text-sm mt-1.5 mb-5" style={{ color: 'var(--text-secondary)' }}>{t('browse.noneSub')}</p>
                <button onClick={() => router.push('/create')} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('browse.createCta')}</button>
              </div>
            ) : filteredActive.length === 0 ? (
              <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <LottieIcon src="/lottie/non_data.json" style={{ width: 150, height: 150 }} />
                <p className="text-base font-semibold mt-1" style={{ color: 'var(--text-primary)' }}>{t('browse.noMatch')}</p>
                <div className="flex items-center gap-2.5 mt-5">
                  <button onClick={() => setLotteryFilters(emptyFilters)} className="px-4 py-2.5 rounded-xl text-sm font-semibold"
                    style={{ background: 'var(--bg-input)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>{t('browse.clearFilters')}</button>
                  <button onClick={() => router.push('/create')} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                    style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('browse.createCta')}</button>
                </div>
              </div>
            ) : (
              <>
                <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                  {filteredActive.slice(0, browseVisible).map(l => (
                    <LotteryCard
                      key={l.id}
                      id={l.id}
                      title={l.title}
                      description={l.description}
                      status={l.status}
                      type={l.type}
                      ticketPrice={l.ticket_price}
                      ticketsSold={l.tickets_sold}
                      totalCollected={l.total_collected}
                      targetAmount={l.target_amount}
                      endsAt={l.ends_at}
                      coverImage={l.cover_image}
                      onClick={() => router.push(`/lottery/${l.id}`)}
                      footer={buyFooter(l)}
                    />
                  ))}
                </div>
                {/* reveal-more sentinel — observed by the IntersectionObserver above */}
                {browseVisible < filteredActive.length && (
                  <div ref={browseSentinel} aria-hidden style={{ height: 1 }} />
                )}
              </>
            )}
          </div>
        )}

        {tab === 'tickets' && (
          <div className="space-y-5 max-w-2xl mx-auto">

            {/* ── Which half of "my tickets" am I looking at ──
                Tickets I hold, and tickets I paid for that somebody else holds. They are two different
                records — one is what I can win, the other is what I spent on other people — so they get
                two views rather than one list with a badge. */}
            <div className="flex items-center gap-1 p-1 rounded-2xl" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
              {([
                { key: 'mine' as const, label: t('tickets.viewMine'), count: myTickets.length },
                { key: 'gifts' as const, label: t('gifts.viewSent'), count: myGifts.length },
              ]).map(v => {
                const on = ticketsView === v.key
                return (
                  <button key={v.key} onClick={() => setTicketsView(v.key)}
                    className="flex-1 py-2 rounded-xl text-xs font-bold transition-colors"
                    style={on
                      ? { background: 'var(--bg-card)', color: 'var(--accent)', border: '1px solid var(--border)', cursor: 'pointer', boxShadow: '0 1px 3px rgba(28,63,42,0.08)' }
                      : { background: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent', cursor: 'pointer' }}>
                    {v.label}
                    {v.count > 0 && <span style={{ opacity: 0.6 }}> · {v.count}</span>}
                  </button>
                )
              })}
            </div>

            {ticketsView === 'gifts' ? (
              <GiftsSentTab
                gifts={myGifts}
                lotteryOptions={giftLotteryOptions}
                loaded={ticketsLoaded}
                onOpenReceipt={openGiftReceipt}
                onBrowse={() => setTab('lotteries')}
              />
            ) : (
            <>

            {/* ── Hero summary (only when the user has tickets) ── */}
            {myTickets.length > 0 && (
              <div className="rounded-3xl p-6 relative overflow-hidden"
                style={{ background: 'linear-gradient(135deg,#1C3F2A 0%,#22513A 55%,#2E6B50 100%)', boxShadow: '0 18px 50px -22px rgba(0,0,0,0.5)' }}>
                <div className="absolute pointer-events-none" aria-hidden
                  style={{ top: 0, right: 0, width: 240, height: 240, background: 'radial-gradient(circle, rgba(232,197,120,0.18) 0%, transparent 68%)', transform: 'translate(30%,-34%)' }} />
                <div className="relative">
                  <div className="flex items-center gap-3 mb-5">
                    <LottieIcon src="/lottie/buy_ticket.json" style={{ width: 44, height: 44, flexShrink: 0 }} />
                    <div>
                      <p className="text-sm font-bold" style={{ color: '#fff', letterSpacing: '0.14em' }}>{t('tickets.title')}</p>
                      <p className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>{t('tickets.subtitle')}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { label: t('tickets.total'), value: String(myTickets.length), sub: myTickets.length === 1 ? t('tickets.totalOne') : t('tickets.totalOther'), gold: false },
                      { label: t('tickets.inPlay'), value: String(liveCount), sub: t('tickets.liveNow'), gold: false },
                      { label: t('tickets.wins'), value: String(wonCount), sub: wonCount === 1 ? t('tickets.winsOne') : t('tickets.winsOther'), gold: false },
                      { label: t('tickets.won'), value: fmt(wonSun), sub: PLATFORM_NATIVE_SYMBOL, gold: true },
                    ].map(s => (
                      <div key={s.label} className="rounded-2xl px-3 py-3"
                        style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.10)' }}>
                        <p className="text-[11px] mb-1" style={{ color: 'rgba(255,255,255,0.55)' }}>{s.label}</p>
                        <p className="text-xl font-bold tabular-nums leading-none" style={{ color: s.gold ? 'var(--gold-lite)' : '#fff' }}>{s.value}</p>
                        <p className="text-[10px] mt-1" style={{ color: 'rgba(255,255,255,0.4)' }}>{s.sub}</p>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between mt-4 pt-4" style={{ borderTop: '1px solid rgba(255,255,255,0.10)' }}>
                    <span className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>{t('tickets.totalSpent')}</span>
                    <span className="text-sm font-semibold flex items-center gap-1" style={{ color: '#fff' }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/icons/tron.png" alt="" width={14} height={14} style={{ display: 'block' }} /> {fmt(spentSun)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* ── Prize claims (action required) ── */}
            {pendingClaims.length > 0 && (
              <div className="rounded-2xl overflow-hidden" style={{ background: 'rgba(199,146,38,0.05)', border: '1px solid rgba(199,146,38,0.32)' }}>
                <div className="px-5 py-3.5 flex items-center gap-2" style={{ borderBottom: '1px solid rgba(199,146,38,0.18)' }}>
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-60" style={{ background: 'var(--gold)' }} />
                    <span className="relative inline-flex rounded-full h-2 w-2" style={{ background: 'var(--gold)' }} />
                  </span>
                  <p className="text-xs font-bold" style={{ color: 'var(--gold)', letterSpacing: '0.08em' }}>{t('tickets.claimReady')}</p>
                </div>
                {pendingClaims.map(claim => (
                  <div key={claim.id} className="flex items-center gap-4 px-5 py-4">
                    <div className="text-2xl flex-shrink-0">🏆</div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{claim.lottery?.title ?? t('lotteryFallback')}</p>
                      <p className="text-xs flex items-center gap-1" style={{ color: 'var(--gold)' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/icons/tron.png" alt="" width={12} height={12} style={{ display: 'block' }} />
                        {t('tickets.waiting', { amount: (claim.prize_amount / 1_000_000).toFixed(2) })}
                      </p>
                    </div>
                    <button onClick={() => handleClaim(claim.id)} disabled={claimingId === claim.id}
                      className="px-4 py-2 rounded-xl text-sm font-semibold flex-shrink-0"
                      style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: claimingId === claim.id ? 'not-allowed' : 'pointer', opacity: claimingId === claim.id ? 0.7 : 1 }}>
                      {claimingId === claim.id ? '⏳ …' : t('tickets.claimNow')}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* ── Search (by ticket number or deposit transaction) ── */}
            {myTickets.length > 0 && (
              <div className="relative">
                <input value={ticketSearch} onChange={e => { setTicketSearch(e.target.value); setTicketPage(1) }}
                  placeholder={t('tickets.searchPlaceholder')}
                  className="w-full rounded-xl pl-9 pr-3 py-2.5 text-sm"
                  style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm" style={{ opacity: 0.5 }}>🔍</span>
              </div>
            )}

            {/* ── Filter pills ── */}
            {myTickets.length > 0 && (
              <div className="flex items-center gap-2">
                {(['all', 'active', 'completed'] as const).map(f => {
                  const count = f === 'all' ? myTickets.length : f === 'active' ? liveCount : myTickets.length - liveCount
                  const on = ticketFilter === f
                  return (
                    <button key={f} onClick={() => { setTicketFilter(f); setTicketPage(1) }}
                      className="px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors"
                      style={on
                        ? { background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)', cursor: 'pointer' }
                        : { background: 'var(--bg-card)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                      {f === 'all' ? t('tickets.filterAll') : f === 'active' ? t('tickets.filterActive') : t('tickets.filterEnded')}
                      <span style={{ opacity: 0.6 }}> · {count}</span>
                    </button>
                  )
                })}
              </div>
            )}

            {/* ── List / states ── */}
            {!ticketsLoaded ? (
              <div className="space-y-3">
                {[0, 1, 2].map(i => (
                  <div key={i} className="rounded-2xl p-4 animate-pulse flex items-center gap-4" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="w-14 h-14 rounded-2xl flex-shrink-0" style={{ background: 'var(--bg-input)' }} />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 rounded w-1/2" style={{ background: 'var(--bg-input)' }} />
                      <div className="h-2.5 rounded w-1/3" style={{ background: 'var(--bg-input)' }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : myTickets.length === 0 ? (
              <div className="rounded-3xl p-10 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)' }}>
                <LottieIcon src="/lottie/ticket.json" style={{ width: 96, height: 96 }} />
                <p className="font-semibold mb-1 mt-2">{t('tickets.noTickets')}</p>
                <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>{t('tickets.noTicketsSub')}</p>
                <button onClick={() => setTab('lotteries')} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('tickets.browseLotteries')}</button>
              </div>
            ) : filteredTickets.length === 0 ? (
              <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-2xl mb-2">🔍</p>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{ticketFilter === 'active' ? t('tickets.noActive') : t('tickets.noEnded')}</p>
              </div>
            ) : (
              <>
              <div className="space-y-3">
                {pagedTickets.map(tk => {
                  const st = tk.lottery?.status ?? 'active'
                  const live = isLive(st)
                  // A ticket whose own status is 'confirming' is paid but not yet settled on-chain (~1 min).
                  // Badge it "Processing" over the lottery-status badge so it reads distinctly from a live entry.
                  const confirming = tk.status === 'confirming'
                  // Show the win banner only on the ACTUAL winning ticket (match by ticket_id), not on every
                  // ticket of a won lottery — a multi-ticket buyer who won once should see the prize once. Fall
                  // back to the lottery-level match for older wins recorded before ticket_id was captured.
                  const lotWin = tk.lottery?.id ? myWins[tk.lottery.id] : undefined
                  const win = lotWin && (!lotWin.ticket_id || lotWin.ticket_id === tk.id) ? lotWin : undefined
                  const sty = confirming ? { label: t('tickets.confirming'), bg: 'rgba(199,146,38,0.14)', color: '#C79226' } : statusStyle(st)
                  return (
                    <div key={tk.id} onClick={() => router.push(`/lottery/${tk.lottery?.id}`)}
                      className="group rounded-2xl p-4"
                      style={{ background: 'var(--bg-card)', border: `1px solid ${win ? 'rgba(199,146,38,0.35)' : 'var(--border)'}`, cursor: 'pointer' }}>
                      <div className="flex items-center gap-4">
                        {/* ticket icon (animated) */}
                        <LottieIcon src="/lottie/ticket2.json" style={{ width: 54, height: 54, flexShrink: 0 }} />
                        {/* identity + meta */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md flex-shrink-0" style={{ background: 'rgba(46,107,80,0.12)', color: 'var(--accent)' }}>#{tk.ticket_number}</span>
                            <p className="font-semibold truncate">{tk.lottery?.title ?? t('lotteryFallback')}</p>
                          </div>
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src="/icons/tron.png" alt="" width={11} height={11} style={{ display: 'block' }} />
                              {fmt(tk.lottery?.ticket_price ?? 0)}
                            </span>
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.4 }}>•</span>
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{fmtDate(tk.purchased_at)}</span>
                            {live && tk.lottery?.ends_at && (
                              <Countdown endsAt={tk.lottery.ends_at} />
                            )}
                          </div>
                        </div>
                        {/* status + chevron */}
                        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                          <span className="text-[11px] px-2 py-0.5 rounded-lg font-medium" style={{ background: sty.bg, color: sty.color }}>{sty.label}</span>
                          <span className="transition-transform group-hover:translate-x-0.5" style={{ color: 'var(--text-secondary)', opacity: 0.4 }}>→</span>
                        </div>
                      </div>
                      {/* Gift banner — the only thing that explains a ticket the viewer never bought.
                          `gifted_by` is '' rather than null when the handle could not be resolved, so the
                          row still appears and just reads "someone". */}
                      {tk.gifted_by != null && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-xl" style={{ marginTop: 12, background: 'rgba(199,146,38,0.09)', border: '1px solid rgba(199,146,38,0.22)' }}>
                          <span className="text-xs font-semibold" style={{ color: 'var(--gold)' }}>
                            {t('tickets.giftedBy', { name: tk.gifted_by ? `@${tk.gifted_by}` : t('tickets.someone') })}
                          </span>
                        </div>
                      )}
                      {/* ticket number + downloadable receipt */}
                      {tk.ticket_code && (
                        <div className="flex items-center justify-between gap-2 mt-3 pt-3" style={{ borderTop: '1px dashed var(--border)' }}>
                          <span className="font-mono text-xs font-semibold truncate" style={{ color: 'var(--text-secondary)', letterSpacing: '0.5px' }}>{groupTicketCode(tk.ticket_code)}</span>
                          <button onClick={e => { e.stopPropagation(); openTicketReceipt(tk) }}
                            className="text-xs font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1 flex-shrink-0"
                            style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
                            🧾 {t('tickets.receipt')}
                          </button>
                        </div>
                      )}
                      {/* win banner */}
                      {win && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-xl" style={{ marginTop: 12, background: 'linear-gradient(90deg, rgba(199,146,38,0.13), rgba(199,146,38,0.02))', border: '1px solid rgba(199,146,38,0.25)' }}>
                          <span className="text-base leading-none">{placeMedal(win.place)}</span>
                          <span className="text-xs font-semibold" style={{ color: 'var(--gold)' }}>{t('tickets.wonPlace', { place: placeLabel(win.place) })}</span>
                          <span className="ml-auto text-sm font-bold flex items-center gap-1" style={{ color: 'var(--gold)' }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/icons/tron.png" alt="" width={13} height={13} style={{ display: 'block' }} />
                            +{fmt(win.prize_amount)}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {ticketPageCount > 1 && (
                <div className="flex items-center justify-center gap-4 pt-3">
                  <button onClick={() => setTicketPage(Math.max(1, safeTicketPage - 1))} disabled={safeTicketPage <= 1} aria-label="Previous page"
                    className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
                    style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safeTicketPage <= 1 ? 'var(--text-secondary)' : 'var(--accent)', opacity: safeTicketPage <= 1 ? 0.4 : 1, cursor: safeTicketPage <= 1 ? 'default' : 'pointer' }}>←</button>
                  <span className="text-xs font-medium tabular-nums" style={{ color: 'var(--text-secondary)' }}>{safeTicketPage} / {ticketPageCount}</span>
                  <button onClick={() => setTicketPage(Math.min(ticketPageCount, safeTicketPage + 1))} disabled={safeTicketPage >= ticketPageCount} aria-label="Next page"
                    className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
                    style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safeTicketPage >= ticketPageCount ? 'var(--text-secondary)' : 'var(--accent)', opacity: safeTicketPage >= ticketPageCount ? 0.4 : 1, cursor: safeTicketPage >= ticketPageCount ? 'default' : 'pointer' }}>→</button>
                </div>
              )}
              </>
            )}
            </>
            )}
          </div>
        )}

        {tab === 'account' && profile && (
          <AccountTab profile={profile} hasWallet={wallets.length > 0} onUpdated={loadData} isPro={!!subStatus?.is_pro} />
        )}

        {tab === 'create' && isCreator && (
          <div className="rounded-2xl p-6 max-w-lg mx-auto" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <p className="font-semibold mb-1">{t('create.title')}</p>
            <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>{t('create.subtitle')}</p>
            <div className="space-y-3">
              {[{ step: 1, title: t('create.step1Title'), desc: t('create.step1Desc') }, { step: 2, title: t('create.step2Title'), desc: t('create.step2Desc') }, { step: 3, title: t('create.step3Title'), desc: t('create.step3Desc') }].map(s => (
                <div key={s.step} className="flex items-center gap-4 p-4 rounded-xl" style={{ background: 'rgba(46, 107, 80,0.03)', border: '1px solid var(--border)' }}>
                  <div className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{s.step}</div>
                  <div><p className="text-sm font-medium">{s.title}</p><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{s.desc}</p></div>
                </div>
              ))}
            </div>
            <button onClick={() => router.push('/create')} className="w-full mt-6 py-3 rounded-xl text-sm font-semibold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('create.start')}</button>
          </div>
        )}

        {tab === 'manage' && (
          <div className="space-y-4 max-w-6xl mx-auto">
            <p className="text-xs font-medium px-1" style={{ color: 'var(--text-secondary)' }}>{t('manage.title')}</p>
            {!isCreator ? (
              // Non-creators can't host — the "My Lotteries" tab is in everyone's sidebar, so instead of a
              // blank page send them to the Become-a-Creator hub (same gate the /create route enforces).
              <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <LottieIcon src="/lottie/clover_404.json" style={{ width: 150, height: 150 }} />
                <p className="text-base font-semibold mt-1" style={{ color: 'var(--text-primary)' }}>{t('manage.creatorOnly')}</p>
                <p className="text-sm mt-1.5 mb-5 max-w-sm" style={{ color: 'var(--text-secondary)' }}>{t('manage.creatorOnlySub')}</p>
                <button onClick={() => router.push(`${localePrefix(locale)}/become-creator`)} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('manage.becomeCreator')}</button>
              </div>
            ) : myLotteries.length === 0 ? (
              <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <LottieIcon src="/lottie/clover_404.json" style={{ width: 190, height: 190 }} />
                <p className="text-base font-semibold mt-1" style={{ color: 'var(--text-primary)' }}>{t('manage.none')}</p>
                <p className="text-sm mt-1.5 mb-5 max-w-sm" style={{ color: 'var(--text-secondary)' }}>{t('manage.noneSub')}</p>
                <button onClick={() => setTab('create')} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('manage.createFirst')}</button>
              </div>
            ) : (
              <>
                <LotteryFilterBar value={manageFilters} onChange={setManageFilters} resultCount={filteredMine.length} />
                {filteredMine.length === 0 ? (
                  <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <LottieIcon src="/lottie/non_data.json" style={{ width: 140, height: 140 }} />
                    <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>{t('manage.noMatch')}</p>
                    <button onClick={() => setManageFilters(emptyFilters)} className="mt-4 px-4 py-2 rounded-xl text-sm font-semibold"
                      style={{ background: 'var(--bg-input)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>{t('manage.clearFilters')}</button>
                  </div>
                ) : (
                  <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                    {filteredMine.map(l => (
                      <LotteryCard
                        key={l.id}
                        id={l.id}
                        title={l.title}
                        description={l.description}
                        status={l.status}
                        type={l.type}
                        ticketPrice={l.ticket_price}
                        ticketsSold={l.tickets_sold}
                        totalCollected={l.total_collected}
                        targetAmount={l.target_amount}
                        endsAt={l.ends_at}
                        coverImage={l.cover_image}
                        onClick={() => router.push(`/lottery/${l.id}`)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

      </div>

      {/* Shared 3-step buy popup — Browse/Overview cards use the SAME reserve → pay → on-chain-receipt flow
          as the lottery detail page. `key` remounts it per lottery so state never leaks between cards. */}
      {buyModal && (
        <BuyTicketModal
          key={buyModal.id}
          lottery={{
            id: buyModal.id,
            title: buyModal.title,
            ticket_price: buyModal.ticket_price,
            ends_at: buyModal.ends_at,
            network: buyModal.network ?? null,
            token: buyModal.token ?? null,
            type: buyModal.type,
            target_amount: buyModal.target_amount ?? null,
          }}
          maxRemaining={buyModal.max_tickets != null ? Math.max(0, buyModal.max_tickets - (buyModal.tickets_sold || 0)) : null}
          onClose={() => setBuyModal(null)}
          onComplete={() => { setOwnedLotteryIds(prev => new Set(prev).add(buyModal.id)); loadLotteries() }}
        />
      )}

      {withdrawOpen && (
        <WithdrawModal
          onClose={() => setWithdrawOpen(false)}
          walletAddress={primaryWallet?.deposit_address ?? ''}
          nativeBalance={primaryBalance?.native ?? 0}
          nativeSymbol={primaryBalance?.nativeSymbol ?? 'TRX'}
          networkLabel={chains.find(c => c.code === primaryWallet?.network)?.display_name ?? 'TRON'}
          addressFormat={(chains.find(c => c.code === primaryWallet?.network)?.address_format ?? 'tron') as AddressFormat}
          icon="/icons/tron.png"
          onResult={handleWithdrawResult}
        />
      )}

      <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />
      <TicketReceiptModal receipt={ticketReceipt} onClose={() => setTicketReceipt(null)} />

    </div>
  )
}
