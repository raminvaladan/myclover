'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import LotteryComments from '@/components/ui/LotteryComments'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import LottieIcon from '@/components/LottieIcon'
import LotteryStatsChart from '@/components/ui/LotteryStatsChart'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import { proUsernameSet } from '@/lib/pro'
import { explorerTxUrl, networkFromDbValue } from '@/lib/network'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { QRCodeSVG } from 'qrcode.react'

const NATIVE_ICON = '/icons/tron.png' // native-coin glyph (TRON art; other chains fall back to the symbol text)
const LOTTIE_RUNNING = '/lottie/lottery_time.json'
const LOTTIE_CLOSED = '/lottie/closed.json'
const LOTTIE_BUY = '/lottie/buy_ticket.json'
const LOTTIE_COINS = '/lottie/coinsbox.json'
const LOTTIE_PREMIUM = '/lottie/Premium.json'
const LOTTIE_PREMIUM1 = '/lottie/premium1.json'
const LOTTIE_REWARDS = '/lottie/rewards.json'

// rank medallion — the brand clover (logo-black) used as an alpha mask so it
// takes a per-rank metallic gradient: gold · silver · copper · green (4th+).
function rankGradient(place: number): string {
  if (place === 1) return 'linear-gradient(135deg,#F7E08A,#C79226)'
  if (place === 2) return 'linear-gradient(135deg,#EDEEF2,#9BA1AC)'
  if (place === 3) return 'linear-gradient(135deg,#E7A977,#A85C2E)'
  return 'linear-gradient(135deg,#3E8C68,#1C3F2A)'
}
// translucent ring colour that echoes each rank's metal — used by the winners medallions
function rankRing(place: number): string {
  if (place === 1) return 'rgba(232,197,120,0.55)'
  if (place === 2) return 'rgba(203,206,214,0.50)'
  if (place === 3) return 'rgba(214,140,90,0.50)'
  return 'rgba(62,140,104,0.50)'
}
function RankLogo({ place, size = 26 }: { place: number; size?: number }) {
  return (
    <div aria-hidden style={{
      width: size, height: size, flexShrink: 0,
      background: rankGradient(place),
      WebkitMaskImage: 'url(/logo-black.png)', maskImage: 'url(/logo-black.png)',
      WebkitMaskSize: 'contain', maskSize: 'contain',
      WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
      WebkitMaskPosition: 'center', maskPosition: 'center',
    }} />
  )
}

interface Lottery {
  id: string
  title: string
  description: string
  status: string
  type: string
  ticket_price: number
  tickets_sold: number
  max_tickets: number | null
  winner_count: number
  winners_config: { place: number; percent: number }[]
  ends_at: string
  total_collected: number
  lottery_wallet_address: string
  share_code: string
  creator_id: string
  winners_percent: number
  platform_fee_percent: number
  creator_fee_percent: number
  creator: { username: string; display_name?: string | null; avatar_url?: string | null } | null
  category: { name: string; icon: string } | null
  cover_image: string | null
  views: number
}

interface OnChainTx {
  tx_hash: string
  from: string
  to: string
  amount_native: number
  timestamp: number
  direction: 'in' | 'out'
  counterparty_address: string
  counterparty_username: string | null
  counterparty_display_name: string | null
  counterparty_avatar_url: string | null
  is_platform_user: boolean
  counterparty_label: string | null
  sender_username: string | null
}

interface LotteryWalletData {
  native_balance: number
  native_symbol: string
  transactions: OnChainTx[]
  unique_participants: number
  network?: string
}

interface LotteryWinner {
  place: number
  percent: number
  prize_amount: number
  prize_percent: number
  tx_hash: string | null
  draw_pool: string
  user: { username: string; display_name?: string | null; avatar_url?: string | null } | null
}

// ── presentational helpers (module scope so they're defined once) ──────────
const pad = (n: number) => String(n).padStart(2, '0')

function CountdownUnit({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col items-center" style={{ flex: 1, maxWidth: 64 }}>
      <div
        className="w-full rounded-lg flex items-center justify-center font-bold tabular-nums"
        style={{
          padding: '7px 0',
          fontSize: 22,
          color: '#fff',
          background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.15), 0 2px 6px rgba(28,63,42,0.22)',
          letterSpacing: 0.5,
        }}
      >
        {pad(value)}
      </div>
      <span style={{ fontSize: 9, fontWeight: 600, letterSpacing: 0.7, color: 'var(--text-secondary)', textTransform: 'uppercase', marginTop: 4 }}>
        {label}
      </span>
    </div>
  )
}

function Sep() {
  return <span className="font-bold pb-4" style={{ fontSize: 18, color: 'var(--gold)' }}>:</span>
}

// Ticket price is denominated in USD (native-coin-only: the buyer pays the live-rate native equivalent).
function UsdAmount({ n, size = 14, bold = true }: { n: number; size?: number; bold?: boolean }) {
  return (
    <span className="inline-flex items-center tabular-nums" style={{ fontSize: size, fontWeight: bold ? 700 : 500 }}>
      ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  )
}

