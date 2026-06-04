'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import LotteryCard from '@/components/ui/LotteryCard'
import LotteryFilterBar, { filterLotteries, emptyFilters, type LotteryFilterState } from '@/components/ui/LotteryFilterBar'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import LottieIcon from '@/components/LottieIcon'
import { QRCodeSVG } from 'qrcode.react'
import WithdrawModal from '@/components/wallet/WithdrawModal'
import ReceiptModal, { type ReceiptData } from '@/components/wallet/ReceiptModal'
import AccountTab, { tierFor } from '@/components/dashboard/AccountTab'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'

interface UserProfile { username: string; email: string; referral_code: string; role: string; points: number; total_referrals: number; display_name: string | null; bio: string | null; avatar_url: string | null; username_changed_at: string | null; created_at: string; followers_count: number; following_count: number; creator_verified_at: string | null }
interface Wallet { deposit_address: string; network: string }
interface OnChainBalance { usdt_balance: number; trx_balance: number }
interface TRXTransaction { tx_hash: string; type: 'in' | 'out'; amount_trx: number; amount_sun: number; from: string; to: string; timestamp: number }
interface Transaction { id: string; type: string; status: string; amount: number; currency: string; tx_hash: string; note: string; created_at: string; from_address?: string | null; to_address?: string | null }
interface UserTicketData { id: string; ticket_number: string; purchased_at: string; lottery: { id: string; title: string; status: string; ends_at: string; ticket_price: number } }
interface PrizeClaimData { id: string; lottery_id: string; prize_amount: number; status: string; created_at: string; lottery: { title: string } }
interface MyLottery { id: string; title: string; description: string | null; status: string; type: string; ticket_price: number; tickets_sold: number; ends_at: string; total_collected: number; cover_image: string | null; share_code: string | null }
interface ActiveLottery { id: string; title: string; description: string | null; status: string; type: string; ticket_price: number; tickets_sold: number; ends_at: string; winner_count: number; total_collected: number; creator_id: string; creator_username: string | null; cover_image: string | null; share_code: string | null }

// ── ticket helpers ──────────────────────────────────────────────────────────
function statusStyle(status: string): { label: string; bg: string; color: string } {
  switch (status) {
    case 'active': return { label: 'Active', bg: 'rgba(46,107,80,0.12)', color: '#2E6B50' }
    case 'drawing': return { label: 'Drawing', bg: 'rgba(199,146,38,0.16)', color: '#C79226' }
    case 'completed': return { label: 'Completed', bg: 'rgba(100,116,139,0.14)', color: '#64748b' }
    case 'cancelled': return { label: 'Cancelled', bg: 'rgba(192,73,47,0.10)', color: '#C0492F' }
    default: return { label: status || '—', bg: 'rgba(100,116,139,0.12)', color: '#64748b' }
  }
}
const placeLabel = (n: number) => n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`
// icon + label + sign for a wallet transaction type
function txMeta(type: string): { icon: string; label: string; positive: boolean; neutral?: boolean } {
  switch (type) {
    case 'deposit': return { icon: '↓', label: 'Deposit', positive: true }
    case 'prize': return { icon: '🏆', label: 'Prize Won', positive: true }
    case 'creator_fee': return { icon: '🎨', label: 'Creator Earnings', positive: true }
    case 'refund': return { icon: '↩️', label: 'Refund', positive: true }
    case 'ticket_purchase': return { icon: '🎫', label: 'Ticket Purchase', positive: false }
    case 'withdrawal': return { icon: '↑', label: 'Withdrawal', positive: false }
    case 'platform_fee': return { icon: '🏛️', label: 'Platform Fee', positive: false }
    case 'network_fee': return { icon: '⚡', label: 'Network Fee', positive: false, neutral: true }
    default: return { icon: '↔', label: type, positive: false }
  }
}
// Lottie per transaction type (reuses the notification set). Types without a
// mapping (refund, platform_fee, network_fee, …) keep their emoji glyph.
const TX_LOTTIE: Record<string, string> = {
  deposit:         '/lottie/deposit.json',
  withdrawal:      '/lottie/withdraw.json',
  ticket_purchase: '/lottie/ticket.json',
  prize:           '/lottie/gift_premium.json',
  creator_fee:     '/lottie/Success.json',
}
function TxIcon({ type, m }: { type: string; m: { icon: string; positive: boolean; neutral?: boolean } }) {
  const lottie = TX_LOTTIE[type]
  const bg = lottie ? 'transparent'
    : m.neutral ? 'rgba(100,116,139,0.1)' : m.positive ? 'rgba(46,107,80,0.1)' : 'rgba(192,73,47,0.08)'
  return (
    <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 text-sm" style={{ background: bg }}>
      {lottie ? <LottieIcon src={lottie} loop style={{ width: 34, height: 34 }} /> : m.icon}
    </div>
  )
}
const placeMedal = (n: number) => n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : '🎖'

// live ticking countdown to a lottery's draw time — rendered as a gold pill with
// a clock glyph and segmented units. Ticks itself so only this node re-renders.
function Countdown({ endsAt }: { endsAt: string }) {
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
        <span className="text-[11px] font-semibold" style={{ color: accent }}>drawing soon…</span>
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
  const [tab, setTab] = useState('overview')
  // honor ?tab= from the sidebar (e.g. /dashboard?tab=tickets). No ?tab → Overview (home).
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (t && ['overview', 'wallet', 'lotteries', 'tickets', 'account', 'manage', 'create'].includes(t)) setTab(t)
  }, [])
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [onChainBalance, setOnChainBalance] = useState<OnChainBalance | null>(null)
  const [trxTransactions, setTrxTransactions] = useState<TRXTransaction[]>([])
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [myTickets, setMyTickets] = useState<UserTicketData[]>([])
  const [myWins, setMyWins] = useState<Record<string, { place: number; prize_amount: number }>>({})
  const [ticketsLoaded, setTicketsLoaded] = useState(false)
  const [ticketFilter, setTicketFilter] = useState<'all' | 'active' | 'completed'>('all')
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
  const [buyingId, setBuyingId] = useState<string | null>(null)
  const [buyErrors, setBuyErrors] = useState<Record<string, string>>({})
  const [buySuccess, setBuySuccess] = useState<Record<string, boolean>>({})
  const [lotteryFilters, setLotteryFilters] = useState<LotteryFilterState>({ ...emptyFilters, status: 'active' })
  const [manageFilters, setManageFilters] = useState<LotteryFilterState>(emptyFilters)
  const [confirmBuy, setConfirmBuy] = useState<{ id: string; price: number; creatorId: string } | null>(null)
  // lottery ids the current user already holds a ticket for → hides the Buy button on cards
  const [ownedLotteryIds, setOwnedLotteryIds] = useState<Set<string>>(new Set())
  const [nowTs] = useState(() => Date.now()) // captured once → keeps render pure
  // Pro/subscription status for the Overview membership card
  const [subStatus, setSubStatus] = useState<{ is_pro: boolean; subscription: { expires_at: string } | null; lottery_count_this_month: number; lottery_limit: number | null; lotteries_remaining: number | null } | null>(null)

  const loadData = useCallback(async () => {
    const supabase = createClient()
    const { data: { user: authUser } } = await supabase.auth.getUser()
    if (!authUser) { router.push('/login'); return }
    setAuthUserId(authUser.id)
    const [{ data: userData }, { data: walletData }, { data: txData }, { data: ticketRows }] = await Promise.all([
      supabase.from('users').select('username,email,referral_code,role,points,total_referrals,display_name,bio,avatar_url,username_changed_at,created_at,followers_count,following_count,creator_verified_at').eq('id', authUser.id).single(),
      supabase.from('wallets').select('deposit_address,network').eq('user_id', authUser.id).eq('is_active', true).maybeSingle(),
      supabase.from('transactions').select('id,type,status,amount,currency,tx_hash,note,created_at,from_address,to_address').eq('user_id', authUser.id).order('created_at', { ascending: false }).limit(20),
      supabase.from('lottery_tickets').select('lottery_id').eq('user_id', authUser.id),
    ])
    setProfile(userData)
    setWallet(walletData)
    setTransactions(txData ?? [])
    setOwnedLotteryIds(new Set((ticketRows ?? []).map((t: { lottery_id: string }) => t.lottery_id)))
    if (walletData?.deposit_address) {
      const addr = walletData.deposit_address
      fetch(`/api/balance?address=${addr}`).then(r => r.json()).then(setOnChainBalance).catch(() => {})
      fetch(`/api/trx-transactions?address=${addr}`).then(r => r.json()).then(d => setTrxTransactions(d.data ?? [])).catch(() => {})
    }
    setLoading(false)
  }, [router])

  useEffect(() => { loadData() }, [loadData])

  // ── Realtime ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!authUserId) return
    const supabase = createClient()
    const ch2 = supabase.channel('txs')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'transactions', filter: `user_id=eq.${authUserId}` }, p => {
        setTransactions(prev => [p.new as Transaction, ...prev].slice(0, 20))
      }).subscribe()
    return () => { supabase.removeChannel(ch2) }
  }, [authUserId])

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
    const [{ data: tickets }, { data: claims }, { data: wins }] = await Promise.all([
      supabase.from('lottery_tickets').select('id,ticket_number,purchased_at,lottery_id,lotteries(id,title,status,ends_at,ticket_price)').eq('user_id', user.id).order('purchased_at', { ascending: false }),
      supabase.from('prize_claims').select('id,lottery_id,prize_amount,status,created_at,lotteries(title)').eq('user_id', user.id).eq('status', 'pending'),
      supabase.from('lottery_winners').select('lottery_id,place,prize_amount').eq('user_id', user.id),
    ])
    setMyTickets((tickets ?? []).map((t: Record<string, unknown>) => ({ id: String(t.id), ticket_number: String(t.ticket_number), purchased_at: String(t.purchased_at), lottery: t.lotteries ? (Array.isArray(t.lotteries) ? t.lotteries[0] : t.lotteries) : null })) as unknown as UserTicketData[])
    setPendingClaims((claims ?? []).map((c: Record<string, unknown>) => ({ id: String(c.id), lottery_id: String(c.lottery_id), prize_amount: Number(c.prize_amount), status: String(c.status), created_at: String(c.created_at), lottery: c.lotteries ? (Array.isArray(c.lotteries) ? c.lotteries[0] : c.lotteries) : { title: '' } })) as unknown as PrizeClaimData[])
    setMyWins(Object.fromEntries((wins ?? []).map((w: Record<string, unknown>) => [String(w.lottery_id), { place: Number(w.place), prize_amount: Number(w.prize_amount) }])))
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
    const { data } = await supabase.from('lotteries').select('id,title,description,status,type,ticket_price,tickets_sold,ends_at,total_collected,cover_image,share_code').eq('creator_id', user.id).order('created_at', { ascending: false })
    setMyLotteries(data ?? [])
    setMyLotteriesLoaded(true)
  }
  const handleCreateWallet = async () => {
    setCreating(true)
    try { const res = await fetch('/api/wallet', { method: 'POST' }); const data = await res.json(); if (!res.ok) throw new Error(data.error); await loadData() } catch { } finally { setCreating(false) }
  }
  const handleClaim = async (claimId: string) => {
    setClaimingId(claimId)
    try { const res = await fetch('/api/claim-prize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claim_id: claimId }) }); const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Claim failed'); alert(`✓ Prize claimed! TX: ${data.tx_hash?.slice(0, 12)}...`); loadTickets(); loadData() } catch (e: unknown) { alert(`❌ ${(e as Error).message}`) } finally { setClaimingId(null) }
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
      title: m.label, asset: tx.currency || 'USDT', amount: tx.amount / 1_000_000,
      direction: m.positive ? 'in' : 'out', from: tx.from_address ?? null, to: tx.to_address ?? null,
      txHash: tx.tx_hash || null, network: 'TRON (Nile)', date: tx.created_at,
    }
  }
  // open the themed confirm modal (replaces native window.confirm)
  const requestBuy = (lotteryId: string, price: number, creatorId: string) => {
    if (authUserId === creatorId) { setBuyErrors(prev => ({ ...prev, [lotteryId]: 'You cannot buy tickets for your own lottery' })); return }
    setBuyErrors(prev => ({ ...prev, [lotteryId]: '' }))
    setConfirmBuy({ id: lotteryId, price, creatorId })
  }
  const handleBuyTicket = async () => {
    if (!confirmBuy) return
    const { id: lotteryId } = confirmBuy
    setBuyingId(lotteryId); setBuyErrors(prev => ({ ...prev, [lotteryId]: '' }))
    try { const res = await fetch(`/api/lottery/${lotteryId}/tickets`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }); const data = await res.json(); if (!res.ok) throw new Error(data.message || 'Failed to buy ticket'); setBuySuccess(prev => ({ ...prev, [lotteryId]: true })); setOwnedLotteryIds(prev => new Set(prev).add(lotteryId)); setTimeout(() => setBuySuccess(prev => ({ ...prev, [lotteryId]: false })), 3000); loadData() } catch (e: unknown) { setBuyErrors(prev => ({ ...prev, [lotteryId]: (e as Error).message })) } finally { setBuyingId(null); setConfirmBuy(null) }
  }
  const copyAddress = () => { if (!wallet?.deposit_address) return; navigator.clipboard.writeText(wallet.deposit_address); setCopied(true); setTimeout(() => setCopied(false), 2000) }

  const fmt = (sun: number) => sun === 0 ? '0.00' : (sun / 1_000_000).toFixed(2)
  const shortHash = (h: string) => h ? `${h.slice(0, 8)}...${h.slice(-6)}` : '—'
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  const isCreator = profile?.role === 'creator' || profile?.role === 'admin'
  const filteredActive = filterLotteries(activeLotteries, lotteryFilters)
  const filteredMine = filterLotteries(myLotteries, manageFilters)

  // ── ticket summary derived state ──
  const isLive = (s?: string) => s === 'active' || s === 'drawing'
  const liveCount = myTickets.filter(t => isLive(t.lottery?.status)).length
  const spentSun = myTickets.reduce((s, t) => s + (t.lottery?.ticket_price ?? 0), 0)
  const winEntries = Object.values(myWins)
  const wonCount = winEntries.length
  const wonSun = winEntries.reduce((s, w) => s + w.prize_amount, 0)
  const filteredTickets = myTickets.filter(t =>
    ticketFilter === 'all' ? true : ticketFilter === 'active' ? isLive(t.lottery?.status) : !isLive(t.lottery?.status),
  )

  // ── shared "Buy ticket" footer for lottery cards (Browse + Overview · Discover) ──
  const buyFooter = (l: ActiveLottery) => {
    if (l.status !== 'active') return undefined
    const isOwn = authUserId === l.creator_id
    const owned = ownedLotteryIds.has(l.id)
    const disabled = buyingId === l.id || isOwn || (owned && !buySuccess[l.id])
    return (
      <>
        {buyErrors[l.id] && <p className="text-xs px-1 mb-2" style={{ color: 'var(--error)' }}>{buyErrors[l.id]}</p>}
        <button onClick={e => { e.stopPropagation(); requestBuy(l.id, l.ticket_price, l.creator_id) }}
          disabled={disabled}
          className="w-full py-2.5 rounded-xl text-sm font-semibold"
          style={{ background: buySuccess[l.id] ? 'rgba(46,107,80,0.2)' : (isOwn || owned) ? 'rgba(106,101,88,0.1)' : 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: buySuccess[l.id] ? 'var(--success)' : (isOwn || owned) ? 'var(--text-secondary)' : '#fff', border: (isOwn || owned) ? '1px solid var(--border)' : 'none', cursor: disabled ? 'not-allowed' : 'pointer', opacity: buyingId === l.id ? 0.7 : 1 }}>
          {buySuccess[l.id] ? '✓ Ticket purchased!' : buyingId === l.id ? 'Processing...' : isOwn ? 'Your lottery' : owned ? '✓ Already have a ticket' : `Buy Ticket — ${fmt(l.ticket_price)} USDT`}
        </button>
      </>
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
  const subExpires = subStatus?.subscription?.expires_at ?? null
  const subDaysLeft = subExpires ? Math.max(0, Math.ceil((new Date(subExpires).getTime() - nowTs) / 86400000)) : 0
  const subUsed = subStatus?.lottery_count_this_month ?? 0
  const subLimit = subStatus?.lottery_limit ?? 5
  const subUsagePct = Math.min(100, Math.round((subUsed / (subLimit || 5)) * 100))
  const quickActions = [
    ...(isCreator ? [{ icon: 'plus.png', label: 'Create', go: () => router.push('/create') }] : []),
    { icon: 'voting.png', label: 'Browse', go: () => setTab('lotteries') },
    { icon: 'wallet.png', label: 'Deposit', go: () => setTab('wallet') },
    { icon: 'users.png', label: 'Invite', go: () => setTab('account') },
  ].slice(0, 4)

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
    </div>
  )


  return (
    <div className="min-h-screen pb-24" style={{ background: 'var(--bg-primary)' }}>

      {/* ── Header ── */}
      <div className="sticky top-0 z-30 px-4 py-3 flex items-center justify-between"
        style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => setTab('account')} className="flex items-center gap-3" style={{ cursor: 'pointer' }} title="View account">
          <Avatar src={profile?.avatar_url} name={profile?.display_name || profile?.username} size={40} ring />
          <div className="text-left">
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Welcome back</p>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold">{profile?.display_name || profile?.username}</h1>
              {subStatus?.is_pro && <ProBadge size={16} />}
              {isCreator && (
                <span className="text-xs px-1.5 py-0.5 rounded-md font-medium"
                  style={{ background: 'rgba(46, 107, 80,0.2)', color: 'var(--accent)', border: '1px solid rgba(46, 107, 80,0.3)' }}>
                  Creator
                </span>
              )}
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
                  <p className="text-sm font-bold" style={{ color: '#9A6F12' }}>{pendingClaims.length} prize{pendingClaims.length === 1 ? '' : 's'} ready to claim</p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{fmt(claimsTotalSun)} USDT waiting for you — tap to claim now.</p>
                </div>
                <span className="text-sm font-bold flex-shrink-0" style={{ color: 'var(--gold)' }}>Claim →</span>
              </button>
            )}

            {/* ── KPI row ── */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {[
                { label: 'Balance', value: onChainBalance ? onChainBalance.usdt_balance.toFixed(2) : '—', sub: 'USDT available', icon: 'usdt.png', lottie: '', tint: 'rgba(46,107,80,0.1)', gold: false, go: () => setTab('wallet') },
                { label: 'In Play', value: String(liveCount), sub: liveCount === 1 ? 'active entry' : 'active entries', icon: 'ticket.png', lottie: '/lottie/buy_ticket.json', tint: 'rgba(46,107,80,0.1)', gold: false, go: () => setTab('tickets') },
                { label: 'Total Won', value: fmt(wonSun), sub: `${wonCount} ${wonCount === 1 ? 'win' : 'wins'} · USDT`, icon: 'trophy.png', lottie: '/lottie/premium1.json', tint: 'rgba(199,146,38,0.12)', gold: true, go: () => setTab('tickets') },
                { label: 'Points', value: String(profile?.points ?? 0), sub: overviewTier.cur.name, icon: 'gem.png', lottie: '/lottie/Star.json', tint: 'rgba(199,146,38,0.12)', gold: false, go: () => setTab('account') },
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
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>RECENT ACTIVITY</p>
                    <button onClick={() => setTab('wallet')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>View all →</button>
                  </div>
                  {recentTx.length === 0 ? (
                    <div className="px-5 py-10 text-center">
                      <p className="text-2xl mb-2">🪙</p>
                      <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>No activity yet</p>
                      <button onClick={() => setTab('wallet')} className="text-xs font-semibold px-4 py-2 rounded-lg" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.2)', cursor: 'pointer' }}>Deposit to get started</button>
                    </div>
                  ) : recentTx.map((tx, i) => {
                    const m = txMeta(tx.type)
                    const amtColor = m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
                    return (
                      <div key={tx.id} onClick={() => setReceipt(txToReceipt(tx))}
                        className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer' }}>
                        <TxIcon type={tx.type} m={m} />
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
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>LIVE ENTRIES</p>
                      <button onClick={() => setTab('tickets')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>All tickets →</button>
                    </div>
                    {liveEntries.map((t, i) => (
                      <div key={t.id} onClick={() => router.push(`/lottery/${t.lottery?.id}`)}
                        className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                        style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)', cursor: 'pointer' }}>
                        <LottieIcon src="/lottie/ticket2.json" style={{ width: 40, height: 40, flexShrink: 0 }} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{t.lottery?.title ?? 'Lottery'}</p>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>Ticket #{t.ticket_number}</p>
                        </div>
                        {t.lottery?.ends_at && <Countdown endsAt={t.lottery.ends_at} />}
                      </div>
                    ))}
                  </div>
                )}

                {/* my lotteries (creators) */}
                {isCreator && (
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between px-5 py-3.5" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>MY LOTTERIES</p>
                      <button onClick={() => setTab('manage')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>Manage →</button>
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
                        <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>You haven&apos;t hosted a lottery yet</p>
                        <button onClick={() => router.push('/create')} className="text-xs font-semibold px-4 py-2 rounded-lg" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>Create your first →</button>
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
                            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{l.tickets_sold} sold · {fmt(l.total_collected)} USDT collected</p>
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

                {/* membership */}
                {subStatus?.is_pro ? (
                  <div className="rounded-2xl p-5 relative overflow-hidden" style={{ background: 'linear-gradient(135deg,#1C3F2A 0%,#22513A 55%,#2E6B50 100%)', boxShadow: '0 18px 44px -24px rgba(28,63,42,0.7)' }}>
                    <div aria-hidden className="absolute pointer-events-none" style={{ top: 0, right: 0, width: 200, height: 200, background: 'radial-gradient(circle, rgba(232,197,120,0.2) 0%, transparent 70%)', transform: 'translate(28%,-30%)' }} />
                    <div className="relative">
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-xs font-semibold" style={{ color: 'rgba(255,255,255,0.7)', letterSpacing: '0.08em' }}>MEMBERSHIP</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A' }}>PRO</span>
                      </div>
                      <p className="text-base font-bold mb-1" style={{ color: '#fff' }}>Pro is active ✨</p>
                      <p className="text-xs mb-4" style={{ color: 'rgba(255,255,255,0.7)' }}>
                        {subExpires ? <>Expires {new Date(subExpires).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })} · <b style={{ color: '#E8C578' }}>{subDaysLeft} days left</b></> : 'Unlimited lotteries unlocked'}
                      </p>
                      <button onClick={() => router.push('/pro')} className="w-full py-2.5 rounded-xl text-sm font-semibold" style={{ background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', cursor: 'pointer' }}>Manage membership →</button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl p-5" style={{ background: 'linear-gradient(160deg,#FFFDF7,#FBF2D9)', border: '1px solid rgba(199,146,38,0.35)' }}>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>MEMBERSHIP</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ background: 'rgba(106,101,88,0.12)', color: 'var(--text-secondary)' }}>FREE</span>
                    </div>
                    <p className="text-sm font-bold mb-1" style={{ color: 'var(--text-primary)' }}>Unlock unlimited lotteries</p>
                    <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>{subUsed} of {subLimit || 5} free lotteries used this month</p>
                    <div className="h-2 rounded-full overflow-hidden mb-4" style={{ background: 'rgba(199,146,38,0.14)' }}>
                      <div className="h-full rounded-full" style={{ width: `${subUsagePct}%`, background: 'linear-gradient(90deg,#C79226,#E8C578)', transition: 'width .6s ease' }} />
                    </div>
                    <button onClick={() => router.push('/pro')} className="w-full py-2.5 rounded-xl text-sm font-bold" style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: 'pointer' }}>Upgrade to Pro →</button>
                  </div>
                )}

                {/* loyalty */}
                <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <LottieIcon src="/lottie/rewards.json" style={{ width: 26, height: 26 }} />
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>LOYALTY</span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold" style={{ background: `${overviewTier.cur.color}1f`, color: overviewTier.cur.color, border: `1px solid ${overviewTier.cur.color}44` }}>{overviewTier.cur.name}</span>
                  </div>
                  <div className="flex items-baseline gap-2 mb-3">
                    <span className="text-3xl font-bold tabular-nums" style={{ color: 'var(--accent)' }}>{profile?.points ?? 0}</span>
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>points</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden mb-1.5" style={{ background: 'var(--bg-input)' }}>
                    <div className="h-full rounded-full" style={{ width: `${overviewTier.pct}%`, background: `linear-gradient(90deg,${overviewTier.cur.color},#C79226)`, transition: 'width .6s ease' }} />
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {overviewTier.next ? <>{overviewTier.toNext} pts to <b style={{ color: 'var(--gold)' }}>{overviewTier.next.name}</b></> : <>Top tier reached — legend 👑</>}
                  </p>
                </div>

                {/* quick actions */}
                <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <span className="text-xs font-semibold block mb-3" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>QUICK ACTIONS</span>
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
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>DISCOVER LOTTERIES</p>
                  <button onClick={() => setTab('lotteries')} className="text-xs font-semibold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>Browse all →</button>
                </div>
                <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                  {discover.map(l => (
                    <LotteryCard key={l.id} id={l.id} title={l.title} description={l.description} status={l.status} type={l.type}
                      ticketPrice={l.ticket_price} ticketsSold={l.tickets_sold} totalCollected={l.total_collected} endsAt={l.ends_at}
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
                      <p className="text-xs font-semibold" style={{ color: 'rgba(255,255,255,0.6)', letterSpacing: '0.14em' }}>TOTAL BALANCE</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#7ee0a8' }} />
                        <span className="text-[11px]" style={{ color: 'rgba(255,255,255,0.55)' }}>live · on-chain</span>
                      </div>
                    </div>
                  </div>
                  <span className="text-[11px] px-2.5 py-1 rounded-full font-medium flex-shrink-0" style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.16)', color: '#fff' }}>USDT · TRC-20</span>
                </div>

                <div className="flex items-end gap-2 mb-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/icons/usdt.png" alt="" width={30} height={30} style={{ display: 'block', marginBottom: 7 }} />
                  <span className="font-bold tabular-nums leading-none" style={{ fontSize: 46, color: '#fff' }}>{onChainBalance !== null ? onChainBalance.usdt_balance.toFixed(2) : '—'}</span>
                  <span className="text-base font-medium mb-1.5" style={{ color: 'rgba(255,255,255,0.6)' }}>USDT</span>
                </div>
                <p className="text-xs" style={{ color: 'rgba(255,255,255,0.5)' }}>Available to spend &amp; withdraw</p>

                <div className="h-px my-5" style={{ background: 'rgba(255,255,255,0.12)' }} />

                {wallet ? (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex items-center justify-center rounded-xl flex-shrink-0" style={{ width: 38, height: 38, background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.14)' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/icons/tron.png" alt="TRX" width={22} height={22} style={{ display: 'block' }} />
                      </span>
                      <div>
                        <p className="text-sm font-semibold tabular-nums" style={{ color: '#fff' }}>
                          {onChainBalance ? onChainBalance.trx_balance.toFixed(2) : '0.00'}
                          <span className="text-xs font-normal ml-1" style={{ color: 'rgba(255,255,255,0.55)' }}>TRX</span>
                        </p>
                        <p className="text-[11px]" style={{ color: onChainBalance && onChainBalance.trx_balance < 10 ? '#ffc2b8' : 'rgba(255,255,255,0.5)' }}>
                          {onChainBalance && onChainBalance.trx_balance < 10 ? '⚠ Low gas — top up TRX' : 'Gas for network fees'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button onClick={copyAddress} className="px-3.5 py-2 rounded-xl text-xs font-semibold"
                        style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.18)', color: '#fff', cursor: 'pointer' }}>
                        {copied ? '✓ Copied' : '⧉ Copy address'}
                      </button>
                      <button onClick={() => setWithdrawOpen(true)}
                        className="px-4 py-2 rounded-xl text-xs font-bold"
                        style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', border: '1px solid rgba(232,197,120,0.5)', color: '#1C3F2A', cursor: 'pointer' }}>
                        ↑ Withdraw
                      </button>
                    </div>
                  </div>
                ) : (
                  <button onClick={handleCreateWallet} disabled={creating} className="w-full rounded-xl py-3 text-sm font-bold"
                    style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: creating ? 'not-allowed' : 'pointer', opacity: creating ? 0.7 : 1 }}>
                    {creating ? '⏳ Creating…' : '+ Create Wallet'}
                  </button>
                )}
              </div>
            </div>

            {wallet && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* ── LEFT: receive + withdraw ── */}
                <div className="lg:col-span-5 space-y-5">
                  <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between mb-4">
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>DEPOSIT · RECEIVE</p>
                      <span className="text-[11px] px-2 py-0.5 rounded-md" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.18)' }}>TRON Nile</span>
                    </div>
                    <div className="flex justify-center mb-4">
                      <div style={{ background: '#fff', padding: 14, borderRadius: 18, border: '1px solid var(--border)', boxShadow: '0 10px 26px -16px rgba(0,0,0,0.3)' }}>
                        <QRCodeSVG value={wallet.deposit_address} size={150} level="M" fgColor="#1C3F2A" bgColor="#ffffff" />
                      </div>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl px-3 py-2.5" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                      <span className="text-xs font-mono flex-1 truncate" title={wallet.deposit_address}>{wallet.deposit_address}</span>
                      <button onClick={copyAddress} className="text-xs px-3 py-1.5 rounded-lg flex-shrink-0 font-medium"
                        style={{ background: copied ? 'rgba(46,107,80,0.15)' : 'var(--accent)', color: copied ? 'var(--success)' : '#fff', border: `1px solid ${copied ? 'rgba(46,107,80,0.3)' : 'var(--accent)'}`, cursor: 'pointer' }}>
                        {copied ? '✓' : 'Copy'}
                      </button>
                    </div>
                    <div className="flex items-start gap-2 mt-3 rounded-xl px-3 py-2.5" style={{ background: 'rgba(199,146,38,0.06)', border: '1px solid rgba(199,146,38,0.18)' }}>
                      <span className="text-sm leading-none mt-0.5">🛡️</span>
                      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        Send only <b style={{ color: 'var(--text-primary)' }}>USDT (TRC-20)</b> or <b style={{ color: 'var(--text-primary)' }}>TRX</b> on the <b style={{ color: 'var(--text-primary)' }}>TRON</b> network to this address. Other assets or networks may be lost permanently.
                      </p>
                    </div>
                  </div>
                </div>

                {/* ── RIGHT: activity ── */}
                <div className="lg:col-span-7 space-y-5">
                  <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>ACTIVITY</p>
                      <div className="flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                        <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>realtime</span>
                      </div>
                    </div>
                    {transactions.length === 0 ? (
                      <div className="py-12 text-center">
                        <p className="text-2xl mb-2">🪙</p>
                        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No transactions yet</p>
                      </div>
                    ) : transactions.map((tx, i) => {
                      const m = txMeta(tx.type)
                      const amtColor = m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
                      return (
                        <div key={tx.id} onClick={() => setReceipt(txToReceipt(tx))}
                          className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                          style={{ borderBottom: i < transactions.length - 1 ? '1px solid var(--border)' : 'none', cursor: 'pointer' }}>
                          <TxIcon type={tx.type} m={m} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{m.label}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md" style={{ background: tx.status === 'completed' ? 'rgba(46,107,80,0.12)' : 'rgba(199,146,38,0.14)', color: tx.status === 'completed' ? 'var(--success)' : 'var(--gold)' }}>{tx.status}</span>
                            </div>
                            <p className="text-[11px] mt-0.5 font-mono truncate" style={{ color: 'var(--text-secondary)' }}>{tx.tx_hash ? shortHash(tx.tx_hash) : (tx.note || '—')}</p>
                            <p className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>{fmtDate(tx.created_at)}</p>
                          </div>
                          <div className="text-right flex-shrink-0">
                            <p className="text-sm font-bold tabular-nums" style={{ color: amtColor }}>{m.positive ? '+' : '-'}{(tx.amount / 1_000_000).toFixed(m.neutral ? 4 : 2)}</p>
                            <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{tx.currency || 'USDT'}</p>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {trxTransactions.length > 0 && (
                    <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                      <div className="px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
                        <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>TRX · GAS HISTORY</p>
                      </div>
                      {trxTransactions.map((tx, i) => (
                        <div key={tx.tx_hash} onClick={() => setReceipt({
                          status: 'success', title: tx.type === 'in' ? 'Received TRX' : 'Sent TRX', asset: 'TRX',
                          amount: tx.amount_trx, direction: tx.type === 'in' ? 'in' : 'out', from: tx.from, to: tx.to,
                          txHash: tx.tx_hash, network: 'TRON (Nile)', date: new Date(tx.timestamp).toISOString(),
                        })}
                          className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                          style={{ borderBottom: i < trxTransactions.length - 1 ? '1px solid var(--border)' : 'none', cursor: 'pointer' }}>
                          <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 text-sm"
                            style={{ background: tx.type === 'in' ? 'rgba(199,146,38,0.12)' : 'rgba(192,73,47,0.08)' }}>{tx.type === 'in' ? '↓' : '↑'}</div>
                          <div className="flex-1 min-w-0">
                            <span className="text-sm font-medium">{tx.type === 'in' ? 'Received' : 'Sent'} TRX</span>
                            <p className="text-[11px] font-mono truncate" style={{ color: 'var(--text-secondary)' }}>{tx.tx_hash.slice(0, 8)}...{tx.tx_hash.slice(-6)}</p>
                            <p className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>{new Date(tx.timestamp).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
                          </div>
                          <div className="text-right flex-shrink-0">
                            <p className="text-sm font-bold tabular-nums" style={{ color: tx.type === 'in' ? 'var(--gold)' : 'var(--error)' }}>{tx.type === 'in' ? '+' : '-'}{tx.amount_trx.toFixed(2)}</p>
                            <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>TRX</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'lotteries' && (
          <div className="space-y-4 max-w-6xl mx-auto">
            <p className="text-xs font-medium px-1" style={{ color: 'var(--text-secondary)' }}>BROWSE LOTTERIES</p>
            <LotteryFilterBar value={lotteryFilters} onChange={setLotteryFilters} resultCount={filteredActive.length} showCreator />
            {activeLotteries.length === 0 ? (
              <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No lotteries yet</p>
              </div>
            ) : filteredActive.length === 0 ? (
              <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-2xl mb-2">🔍</p>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No lotteries match your filters</p>
              </div>
            ) : (
              <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                {filteredActive.map(l => (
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
                    endsAt={l.ends_at}
                    coverImage={l.cover_image}
                    onClick={() => router.push(`/lottery/${l.id}`)}
                    footer={buyFooter(l)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'tickets' && (
          <div className="space-y-5 max-w-2xl mx-auto">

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
                      <p className="text-sm font-bold" style={{ color: '#fff', letterSpacing: '0.14em' }}>MY TICKETS</p>
                      <p className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>Your entries across every lottery</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { label: 'Total', value: String(myTickets.length), sub: myTickets.length === 1 ? 'ticket' : 'tickets', gold: false },
                      { label: 'In Play', value: String(liveCount), sub: 'live now', gold: false },
                      { label: 'Wins', value: String(wonCount), sub: wonCount === 1 ? 'win' : 'wins', gold: false },
                      { label: 'Won', value: fmt(wonSun), sub: 'USDT', gold: true },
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
                    <span className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>Total spent on entries</span>
                    <span className="text-sm font-semibold flex items-center gap-1" style={{ color: '#fff' }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/icons/usdt.png" alt="USDT" width={14} height={14} style={{ display: 'block' }} /> {fmt(spentSun)}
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
                  <p className="text-xs font-bold" style={{ color: 'var(--gold)', letterSpacing: '0.08em' }}>PRIZE READY TO CLAIM</p>
                </div>
                {pendingClaims.map(claim => (
                  <div key={claim.id} className="flex items-center gap-4 px-5 py-4">
                    <div className="text-2xl flex-shrink-0">🏆</div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{claim.lottery?.title ?? 'Lottery'}</p>
                      <p className="text-xs flex items-center gap-1" style={{ color: 'var(--gold)' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/icons/usdt.png" alt="" width={12} height={12} style={{ display: 'block' }} />
                        {(claim.prize_amount / 1_000_000).toFixed(2)} waiting for you
                      </p>
                    </div>
                    <button onClick={() => handleClaim(claim.id)} disabled={claimingId === claim.id}
                      className="px-4 py-2 rounded-xl text-sm font-semibold flex-shrink-0"
                      style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: claimingId === claim.id ? 'not-allowed' : 'pointer', opacity: claimingId === claim.id ? 0.7 : 1 }}>
                      {claimingId === claim.id ? '⏳ …' : 'Claim now'}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* ── Filter pills ── */}
            {myTickets.length > 0 && (
              <div className="flex items-center gap-2">
                {(['all', 'active', 'completed'] as const).map(f => {
                  const count = f === 'all' ? myTickets.length : f === 'active' ? liveCount : myTickets.length - liveCount
                  const on = ticketFilter === f
                  return (
                    <button key={f} onClick={() => setTicketFilter(f)}
                      className="px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors"
                      style={on
                        ? { background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)', cursor: 'pointer' }
                        : { background: 'var(--bg-card)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                      {f === 'all' ? 'All' : f === 'active' ? 'Active' : 'Ended'}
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
              <div className="rounded-3xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)' }}>
                <div className="text-4xl mb-3">🎫</div>
                <p className="font-semibold mb-1">No tickets yet</p>
                <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>Join a lottery to get your first ticket and a shot at the prize pool.</p>
                <button onClick={() => setTab('lotteries')} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>Browse Lotteries →</button>
              </div>
            ) : filteredTickets.length === 0 ? (
              <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-2xl mb-2">🔍</p>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No {ticketFilter === 'active' ? 'active' : 'ended'} tickets</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredTickets.map(t => {
                  const st = t.lottery?.status ?? 'active'
                  const live = isLive(st)
                  const win = t.lottery?.id ? myWins[t.lottery.id] : undefined
                  const sty = statusStyle(st)
                  return (
                    <div key={t.id} onClick={() => router.push(`/lottery/${t.lottery?.id}`)}
                      className="group rounded-2xl p-4"
                      style={{ background: 'var(--bg-card)', border: `1px solid ${win ? 'rgba(199,146,38,0.35)' : 'var(--border)'}`, cursor: 'pointer' }}>
                      <div className="flex items-center gap-4">
                        {/* ticket icon (animated) */}
                        <LottieIcon src="/lottie/ticket2.json" style={{ width: 54, height: 54, flexShrink: 0 }} />
                        {/* identity + meta */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md flex-shrink-0" style={{ background: 'rgba(46,107,80,0.12)', color: 'var(--accent)' }}>#{t.ticket_number}</span>
                            <p className="font-semibold truncate">{t.lottery?.title ?? 'Lottery'}</p>
                          </div>
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src="/icons/usdt.png" alt="" width={11} height={11} style={{ display: 'block' }} />
                              {fmt(t.lottery?.ticket_price ?? 0)}
                            </span>
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)', opacity: 0.4 }}>•</span>
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{fmtDate(t.purchased_at)}</span>
                            {live && t.lottery?.ends_at && (
                              <Countdown endsAt={t.lottery.ends_at} />
                            )}
                          </div>
                        </div>
                        {/* status + chevron */}
                        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                          <span className="text-[11px] px-2 py-0.5 rounded-lg font-medium" style={{ background: sty.bg, color: sty.color }}>{sty.label}</span>
                          <span className="transition-transform group-hover:translate-x-0.5" style={{ color: 'var(--text-secondary)', opacity: 0.4 }}>→</span>
                        </div>
                      </div>
                      {/* win banner */}
                      {win && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-xl" style={{ marginTop: 12, background: 'linear-gradient(90deg, rgba(199,146,38,0.13), rgba(199,146,38,0.02))', border: '1px solid rgba(199,146,38,0.25)' }}>
                          <span className="text-base leading-none">{placeMedal(win.place)}</span>
                          <span className="text-xs font-semibold" style={{ color: 'var(--gold)' }}>You won {placeLabel(win.place)} place</span>
                          <span className="ml-auto text-sm font-bold flex items-center gap-1" style={{ color: 'var(--gold)' }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/icons/usdt.png" alt="" width={13} height={13} style={{ display: 'block' }} />
                            +{fmt(win.prize_amount)}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'account' && profile && (
          <AccountTab profile={profile} hasWallet={!!wallet} onUpdated={loadData} isPro={!!subStatus?.is_pro} />
        )}

        {tab === 'create' && isCreator && (
          <div className="rounded-2xl p-6 max-w-lg mx-auto" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <p className="font-semibold mb-1">Create Lottery</p>
            <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>3-step process to launch your lottery</p>
            <div className="space-y-3">
              {[{ step: 1, title: 'Basic Info', desc: 'Title, description, category' }, { step: 2, title: 'Type', desc: 'Time-based or Target-based' }, { step: 3, title: 'Config & Publish', desc: 'Price, winners, schedule' }].map(s => (
                <div key={s.step} className="flex items-center gap-4 p-4 rounded-xl" style={{ background: 'rgba(46, 107, 80,0.03)', border: '1px solid var(--border)' }}>
                  <div className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>{s.step}</div>
                  <div><p className="text-sm font-medium">{s.title}</p><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{s.desc}</p></div>
                </div>
              ))}
            </div>
            <button onClick={() => router.push('/create')} className="w-full mt-6 py-3 rounded-xl text-sm font-semibold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>Start Creating →</button>
          </div>
        )}

        {tab === 'manage' && isCreator && (
          <div className="space-y-4 max-w-6xl mx-auto">
            <p className="text-xs font-medium px-1" style={{ color: 'var(--text-secondary)' }}>MY LOTTERIES</p>
            {myLotteries.length === 0 ? (
              <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-2xl mb-2">📋</p>
                <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>No lotteries yet</p>
                <button onClick={() => setTab('create')} className="text-sm px-4 py-2 rounded-lg" style={{ background: 'rgba(46, 107, 80,0.15)', color: 'var(--accent)', border: '1px solid rgba(46, 107, 80,0.3)', cursor: 'pointer' }}>Create your first lottery</button>
              </div>
            ) : (
              <>
                <LotteryFilterBar value={manageFilters} onChange={setManageFilters} resultCount={filteredMine.length} />
                {filteredMine.length === 0 ? (
                  <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <p className="text-2xl mb-2">🔍</p>
                    <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No lotteries match your filters</p>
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

      <ConfirmDialog
        open={!!confirmBuy}
        title="Confirm Purchase"
        message={confirmBuy && <>You&apos;re buying <strong>1 ticket</strong> for <strong style={{ color: 'var(--accent)' }}>{fmt(confirmBuy.price)} USDT</strong>.<br />Requires ~10 TRX for the network fee.</>}
        confirmLabel="Buy Ticket"
        cancelLabel="Cancel"
        loading={!!confirmBuy && buyingId === confirmBuy.id}
        icon={
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/icons/ticket.png" alt="" width={40} height={40} />
        }
        onConfirm={handleBuyTicket}
        onCancel={() => setConfirmBuy(null)}
      />

      {withdrawOpen && (
        <WithdrawModal
          onClose={() => setWithdrawOpen(false)}
          walletAddress={wallet?.deposit_address ?? ''}
          usdtBalance={onChainBalance?.usdt_balance ?? 0}
          trxBalance={onChainBalance?.trx_balance ?? 0}
          onResult={handleWithdrawResult}
        />
      )}

      <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />

    </div>
  )
}