// Prize pool / collected / balances / on-chain amounts settle in the chain's NATIVE coin.
function NativeAmount({ n, symbol, size = 14, bold = true }: { n: number; symbol: string; size?: number; bold?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" style={{ fontSize: size, fontWeight: bold ? 700 : 500 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={NATIVE_ICON} alt="" width={size + 2} height={size + 2} style={{ display: 'block' }} />
      {n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      <span style={{ fontSize: Math.max(9, size - 4), fontWeight: 500, color: 'var(--text-secondary)' }}>{symbol}</span>
    </span>
  )
}

export default function LotteryDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const t = useTranslations('lottery')
  const tCard = useTranslations('lotteryCard')
  const tStatus = useTranslations('status')
  const tBuy = useTranslations('dashboard.buy')
  const tConfirm = useTranslations('dashboard.confirmBuy')
  const tCommon = useTranslations('common')
  const locale = useLocale()
  const intlLocale = locale === 'en' ? 'en-US' : locale
  const STATUS_KEYS = new Set(['active', 'drawing', 'completed', 'cancelled', 'draft', 'closed'])
  const statusLabel = (s: string) => STATUS_KEYS.has(s) ? tStatus(s) : s
  const [lottery, setLottery] = useState<Lottery | null>(null)
  const [walletData, setWalletData] = useState<LotteryWalletData | null>(null)
  const [winners, setWinners] = useState<LotteryWinner[]>([])
  const [proNames, setProNames] = useState<Set<string>>(new Set())
  const [authUserId, setAuthUserId] = useState('')
  const [hasTicket, setHasTicket] = useState(false)
  const [loading, setLoading] = useState(true)
  const [walletLoading, setWalletLoading] = useState(true)
  const [buying, setBuying] = useState(false)
  const [buyError, setBuyError] = useState('')
  const [buySuccess, setBuySuccess] = useState(false)
  const [confirming, setConfirming] = useState(false) // Phase 3c: payment queued, awaiting on-chain settle
  const [confirmOpen, setConfirmOpen] = useState(false) // buy-confirm dialog (shows the live coin amount)
  const [buyQuote, setBuyQuote] = useState<{ amount: number; symbol: string } | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCode, setCopiedCode] = useState(false)
  const [origin, setOrigin] = useState('')
  const [now, setNow] = useState(() => Date.now())

  // absolute origin for the shareable referral link (client only → avoids hydration mismatch)
  useEffect(() => { setOrigin(window.location.origin) }, [])

  // count a page view once per browser session per lottery
  useEffect(() => {
    if (!id) return
    const key = `lv:${id}`
    try {
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(key, '1')
    } catch { /* sessionStorage unavailable — count anyway */ }
    fetch('/api/lottery-view', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }).catch(() => {})
  }, [id])

  // Timer to update timeLeft every second
  useEffect(() => {
    if (!lottery?.ends_at) return
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [lottery?.ends_at])

  const loadOnChain = async (address: string) => {
    setWalletLoading(true)
    try {
      const res = await fetch(`/api/lottery-wallet?address=${address}`)
      const data = await res.json()
      setWalletData(data)
    } catch { }
    finally { setWalletLoading(false) }
  }

  const loadLottery = useCallback(async () => {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      setAuthUserId(user.id)
      fetch(`/api/check-ticket?lottery_id=${id}`)
        .then(r => r.json())
        .then(d => setHasTicket(d.has_ticket))
        .catch(() => {})
    }

    const res = await fetch(`/api/lottery-detail?id=${id}`)
    const data = res.ok ? await res.json() : null

    setLottery(data)
    if (data?.winners?.length > 0) setWinners(data.winners)
    setLoading(false)

    if (data?.lottery_wallet_address) {
      await loadOnChain(data.lottery_wallet_address)
    }
  }, [id])

  // Wrap loadLottery call to avoid useEffect setState warning
  const loadLotteryRef = useRef(loadLottery)
  useEffect(() => { loadLotteryRef.current() }, [])
  useEffect(() => { loadLotteryRef.current = loadLottery }, [loadLottery])

  useEffect(() => {
    const addr = lottery?.lottery_wallet_address
    if (!addr) return
    // Poll the on-chain pool only while the tab is visible, every 30s. The server-side
    // cache + single-flight collapse all viewers of this lottery into ~one upstream call
    // per window; refresh immediately when the tab regains focus so it never looks stale.
    const tick = () => { if (document.visibilityState === 'visible') loadOnChain(addr) }
    const interval = setInterval(tick, 30_000)
    const onVisible = () => { if (document.visibilityState === 'visible') loadOnChain(addr) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [lottery?.lottery_wallet_address])

  // gold tick next to Pro members shown on this page (host, winners, on-chain counterparties)
  useEffect(() => {
    const names = [
      lottery?.creator?.username,
      ...winners.map(w => w.user?.username),
      ...(walletData?.transactions ?? []).map(t => t.counterparty_username),
    ]
    if (names.filter(Boolean).length === 0) return
    let alive = true
    proUsernameSet(names).then(set => { if (alive && set.size) setProNames(set) })
    return () => { alive = false }
  }, [lottery, winners, walletData])

  // open the buy-confirm dialog + fetch the live coin amount ("≈ X TRX"). The purchase itself runs in
  // handleBuy (the dialog's confirm action) — this just guards + shows what the ticket costs in coin.
  const requestBuy = () => {
    if (!authUserId) { router.push('/login'); return }
    if (lottery?.creator_id === authUserId) { setBuyError(tBuy('cannotBuyOwn')); return }
    setBuyError('')
    setConfirmOpen(true)
    setBuyQuote(null); setQuoteLoading(true)
    fetch(`/api/lottery/${id}/quote`)
      .then(r => r.ok ? r.json() : null)
      .then(q => { if (q && typeof q.native_amount === 'number') setBuyQuote({ amount: q.native_amount, symbol: q.native_symbol }) })
      .catch(() => {})
      .finally(() => setQuoteLoading(false))
  }

  const handleBuy = async () => {
    if (!authUserId) { router.push('/login'); return }
    if (lottery?.creator_id === authUserId) {
      setBuyError(tBuy('cannotBuyOwn'))
      return
    }
    setConfirmOpen(false); setBuyQuote(null)
    setBuying(true)
    setBuyError('')
    try {
      const res = await fetch(`/api/lottery/${id}/tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || t('buyFailed'))

      // Phase 3c: payment runs on the queue. The response is "processing" with a reserved
      // ticket id — the slot is held; poll until it activates (or is released on failure).
      const ticketId = data?.ticket?.id
      if (data?.status === 'processing' && ticketId) {
        setHasTicket(true)
        setConfirming(true)
        void pollTicketStatus(ticketId) // fire-and-forget; don't block the button
      } else {
        // back-compat: a fully-synchronous success
        setBuySuccess(true)
        setHasTicket(true)
        setTimeout(() => { setBuySuccess(false); loadLottery() }, 4000)
      }
    } catch (e: unknown) {
      setBuyError((e as Error).message)
    } finally {
      setBuying(false)
    }
  }

  // Poll a queued ticket payment until it settles (Phase 3c): reserved → active (done) or
  // gone (released after a payment failure). Times out gracefully — the worker may still
  // finish, and loadLottery will reflect the final state.
  const pollTicketStatus = async (ticketId: string) => {
    const deadline = Date.now() + 90_000
    // Check quickly at first (settlement is usually ~5–8s), then settle into a steady 2s cadence so the
    // "Processing…" state clears as soon as the worker finalizes — instead of lagging a fixed 3s behind.
    let wait = 1000
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, wait))
      wait = 2000
      try {
        const r = await fetch(`/api/lottery/ticket/${ticketId}/status`)
        if (!r.ok) continue
        const s = await r.json()
        if (s.status === 'active') {
          setConfirming(false)
          setBuySuccess(true)
          setTimeout(() => { setBuySuccess(false); loadLottery() }, 4000)
          return
        }
        if (s.status === 'gone') {
          setConfirming(false)
          setHasTicket(false)
          setBuyError(t('buyFailed'))
          return
        }
      } catch { /* transient — keep polling */ }
    }
    setConfirming(false)
    loadLottery()
  }

  const copyAddr = () => {
    if (!lottery?.lottery_wallet_address) return
    navigator.clipboard.writeText(lottery.lottery_wallet_address)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const fmt = (sun: number) => (sun / 1_000_000).toFixed(2)
  const shortAddr = (a: string) => a ? `${a.slice(0, 10)}...${a.slice(-8)}` : '—'
  const shortHash = (h: string) => h ? `${h.slice(0, 8)}...${h.slice(-6)}` : '—'
  const fmtDate = (ts: number) => new Date(ts).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  const fmtFull = (iso: string) => iso
    ? new Date(iso).toLocaleString(intlLocale, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '—'

  // d/h/m/s countdown (matches the LotteryCard rhythm)
  const cd = (() => {
    if (!lottery?.ends_at) return { d: 0, h: 0, m: 0, s: 0, ended: true }
    const diff = new Date(lottery.ends_at).getTime() - now
    if (diff <= 0) return { d: 0, h: 0, m: 0, s: 0, ended: true }
    return {
      d: Math.floor(diff / 86_400_000),
      h: Math.floor((diff % 86_400_000) / 3_600_000),
      m: Math.floor((diff % 3_600_000) / 60_000),
      s: Math.floor((diff % 60_000) / 1000),
      ended: false,
    }
  })()

  const isOwn = lottery?.creator_id === authUserId
  const isTimeBased = lottery?.type === 'time_based'
  const isClosed = lottery ? (lottery.status !== 'active' || cd.ended) : false
  // defensive: the wallet service may be down or return an error object without
  // the expected shape — fall back to DB values rather than crashing the page.
  const nativeBal = typeof walletData?.native_balance === 'number' ? walletData.native_balance : null
  const nativeSymbol = walletData?.native_symbol || PLATFORM_NATIVE_SYMBOL
  const txs = Array.isArray(walletData?.transactions) ? walletData.transactions : []
  const chainNet = networkFromDbValue(walletData?.network)
  const participants = typeof walletData?.unique_participants === 'number' ? walletData.unique_participants : null
  const collected = nativeBal != null ? nativeBal : lottery ? lottery.total_collected / 1_000_000 : 0
  const prizePool = lottery ? collected * (lottery.winners_percent / 100) : 0
  const platformCut = lottery ? collected * (lottery.platform_fee_percent / 100) : 0
  const creatorCut = lottery ? collected * (lottery.creator_fee_percent / 100) : 0

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-primary)' }}>
      <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
    </div>
  )
  if (!lottery) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-primary)' }}>
      <p style={{ color: 'var(--text-secondary)' }}>{t('notFound')}</p>
    </div>
  )

  // referral — derived automatically from the lottery's share_code (set at creation)
  const refCode = lottery.share_code || lottery.id
  const refLink = origin ? `${origin}/lottery/${lottery.id}?ref=${refCode}` : ''
  const copyLink = () => {
    if (!refLink) return
    navigator.clipboard.writeText(refLink)
    setCopiedLink(true)
    setTimeout(() => setCopiedLink(false), 2000)
  }
  const copyCode = () => {
    navigator.clipboard.writeText(refCode)
    setCopiedCode(true)
    setTimeout(() => setCopiedCode(false), 2000)
  }

  // shared tile renderer for the right-rail key stats
  const tiles: { label: string; node: React.ReactNode; tint?: 'gold' | 'green' }[] = [
    { label: t('ticketPrice'), node: <UsdAmount n={Number(fmt(lottery.ticket_price))} size={15} /> },
    { label: t('ticketsSold'), node: <span className="font-bold" style={{ fontSize: 15 }}>{lottery.tickets_sold}{lottery.max_tickets ? ` / ${lottery.max_tickets}` : ''}</span> },
    { label: t('participants'), node: <span className="font-bold" style={{ fontSize: 15 }}>{participants ?? '—'}</span> },
    { label: t('winners'), node: <span className="font-bold" style={{ fontSize: 15 }}>{lottery.winner_count}</span> },
  ]

  return (
    <div className="min-h-screen pb-10" style={{ background: 'var(--bg-primary)' }}>

      {/* Header (paddingRight clears the dashboard's floating chat/notification icons) */}
      <div className="sticky top-0 z-10 py-3 flex items-center gap-3"
        style={{ background: 'rgba(246,244,237,0.85)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)', paddingLeft: 16, paddingRight: 16 }}>
        <button onClick={() => router.back()} className="text-sm px-3 py-1.5 rounded-lg transition-colors flex-shrink-0"
          style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          {t('back')}
        </button>
        <h1 className="font-semibold truncate text-sm" style={{ minWidth: 0, maxWidth: '55%' }}>{lottery.title}</h1>
        <span className="text-xs px-2.5 py-1 rounded-full flex-shrink-0 inline-flex items-center gap-1.5"
          style={{ background: lottery.status === 'active' ? 'rgba(46,107,80,0.12)' : 'rgba(106,101,88,0.12)', color: lottery.status === 'active' ? 'var(--success)' : 'var(--text-secondary)', border: `1px solid ${lottery.status === 'active' ? 'rgba(46,107,80,0.3)' : 'var(--border)'}` }}>
          {lottery.status === 'active' && <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />}
          {statusLabel(lottery.status)}
        </span>
        {/* keep the right side empty so the floating top bar (Get Premium etc.) has nothing to overlap */}
        <div style={{ flex: 1 }} />
      </div>

      <div className="max-w-5xl mx-auto px-4 pt-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">

          {/* ════════ LEFT: the Ticket ════════ */}
          <div className="lg:col-span-7 space-y-5">

            {/* ── Ticket hero ── */}
            <div className="rounded-3xl overflow-hidden relative"
              style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(28,63,42,0.04), 0 14px 40px rgba(28,63,42,0.09)' }}>

              {/* cover */}
              <div className="relative" style={{ height: 240 }}>
                {lottery.cover_image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={lottery.cover_image} alt={lottery.title}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: isClosed ? 'grayscale(0.5) brightness(0.93)' : 'none' }} />
                ) : (
                  <div style={{ width: '100%', height: '100%', background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }} />
                )}
                <div className="absolute inset-0 pointer-events-none"
                  style={{ background: 'linear-gradient(180deg, rgba(26,24,20,0.45) 0%, transparent 32%, transparent 70%, rgba(26,24,20,0.30) 100%)' }} />

                {/* draw date pill */}
                <div className="absolute top-3 left-3">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(26,24,20,0.6)', backdropFilter: 'blur(6px)', color: '#fff', border: '1px solid rgba(255,255,255,0.18)' }}>
                    🗓 {fmtFull(lottery.ends_at)}
                  </span>
                </div>

                {/* type badge */}
                <div className="absolute bottom-3 left-3">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(199,146,38,0.92)', color: '#1A1814', border: '1px solid rgba(255,255,255,0.25)' }}>
                    {isTimeBased ? tCard('timeBased') : tCard('targetBased')}
                  </span>
                </div>
                {lottery.category && (
                  <div className="absolute bottom-3 right-3">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
                      style={{ background: 'rgba(255,255,255,0.92)', color: 'var(--text-primary)', backdropFilter: 'blur(6px)' }}>
                      {lottery.category.icon} {lottery.category.name}
                    </span>
                  </div>
                )}
              </div>

              {/* perforation fold — notches bite the ticket edge right at the cover/body seam
                  (card is overflow-hidden, so the ivory circles clip to clean semicircular cut-outs) */}
              <div className="relative" style={{ height: 0 }}>
                <div className="absolute rounded-full"
                  style={{ width: 24, height: 24, background: 'var(--bg-primary)', left: -12, top: -12 }} />
                <div className="absolute rounded-full"
                  style={{ width: 24, height: 24, background: 'var(--bg-primary)', right: -12, top: -12 }} />
                <div className="absolute" style={{ left: 14, right: 14, top: -1, borderTop: '2px dashed var(--border)' }} />
              </div>

              {/* body */}
              <div className="px-5 pb-5 pt-4">
                <h2 className="font-bold leading-tight" style={{ fontSize: 22 }}>{lottery.title}</h2>
                {lottery.description && (
                  <p className="text-sm mt-2" style={{ color: 'var(--text-secondary)', lineHeight: 1.55 }}>{lottery.description}</p>
                )}

                {/* countdown */}
                <div className="rounded-2xl mt-4 px-4 py-3 flex items-center gap-3"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                  <LottieIcon src={isClosed ? LOTTIE_CLOSED : LOTTIE_RUNNING}
                    style={{ width: 52, height: 52, flexShrink: 0 }} loop={!isClosed} />
                  {isClosed ? (
                    <div className="flex-1">
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{tCard('thisLotteryIs')}</p>
                      <p className="font-bold" style={{ fontSize: 18 }}>{tStatus('closed')}</p>
                    </div>
                  ) : (
                    <div className="flex-1">
                      <p className="mb-1.5 font-medium" style={{ fontSize: 9, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                        {isTimeBased ? tCard('timeRemaining') : tCard('drawClosesIn')}
                      </p>
                      <div className="flex items-end gap-2">
                        <CountdownUnit value={cd.d} label={tCard('days')} />
                        <Sep />
                        <CountdownUnit value={cd.h} label={tCard('hrs')} />
                        <Sep />
                        <CountdownUnit value={cd.m} label={tCard('min')} />
                        <Sep />
                        <CountdownUnit value={cd.s} label={tCard('sec')} />
                      </div>
                    </div>
                  )}
                </div>

                {/* prize pool spotlight */}
                <div className="rounded-2xl mt-4 px-4 py-4 relative overflow-hidden"
                  style={{ background: 'linear-gradient(135deg, rgba(199,146,38,0.12), rgba(232,197,120,0.16))', border: '1px solid rgba(199,146,38,0.3)' }}>
                  <div className="absolute pointer-events-none" style={{ width: 130, height: 130, right: -30, top: -40, background: 'radial-gradient(circle, rgba(199,146,38,0.18), transparent 70%)' }} />
                  <div className="relative z-10 flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <LottieIcon src={LOTTIE_COINS} style={{ width: 36, height: 36, flexShrink: 0 }} />
                        <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('prizePoolPct', { percent: lottery.winners_percent })}</p>
                      </div>
                      <div className="mt-1 flex items-center" style={{ color: 'var(--gold)' }}>
                        <NativeAmount n={prizePool} symbol={nativeSymbol} size={28} />
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('collected')}</p>
                      <div className="mt-0.5"><NativeAmount n={collected} symbol={nativeSymbol} size={16} /></div>
                    </div>
                  </div>
                </div>

                {/* buy */}
                {lottery.status === 'active' && (
                  <div className="mt-4">
                    {buyError && (
                      <div className="rounded-xl px-4 py-3 mb-3 text-sm"
                        style={{ background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.22)', color: 'var(--error)' }}>
                        ⚠️ {buyError}
                      </div>
                    )}
                    {confirming && (
                      <div className="rounded-xl px-4 py-3 mb-3 text-sm"
                        style={{ background: 'rgba(199,146,38,0.08)', border: '1px solid rgba(199,146,38,0.22)', color: '#c79226' }}>
                        ⏳ {tBuy('processing')}
                      </div>
                    )}
                    {buySuccess && (
                      <div className="rounded-xl px-4 py-3 mb-3 text-sm"
                        style={{ background: 'rgba(46,107,80,0.08)', border: '1px solid rgba(46,107,80,0.22)', color: 'var(--success)' }}>
                        {t('purchaseSuccess')}
                      </div>
                    )}
                    <button onClick={requestBuy} disabled={buying || isOwn || hasTicket}
                      className="w-full py-4 rounded-2xl text-sm font-bold transition-transform hover:-translate-y-0.5"
                      style={{
                        background: isOwn || hasTicket ? 'var(--bg-input)' : 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
                        color: isOwn || hasTicket ? 'var(--text-secondary)' : '#fff',
                        border: isOwn || hasTicket ? '1px solid var(--border)' : 'none',
                        boxShadow: isOwn || hasTicket ? 'none' : '0 8px 24px rgba(28,63,42,0.28)',
                        cursor: (buying || isOwn || hasTicket) ? 'not-allowed' : 'pointer',
                        opacity: buying ? 0.7 : 1,
                      }}>
                      <span className="flex items-center justify-center gap-2">
                        {isOwn ? `🍀 ${tBuy('yourLottery')}` : confirming ? `⏳ ${tBuy('processing')}` : hasTicket ? tBuy('alreadyHave') : buying ? `⏳ ${tBuy('processing')}` : (
                          <>
                            <LottieIcon src={LOTTIE_BUY} style={{ width: 28, height: 28, flexShrink: 0 }} />
                            {tBuy('buyTicket', { price: fmt(lottery.ticket_price) })}
                          </>
                        )}
                      </span>
                    </button>
                    {!isOwn && !hasTicket && (
                      <p className="text-xs text-center mt-2" style={{ color: 'var(--text-secondary)' }}>
                        {t('requiresFee', { price: fmt(lottery.ticket_price), symbol: nativeSymbol })}
                      </p>
                    )}
                  </div>
                )}

                {/* referral — link · code · QR (logo-in-QR + brand gradient), auto per lottery */}
                <div className="mt-5 pt-4" style={{ borderTop: '1px dashed var(--border)' }}>
                  <div className="flex items-center gap-1.5 mb-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/icons/link.png" alt="" width={16} height={16} style={{ display: 'block' }} />
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('shareRefer')}</p>
                  </div>
                  <div className="flex gap-3">
                    {/* QR — sits directly on the ticket (no white card) */}
                    <div className="flex-shrink-0 flex items-center justify-center">
                      {refLink ? (
                        <QRCodeSVG
                          value={refLink}
                          size={110}
                          level="H"
                          bgColor="transparent"
                          fgColor="url(#qrGrad)"
                          imageSettings={{ src: '/logo-black.png', height: 28, width: 28, excavate: true }}
                        />
                      ) : (
                        <div className="rounded-lg animate-pulse" style={{ width: 110, height: 110, background: 'var(--bg-input)' }} />
                      )}
                    </div>
                    {/* link + code */}
                    <div className="flex-1 min-w-0 flex flex-col justify-center gap-2.5">
                      <div>
                        <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('referralLink')}</p>
                        <div className="flex items-center gap-2 rounded-xl px-3 py-2"
                          style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                          <span className="text-xs font-mono flex-1 truncate">{refLink || '…'}</span>
                          <button onClick={copyLink} className="text-xs px-2.5 py-1 rounded-lg flex-shrink-0"
                            style={{ background: copiedLink ? 'rgba(46,107,80,0.18)' : 'rgba(46,107,80,0.1)', border: `1px solid ${copiedLink ? 'rgba(46,107,80,0.35)' : 'rgba(46,107,80,0.2)'}`, color: 'var(--success)', cursor: 'pointer' }}>
                            {copiedLink ? '✓' : t('copy')}
                          </button>
                        </div>
                      </div>
                      <div>
                        <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('referralCode')}</p>
                        <div className="flex items-center gap-2 rounded-xl px-3 py-2"
                          style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                          <span className="text-sm font-mono font-bold flex-1 truncate" style={{ color: 'var(--accent)', letterSpacing: 1 }}>{refCode}</span>
                          <button onClick={copyCode} className="text-xs px-2.5 py-1 rounded-lg flex-shrink-0"
                            style={{ background: copiedCode ? 'rgba(46,107,80,0.18)' : 'rgba(46,107,80,0.1)', border: `1px solid ${copiedCode ? 'rgba(46,107,80,0.35)' : 'rgba(46,107,80,0.2)'}`, color: 'var(--success)', cursor: 'pointer' }}>
                            {copiedCode ? '✓' : t('copy')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                  {/* brand gradient used by the QR modules (objectBoundingBox → maps onto the QR) */}
                  <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
                    <defs>
                      <linearGradient id="qrGrad" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#1C3F2A" />
                        <stop offset="100%" stopColor="#2E6B50" />
                      </linearGradient>
                    </defs>
                  </svg>
                </div>
              </div>
            </div>

            {/* ── Prize distribution ── */}
            {lottery.winners_config?.length > 0 && (
              <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <div className="flex items-center gap-2 mb-3">
                  <LottieIcon src={LOTTIE_PREMIUM} style={{ width: 34, height: 34, flexShrink: 0 }} />
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('prizeDistribution')}</p>
                </div>
                <div className="space-y-2">
                  {lottery.winners_config.slice(0, 6).map((w, i) => {
                    const place = w.place ?? i + 1
                    const amount = w.percent != null ? prizePool * w.percent / 100 : 0
                    return (
                      <div key={`pd-${i}-${place}`} className="flex items-center gap-3 rounded-xl px-3 py-2.5"
                        style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                        <RankLogo place={place} size={26} />
                        <span className="text-sm font-medium flex-1">{place === 1 ? t('place1') : place === 2 ? t('place2') : place === 3 ? t('place3') : t('placeN', { place })}</span>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-md" style={{ background: 'rgba(199,146,38,0.12)', color: 'var(--gold)' }}>{w.percent != null ? `${w.percent}%` : '—'}</span>
                        <span style={{ color: 'var(--success)' }}><NativeAmount n={amount} symbol={nativeSymbol} size={13} /></span>
                      </div>
                    )
                  })}
                  {lottery.winners_config.length > 6 && (
                    <p className="text-xs text-center pt-1" style={{ color: 'var(--text-secondary)' }}>
                      {t('moreWinners', { count: lottery.winners_config.length - 6 })}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ════════ RIGHT: details rail ════════ */}
          <div className="lg:col-span-5 space-y-5">

            {/* key stats 2×2 */}
            <div className="grid grid-cols-2 gap-3">
              {tiles.map(({ label, node }) => (
                <div key={label} className="rounded-2xl p-4" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <p className="text-xs mb-2" style={{ color: 'var(--text-secondary)' }}>{label}</p>
                  <div className="flex">{node}</div>
                </div>
              ))}
            </div>

            {/* economics / split */}
            <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <p className="text-xs font-semibold mb-3" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('poolSplit')}</p>
              {/* stacked bar */}
              <div className="flex rounded-full overflow-hidden mb-3" style={{ height: 10, border: '1px solid var(--border)' }}>
                <div style={{ width: `${lottery.winners_percent}%`, background: 'linear-gradient(90deg,#1C3F2A,#2E6B50)' }} />
                <div style={{ width: `${lottery.platform_fee_percent}%`, background: 'var(--gold)' }} />
                <div style={{ width: `${lottery.creator_fee_percent}%`, background: 'var(--gold-lite)' }} />
              </div>
              {[
                { dot: '#2E6B50', label: t('prizePoolPct', { percent: lottery.winners_percent }), val: prizePool },
                { dot: 'var(--gold)', label: t('platformFeePct', { percent: lottery.platform_fee_percent }), val: platformCut },
                { dot: 'var(--gold-lite)', label: t('creatorFeePct', { percent: lottery.creator_fee_percent }), val: creatorCut },
              ].map(({ dot, label, val }) => (
                <div key={label} className="flex items-center gap-2 py-1.5">
                  <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: dot }} />
                  <span className="text-xs flex-1" style={{ color: 'var(--text-secondary)' }}>{label}</span>
                  <span style={{ color: 'var(--text-primary)' }}><NativeAmount n={val} symbol={nativeSymbol} size={12} /></span>
                </div>
              ))}
            </div>

            {/* creator */}
            <div className="rounded-2xl p-4 flex items-center gap-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <Avatar src={lottery.creator?.avatar_url} name={lottery.creator?.username} size={44} />
              <div className="flex-1 min-w-0">
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('hostedBy')}</p>
                <div className="flex items-center gap-1.5 min-w-0">
                  <p className="font-semibold truncate">{lottery.creator?.display_name || `@${lottery.creator?.username ?? '—'}`}</p>
                  {lottery.creator?.username && proNames.has(lottery.creator.username) && <ProBadge size={15} />}
                </div>
              </div>
              {lottery.creator?.username && (
                <button onClick={() => router.push(`/u/${lottery.creator!.username}`)}
                  className="text-xs px-3 py-1.5 rounded-lg flex-shrink-0"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
                  {t('view')}
                </button>
              )}
            </div>

            {/* on-chain wallet */}
            {lottery.lottery_wallet_address && (
              <div className="rounded-2xl p-5 relative overflow-hidden"
                style={{ background: 'linear-gradient(135deg, rgba(46,107,80,0.06), rgba(199,146,38,0.05))', border: '1px solid var(--border)' }}>
                <div className="absolute top-0 right-0 w-40 h-40 pointer-events-none"
                  style={{ background: 'radial-gradient(circle,rgba(46,107,80,0.10) 0%,transparent 70%)', transform: 'translate(30%,-30%)' }} />
                <div className="relative z-10">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <LottieIcon src={LOTTIE_REWARDS} style={{ width: 56, height: 56, flexShrink: 0 }} />
                      <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('walletOnChain')}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {walletLoading
                        ? <div className="w-3 h-3 rounded-full border border-t-transparent animate-spin" style={{ borderColor: 'var(--text-secondary)', borderTopColor: 'transparent' }} />
                        : <><div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('live')}</span></>
                      }
                    </div>
                  </div>

                  <div className="mb-4">
                    <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('balanceOnChain')}</p>
                    <div className="flex items-baseline gap-2">
                      <NativeAmount n={nativeBal ?? 0} symbol={nativeSymbol} size={28} />
                    </div>
                  </div>

                  <div>
                    <p className="text-xs mb-2" style={{ color: 'var(--text-secondary)' }}>{t('walletAddress')}</p>
                    <div className="flex items-center gap-2 rounded-xl px-4 py-3"
                      style={{ background: 'rgba(46,107,80,0.05)', border: '1px solid rgba(46,107,80,0.14)' }}>
                      <span className="text-sm font-mono flex-1 truncate">{shortAddr(lottery.lottery_wallet_address)}</span>
                      <button onClick={copyAddr} className="text-xs px-3 py-1 rounded-lg flex-shrink-0"
                        style={{ background: copied ? 'rgba(46,107,80,0.15)' : 'rgba(46,107,80,0.12)', border: `1px solid ${copied ? 'rgba(46,107,80,0.3)' : 'rgba(46,107,80,0.22)'}`, color: 'var(--success)', cursor: 'pointer' }}>
                        {copied ? t('copied') : t('copy')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* activity & stats — fills the right rail, public for transparency */}
            <LotteryStatsChart
              deposits={txs.filter(t => t.direction === 'in').map(t => ({ timestamp: t.timestamp, amount_native: t.amount_native }))}
              symbol={nativeSymbol}
              views={lottery.views ?? 0}
              anchorTime={isClosed && lottery.ends_at ? new Date(lottery.ends_at).getTime() : undefined}
            />
          </div>
        </div>

        {/* ════════ FULL WIDTH below the grid ════════ */}

        {/* Winners — only when completed */}
        {lottery.status === 'completed' && winners.length > 0 && (
          <div className="rounded-3xl overflow-hidden mt-5 relative"
            style={{
              background: 'linear-gradient(150deg,#1C3F2A 0%,#16361F 55%,#102b19 100%)',
              border: '1px solid rgba(199,146,38,0.28)',
              boxShadow: '0 18px 50px -22px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.05)',
            }}>
            {/* ambient gold glow, top-right */}
            <div className="absolute pointer-events-none" aria-hidden
              style={{ top: 0, right: 0, width: 300, height: 300, background: 'radial-gradient(circle, rgba(232,197,120,0.14) 0%, transparent 68%)', transform: 'translate(28%,-34%)' }} />

            {/* header */}
            <div className="relative flex items-center gap-3 px-6 pt-5 pb-4">
              <LottieIcon src={LOTTIE_PREMIUM1} style={{ width: 46, height: 46, flexShrink: 0 }} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold" style={{ color: 'var(--gold-lite)', letterSpacing: '0.18em' }}>{t('winnersTitle')}</p>
                <p className="text-xs mt-0.5" style={{ color: 'rgba(255,255,255,0.5)' }}>
                  {t('verifiedWinners', { count: winners.length })}
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-medium flex-shrink-0"
                style={{ background: 'rgba(232,197,120,0.12)', border: '1px solid rgba(232,197,120,0.3)', color: 'var(--gold-lite)' }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--gold-lite)' }} />
                {tStatus('completed')}
              </span>
            </div>

            {/* gold hairline */}
            <div className="h-px mx-6" style={{ background: 'linear-gradient(90deg,transparent,rgba(232,197,120,0.35),transparent)' }} />

            {/* rows */}
            <div className="relative p-3 sm:p-4">
              {winners.map((w, i) => {
                const champ = w.place === 1
                const uname = (w.user as { username: string } | null)?.username ?? '—'
                return (
                  <div key={i} className="flex items-center gap-3.5 rounded-2xl px-3.5 py-3"
                    style={{
                      background: champ ? 'linear-gradient(90deg, rgba(232,197,120,0.13), rgba(232,197,120,0.02))' : 'transparent',
                      border: `1px solid ${champ ? 'rgba(232,197,120,0.22)' : 'transparent'}`,
                      marginBottom: i < winners.length - 1 ? 6 : 0,
                    }}>
                    {/* medallion: brand clover, per-rank metal, with a place badge */}
                    <div className="relative flex items-center justify-center flex-shrink-0" style={{ width: 44, height: 44 }}>
                      <div className="absolute inset-0 rounded-full" style={{ background: 'rgba(255,255,255,0.05)', border: `1px solid ${rankRing(w.place)}` }} />
                      <RankLogo place={w.place} size={24} />
                      <span className="absolute flex items-center justify-center font-bold"
                        style={{ bottom: -2, right: -2, width: 18, height: 18, fontSize: 10, borderRadius: 999, background: rankGradient(w.place), color: '#13301d', border: '1.5px solid #16361F' }}>
                        {w.place}
                      </span>
                    </div>

                    {/* identity */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Avatar src={w.user?.avatar_url} name={w.user?.username} size={22} ring />
                        {uname !== '—' ? (
                          <span role="link" tabIndex={0}
                            onClick={() => router.push(`/u/${uname}`)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); router.push(`/u/${uname}`) } }}
                            className="font-semibold truncate hover:underline" style={{ color: '#fff', cursor: 'pointer' }}
                            title={t('viewProfile', { username: uname })}>{w.user?.display_name || `@${uname}`}</span>
                        ) : (
                          <span className="font-semibold truncate" style={{ color: '#fff' }}>@{uname}</span>
                        )}
                        {proNames.has(uname) && <ProBadge size={14} />}
                        <span className="inline-flex items-center text-[11px] px-1.5 py-0.5 rounded-md"
                          style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.08)', color: w.draw_pool === 'merit' ? 'var(--gold-lite)' : '#bfe0cf' }}>
                          {w.draw_pool === 'merit' ? t('merit') : t('random')}
                        </span>
                      </div>
                      {w.tx_hash && (
                        <a href={explorerTxUrl(w.tx_hash, chainNet)} target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-mono mt-1 hover:underline"
                          style={{ color: 'rgba(255,255,255,0.42)' }}>
                          {w.tx_hash.slice(0, 8)}...{w.tx_hash.slice(-6)} <span style={{ fontSize: 10 }}>↗</span>
                        </a>
                      )}
                    </div>

                    {/* prize */}
                    <div className="text-right flex-shrink-0">
                      <p className="font-bold tabular-nums" style={{ fontSize: champ ? 18 : 16, color: 'var(--gold-lite)' }}>
                        +{(w.prize_amount / 1_000_000).toFixed(2)}
                      </p>
                      <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>{nativeSymbol} · {w.prize_percent}%</p>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* On-Chain Transactions */}
        <div className="rounded-2xl overflow-hidden mt-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
            <div className="flex items-center gap-2.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icons/order_history.png" alt="" width={24} height={24} style={{ display: 'block', flexShrink: 0 }} />
              <div>
                <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('onChainTx')}</p>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{t('onChainTxSub')}</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {walletLoading
                ? <div className="w-3 h-3 rounded-full border border-t-transparent animate-spin" style={{ borderColor: 'var(--text-secondary)', borderTopColor: 'transparent' }} />
                : <><div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('blockchain')}</span></>
              }
            </div>
          </div>

          {txs.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-2xl mb-2">🔗</p>
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                {walletLoading ? t('loadingChain') : t('noTx')}
              </p>
            </div>
          ) : (
            txs.map((tx, i) => (
              <a key={tx.tx_hash}
                href={explorerTxUrl(tx.tx_hash, chainNet)}
                target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-3 px-5 py-4 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                style={{ borderBottom: i < txs.length - 1 ? '1px solid var(--border)' : 'none', cursor: 'pointer' }}>
                {tx.is_platform_user ? (
                  <Avatar src={tx.counterparty_avatar_url} name={tx.counterparty_username} size={36} />
                ) : tx.counterparty_label ? (
                  <Avatar name={tx.counterparty_label} size={36} />
                ) : (
                  <div className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 text-sm font-bold"
                    style={{ background: 'var(--bg-input)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>?</div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    {tx.is_platform_user && tx.counterparty_username ? (
                      <span role="link" tabIndex={0}
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.push(`/u/${tx.counterparty_username}`) }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); router.push(`/u/${tx.counterparty_username}`) } }}
                        className="text-sm font-medium hover:underline" style={{ cursor: 'pointer' }}
                        title={t('viewProfile', { username: tx.counterparty_username ?? '' })}>{tx.counterparty_display_name || `@${tx.counterparty_username}`}</span>
                    ) : tx.counterparty_label ? (
                      <span className="flex items-center gap-1.5 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                        {tx.counterparty_label}
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold uppercase tracking-wide"
                          style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.25)' }}>
                          {t('platformBadge')}
                        </span>
                      </span>
                    ) : (
                      <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>{t('unknown')}</span>
                    )}
                    {tx.counterparty_username && proNames.has(tx.counterparty_username) && <ProBadge size={12} />}
                    <span className="text-xs px-1.5 py-0.5 rounded-md"
                      style={{ background: tx.direction === 'in' ? 'rgba(46,107,80,0.1)' : 'rgba(192,73,47,0.08)', color: tx.direction === 'in' ? 'var(--success)' : 'var(--error)' }}>
                      {tx.direction === 'in' ? t('received') : t('sent')}
                    </span>
                  </div>
                  <p className="text-xs font-mono flex items-center gap-1" style={{ color: 'var(--accent)', opacity: 0.85 }}>
                    {shortHash(tx.tx_hash)}
                    <span aria-hidden style={{ fontSize: 11 }}>↗</span>
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>
                    {fmtDate(tx.timestamp)}
                  </p>
                </div>
                <div className="text-right flex-shrink-0">
                  <div className="flex items-center gap-1 justify-end">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/icons/tron.png" alt="" width={15} height={15} style={{ display: 'block' }} />
                    <p className="text-sm font-bold" style={{ color: tx.direction === 'in' ? 'var(--success)' : 'var(--error)' }}>
                      {tx.direction === 'in' ? '+' : '-'}{tx.amount_native.toFixed(2)}
                    </p>
                  </div>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{nativeSymbol}</p>
                </div>
              </a>
            ))
          )}
        </div>
      </div>

      {/* Comments */}
      {lottery && (
        <div className="max-w-5xl mx-auto px-4">
          <LotteryComments
            lotteryId={lottery.id}
            lotteryStatus={lottery.status}
            lotteryCreatorId={lottery.creator_id}
            currentUserId={authUserId}
          />
        </div>
      )}

      {/* Buy-confirm dialog — shows the $ price + the live coin amount before charging */}
      <ConfirmDialog
        open={confirmOpen}
        title={tConfirm('title')}
        message={lottery && (
          <>
            {tConfirm.rich('message', { price: fmt(lottery.ticket_price), b: (c) => <strong>{c}</strong>, accent: (c) => <strong style={{ color: 'var(--accent)' }}>{c}</strong>, br: () => <br /> })}
            {/* live coin amount ("≈ X TRX") — best-effort; a spinner while it loads, nothing if the quote failed */}
            <span style={{ display: 'block', marginTop: 10, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
              {quoteLoading
                ? <span className="inline-block w-4 h-4 rounded-full border-2 animate-spin align-middle" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
                : buyQuote
                  ? <>≈ {buyQuote.amount.toLocaleString('en-US', { maximumFractionDigits: 4 })} {buyQuote.symbol}</>
                  : null}
            </span>
          </>
        )}
        confirmLabel={tConfirm('confirm')}
        cancelLabel={tCommon('cancel')}
        confirmDisabled={quoteLoading}
        loading={buying}
        icon={
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/icons/ticket.png" alt="" width={40} height={40} />
        }
        onConfirm={handleBuy}
        onCancel={() => { setConfirmOpen(false); setBuyQuote(null) }}
      />

    </div>
  )
}
