'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import LotteryComments from '@/components/ui/LotteryComments'
import BuyTicketModal from '@/components/lottery/BuyTicketModal'
import OnChainTransactions, { type OnChainTx } from '@/components/lottery/OnChainTransactions'
import LottieIcon from '@/components/LottieIcon'
import PageLoader from '@/components/PageLoader'
import LotteryStatsChart from '@/components/ui/LotteryStatsChart'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import CreatorBadge from '@/components/ui/CreatorBadge'
import LiveDraw from '@/components/draw/LiveDraw'
import ProductPrizePanel from '@/components/marketplace/ProductPrizePanel'
import { productShipsTo } from '@/lib/marketplace/products'
import { mapProductPrize, type ProductPrizeRow, type SellerReputation } from '@/lib/marketplace/public'
import { proUsernameSet } from '@/lib/pro'
import { explorerTxUrl, networkFromDbValue } from '@/lib/network'
import { PLATFORM_NATIVE_SYMBOL, chainIcon } from '@/lib/chains'
import { formatInZone, detectTimeZone } from '@/lib/tz'
import { countryName } from '@/lib/countries'
import { QRCodeSVG } from 'qrcode.react'

const NATIVE_ICON = '/icons/tron.png' // native-coin glyph (TRON art; other chains fall back to the symbol text)
const LOTTIE_RUNNING = '/lottie/lottery_time.json' // time-based → clock/hourglass
const LOTTIE_TARGET = '/lottie/target.json'        // target-based → bullseye
const LOTTIE_CLOSED = '/lottie/closed.json'
const LOTTIE_BUY = '/lottie/buy_ticket.json'
const LOTTIE_COINS = '/lottie/coinsbox.json'
const LOTTIE_PREMIUM = '/lottie/Premium.json'
const LOTTIE_PREMIUM1 = '/lottie/premium1.json'
const LOTTIE_WALLET = '/lottie/wallet_glass.json' // brand-recoloured; see scripts/recolor-lottie.mjs
const LOTTIE_SETTLE = '/lottie/settle.json'

/** Statuses where the pool is FROZEN: the draw runs on `total_collected` as of the
 *  seal, and the wallet drains on payout — so the live balance must not be used. */
const SETTLED_STATUSES = new Set(['sealed', 'drawing', 'completed'])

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

export interface Lottery {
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
  target_amount?: number | null
  min_percent?: number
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
  network?: string
  token?: string
  drawn_at?: string | null
  /** creator's canonical IANA timezone for displaying ends_at (Model B); null → viewer-local */
  timezone?: string | null
  /** Marketplace P1: the physical prize's id. Set exactly when `type === 'product_prize'`. */
  product_id?: string | null
  /** Marketplace P2: that product, embedded by /api/lottery-detail. An OBJECT or null, never an array. */
  product?: ProductPrizeRow | null
  /** Marketplace P2: `seller_fulfilment_stats()` for the product's seller. null for a cash lottery. */
  seller_reputation?: SellerReputation | null
}

// OnChainTx is imported from the component that renders it, not redeclared here. There used to be a
// private copy of this shape in this file; it went stale the moment the row gained the gift fields, and
// a second declaration of one API's payload has no way to notice that it has drifted. (The copy also
// carried four fields — from/to/counterparty_address/sender_username — that nothing here ever read.)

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
  ticket?: { ticket_number: number; ticket_code?: string | null } | null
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
// `symbolColor` exists because --text-secondary is a light-surface ink; on the dark
// forest cards (final draw amount, winners) it drops to ~1.7:1 and vanishes.
function NativeAmount({ n, symbol, size = 14, bold = true, symbolColor = 'var(--text-secondary)' }: { n: number; symbol: string; size?: number; bold?: boolean; symbolColor?: string }) {
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" style={{ fontSize: size, fontWeight: bold ? 700 : 500 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={NATIVE_ICON} alt="" width={size + 2} height={size + 2} style={{ display: 'block' }} />
      {n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      <span style={{ fontSize: Math.max(9, size - 4), fontWeight: 500, color: symbolColor }}>{symbol}</span>
    </span>
  )
}

export default function LotteryDetailClient({ id }: { id: string }) {
  const router = useRouter()
  const t = useTranslations('lottery')
  const tCard = useTranslations('lotteryCard')
  const tStatus = useTranslations('status')
  const tBuy = useTranslations('dashboard.buy')
  const tPrize = useTranslations('productPrize')
  const locale = useLocale()
  // Locale prefix for public navigations (SEO Phase 5a-2). /login stays unprefixed (cookie-based).
  const lp = localePrefix(locale)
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
  const [buyError, setBuyError] = useState('')
  const [buyModalOpen, setBuyModalOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCode, setCopiedCode] = useState(false)
  const [origin, setOrigin] = useState('')
  const [now, setNow] = useState(() => Date.now())
  // Marketplace P2 — the signed-in viewer's own ISO country, for the coverage pre-check. null while
  // unknown (nobody signed in, or the read has not returned), which the panel renders as "no verdict"
  // rather than as a refusal: telling a stranger we cannot post to them before knowing where they are
  // is worse than saying nothing.
  const [viewerCountry, setViewerCountry] = useState<string | null>(null)

  // absolute origin for the shareable referral link (client only → avoids hydration mismatch)
  useEffect(() => { const id = requestAnimationFrame(() => setOrigin(window.location.origin)); return () => cancelAnimationFrame(id) }, [])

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

    // Marketplace P2 — the viewer's country, but ONLY for a product lottery: this is one extra query
    // and on the ~99% of pages that raffle coin there is nothing to check it against. `users` RLS is
    // own-row, so this reads the caller's own row through their own client (the pattern
    // /onboarding already uses) rather than widening any server route to hand out countries.
    if (user && data?.product) {
      const { data: me } = await supabase.from('users').select('country').eq('id', user.id).maybeSingle()
      setViewerCountry(me?.country ?? null)
    }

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

  // Once this interactive tree has mounted on the client, hide the server-rendered SEO hero
  // (page.tsx) by flipping the `ssr-hydrated` class — see SsrLotteryHero for the CSS rule.
  useEffect(() => {
    document.documentElement.classList.add('ssr-hydrated')
  }, [])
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
      // A gift row names two people, and the second one is a member too — without this the recipient
      // of a gifted ticket is the only person on the page whose Pro tick silently goes missing.
      ...(walletData?.transactions ?? []).map(t => t.recipient_username),
    ]
    if (names.filter(Boolean).length === 0) return
    let alive = true
    proUsernameSet(names).then(set => { if (alive && set.size) setProNames(set) })
    return () => { alive = false }
  }, [lottery, winners, walletData])

  // Open the 3-step buy popup (quantity → numbers → price/pay → on-chain receipt). Guards run here; the
  // modal itself does the reserve → pay → poll and calls onComplete to refresh the lottery on success.
  const openBuy = () => {
    if (!authUserId) { router.push('/login'); return }
    if (lottery?.creator_id === authUserId) { setBuyError(tBuy('cannotBuyOwn')); return }
    // Marketplace P2 — the pre-check. Advisory only: the database refuses this purchase regardless
    // (`COUNTRY_NOT_COVERED`), because the API is callable without ever loading this page. What this
    // buys is that nobody reaches a wallet dialog for a purchase that was never going to complete.
    //
    // 🩸 Refuse ONLY on an explicit `false`. `undefined` means we have not established where the
    // viewer is, and turning "don't know" into "no" would lock out every buyer whose country read is
    // still in flight — a race that would look exactly like a broken button.
    if (prizeReachesViewer === false) {
      setBuyError(tPrize('cannotBuyNotCovered', { country: countryName(viewerCountry as string, locale) }))
      return
    }
    setBuyError('')
    setBuyModalOpen(true)
  }

  const copyAddr = () => {
    if (!lottery?.lottery_wallet_address) return
    navigator.clipboard.writeText(lottery.lottery_wallet_address)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const fmt = (sun: number) => (sun / 1_000_000).toFixed(2)
  const shortAddr = (a: string) => a ? `${a.slice(0, 10)}...${a.slice(-8)}` : '—'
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
  // Marketplace P2 — branch on the embedded PRODUCT, never on `type`. `lotteries_product_shape` only
  // holds the two equal for a published lottery, and the product is what there is to render.
  const prize = mapProductPrize(lottery?.product, locale, lottery?.seller_reputation ?? null)
  // The advisory half of the country gate. `undefined` = not asked (nobody signed in, or the country
  // read has not landed); `false` = asked and refused. The template needs those apart, so this is
  // deliberately not collapsed to a boolean. The ENFORCEMENT is `reserve_lottery_tickets` — this only
  // stops a buyer discovering it at the payment step.
  const prizeReachesViewer = prize && viewerCountry ? productShipsTo(prize.product, viewerCountry) : undefined
  const isClosed = lottery ? (lottery.status !== 'active' || cd.ended) : false
  // Model B: the draw instant is absolute (UTC). Show it in the creator's canonical zone, and echo
  // the viewer's own local time when they differ. detectTimeZone() is only read inside the
  // client-fetched lottery block below, so there's no SSR/hydration concern.
  const viewerTz = detectTimeZone()
  const drawTz = lottery?.timezone || null
  const showLocalEcho = !!drawTz && drawTz !== viewerTz
  // defensive: the wallet service may be down or return an error object without
  // the expected shape — fall back to DB values rather than crashing the page.
  const nativeBal = typeof walletData?.native_balance === 'number' ? walletData.native_balance : null
  const nativeSymbol = walletData?.native_symbol || PLATFORM_NATIVE_SYMBOL
  const txs = Array.isArray(walletData?.transactions) ? walletData.transactions : []
  const chainNet = networkFromDbValue(walletData?.network)
  const participants = typeof walletData?.unique_participants === 'number' ? walletData.unique_participants : null

  // The figure the draw runs on. While the lottery is OPEN the live on-chain balance
  // is the honest number (it also catches coin sent straight to the wallet). Once it
  // seals, the backend freezes `total_collected` and the draw settles on THAT — and
  // payouts then drain the wallet to ~0. Reading the live balance after the draw is
  // what made a finished lottery report a 0.00 pool and 0.00 prizes.
  const isSettled = lottery ? SETTLED_STATUSES.has(lottery.status) : false
  const dbCollected = lottery ? lottery.total_collected / 1_000_000 : 0
  const collected = isSettled ? dbCollected : nativeBal != null ? nativeBal : dbCollected
  const prizePool = lottery ? collected * (lottery.winners_percent / 100) : 0
  const platformCut = lottery ? collected * (lottery.platform_fee_percent / 100) : 0
  const creatorCut = lottery ? collected * (lottery.creator_fee_percent / 100) : 0
  // target_based progress: collected vs the fund-raising goal (both native, human units)
  const targetNativeH = lottery && lottery.type === 'target_based' && lottery.target_amount ? lottery.target_amount / 1_000_000 : 0
  const targetPct = targetNativeH > 0 ? Math.min(100, Math.round((collected / targetNativeH) * 100)) : 0

  if (loading) return <PageLoader />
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
        {/* Live Glass Draw — the paced, provably-fair reveal show (sealed → countdown → live → done).
            Self-gates: renders nothing for lotteries without a live-draw (e.g. pre-engine completed ones). */}
        {['sealed', 'drawing', 'completed'].includes(lottery.status) && (
          <LiveDraw lotteryId={id} symbol={nativeSymbol} onComplete={loadLottery} className="mb-5" />
        )}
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
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ flexShrink: 0 }}><rect x="3" y="4" width="18" height="18" rx="3" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
                    {formatInZone(lottery.ends_at, drawTz, intlLocale, { year: undefined })}
                  </span>
                </div>

                {/* type badge */}
                <div className="absolute bottom-3 left-3">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(199,146,38,0.92)', color: '#1A1814', border: '1px solid rgba(255,255,255,0.25)' }}>
                    {prize ? `🎁 ${tCard('productPrize')}` : isTimeBased ? tCard('timeBased') : tCard('targetBased')}
                  </span>
                </div>
                {/* network badge — the settlement chain glyph (mirrors the create page's network card) */}
                <div className="absolute bottom-3 right-3">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold"
                    style={{ background: 'rgba(255,255,255,0.92)', color: 'var(--text-primary)', backdropFilter: 'blur(6px)' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={chainIcon(lottery.network || '') || NATIVE_ICON} alt="" width={14} height={14} style={{ display: 'block' }} />
                    {nativeSymbol}
                  </span>
                </div>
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
                  <LottieIcon src={isClosed ? LOTTIE_CLOSED : isTimeBased ? LOTTIE_RUNNING : LOTTIE_TARGET}
                    style={{ width: 52, height: 52, flexShrink: 0 }} loop={!isClosed} />
                  {isClosed ? (
                    <div className="flex-1">
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{tCard('thisLotteryIs')}</p>
                      <p className="font-bold" style={{ fontSize: 18 }}>{tStatus('closed')}</p>
                    </div>
                  ) : (
                    <div className="flex-1">
                      <p className="mb-1.5 font-medium" style={{ fontSize: 9, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                        {isTimeBased || prize ? tCard('timeRemaining') : tCard('drawClosesIn')}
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

                {/* draw time — the official moment in the creator's timezone, plus the viewer's own
                    local time when they differ (Model B). An absolute instant, so it stays stable. */}
                {!isClosed && lottery.ends_at && (
                  <div className="rounded-2xl mt-4 px-4 py-3 flex items-start gap-2.5"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ flexShrink: 0, marginTop: 2, color: 'var(--accent-hover)' }}><rect x="3" y="4" width="18" height="18" rx="3" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
                    <div className="flex-1 min-w-0">
                      <p style={{ fontSize: 9, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 2 }}>
                        {isTimeBased ? t('drawTime') : t('deadline')}
                      </p>
                      <p className="font-semibold" style={{ fontSize: 14 }}>{formatInZone(lottery.ends_at, drawTz, intlLocale)}</p>
                      {showLocalEcho && (
                        <p className="text-xs" style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                          {t('yourTime')}: {formatInZone(lottery.ends_at, viewerTz, intlLocale)}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* ── FINAL DRAW AMOUNT ──
                    The pool the draw was settled on, frozen at seal. Shown for both
                    lottery types (time- and target-based) the moment the lottery seals,
                    so anyone can see the figure this draw actually ran on. */}
                {isSettled && (
                  <div className="rounded-2xl mt-4 px-4 py-4 relative overflow-hidden"
                    style={{
                      background: 'linear-gradient(140deg,#1C3F2A 0%,#16361F 60%,#102b19 100%)',
                      border: '1px solid rgba(232,197,120,0.3)',
                      boxShadow: '0 14px 36px -18px rgba(0,0,0,0.5)',
                    }}>
                    <div className="absolute pointer-events-none" aria-hidden
                      style={{ top: 0, right: 0, width: 190, height: 190, background: 'radial-gradient(circle, rgba(232,197,120,0.16) 0%, transparent 68%)', transform: 'translate(30%,-38%)' }} />
                    <div className="relative z-10">
                      <div className="flex items-center gap-2 mb-1.5">
                        <LottieIcon src={LOTTIE_SETTLE} style={{ width: 30, height: 30, flexShrink: 0 }} />
                        <p className="text-xs font-semibold" style={{ color: 'var(--gold-lite)', letterSpacing: 1, textTransform: 'uppercase' }}>
                          {t('finalDrawAmount')}
                        </p>
                        <span className="ml-auto text-[10px] px-2 py-0.5 rounded-full font-bold uppercase flex-shrink-0"
                          style={{ background: 'rgba(232,197,120,0.14)', border: '1px solid rgba(232,197,120,0.34)', color: 'var(--gold-lite)', letterSpacing: 0.8 }}>
                          {t('final')}
                        </span>
                      </div>
                      <div style={{ color: '#fff' }}>
                        <NativeAmount n={collected} symbol={nativeSymbol} size={32} symbolColor="rgba(255,255,255,0.55)" />
                      </div>
                      <p className="text-xs mt-1.5" style={{ color: 'rgba(255,255,255,0.55)', lineHeight: 1.5 }}>
                        {lottery.drawn_at ? `${t('drawnOn', { date: fmtFull(lottery.drawn_at) })} · ` : ''}
                        {t('finalDrawNote')}
                      </p>
                    </div>
                  </div>
                )}

                {/* prize pool spotlight */}
                {/* 🩸 The gold prize-pool block is SUPPRESSED for a product lottery, and that is a
                    correctness fix rather than a layout choice. `lotteries_product_no_prize_pool`
                    forces `winners_percent = 0` on one, so this block rendered "0% of the pool" over
                    a 0.00 figure — the page's most prominent number, stating that the prize is
                    nothing, on a page whose whole point is a physical object. What is collected still
                    matters (it is the escrow the fulfilment guarantee is paid from), so it moves into
                    a plain line rather than disappearing. */}
                {prize ? (
                  <div className="rounded-2xl mt-4 px-4 py-3.5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('collected')}</p>
                      <NativeAmount n={collected} symbol={nativeSymbol} size={16} />
                    </div>
                    <p className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {tPrize('collectedIsEscrow')}
                    </p>
                  </div>
                ) : (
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
                )}

                {/* ── the prize itself (marketplace P2) ── */}
                {prize && (
                  <ProductPrizePanel
                    product={prize.product}
                    category={prize.category}
                    reputation={prize.reputation}
                    viewerCountry={viewerCountry}
                    symbol={nativeSymbol}
                  />
                )}

                {/* target progress (target_based only) — collected vs the fund-raising goal */}
                {targetNativeH > 0 && (
                  <div className="rounded-2xl mt-3 px-4 py-3.5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>{t('target')}</span>
                      <span className="text-sm font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{targetPct}%</span>
                    </div>
                    <div className="relative w-full rounded-full overflow-hidden" style={{ height: 9, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                      <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${targetPct}%`, background: 'linear-gradient(90deg,#2E6B50,#C79226)', transition: 'width .3s' }} />
                    </div>
                    <div className="flex items-center justify-between mt-2">
                      <NativeAmount n={collected} symbol={nativeSymbol} size={12} bold={false} />
                      <NativeAmount n={targetNativeH} symbol={nativeSymbol} size={12} bold={false} />
                    </div>
                  </div>
                )}

                {/* buy — opens the 3-step popup (quantity → numbers → pay → receipt) */}
                {lottery.status === 'active' && (
                  <div className="mt-4">
                    {buyError && (
                      <div className="rounded-xl px-4 py-3 mb-3 text-sm"
                        style={{ background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.22)', color: 'var(--error)' }}>
                        ⚠️ {buyError}
                      </div>
                    )}
                    {/* Marketplace P2 — `blocked` folds in "we cannot post this to you". Only an
                        explicit false blocks: `undefined` means the country read has not landed, and
                        a button that greys itself out during a race reads as broken. */}
                    <button onClick={openBuy} disabled={isOwn || prizeReachesViewer === false}
                      className="ld-buy w-full py-4 rounded-2xl text-sm font-bold transition-transform hover:-translate-y-0.5"
                      style={(() => {
                        const blocked = isOwn || prizeReachesViewer === false
                        return {
                          background: blocked ? 'var(--bg-input)' : 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
                          color: blocked ? 'var(--text-secondary)' : '#fff',
                          border: blocked ? '1px solid var(--border)' : 'none',
                          boxShadow: blocked ? 'none' : '0 8px 24px rgba(28,63,42,0.28)',
                          cursor: blocked ? 'not-allowed' : 'pointer',
                        }
                      })()}>
                      <span className="flex items-center justify-center gap-2">
                        {isOwn ? `🍀 ${tBuy('yourLottery')}`
                          : prizeReachesViewer === false ? `🚫 ${tPrize('cannotShipToYou')}`
                          : (
                          <>
                            <LottieIcon src={LOTTIE_BUY} style={{ width: 28, height: 28, flexShrink: 0 }} />
                            {tBuy('buyTicket', { price: fmt(lottery.ticket_price) })}
                          </>
                        )}
                      </span>
                    </button>
                    {!isOwn && (
                      <p className="text-xs text-center mt-2" style={{ color: 'var(--text-secondary)' }}>
                        {hasTicket ? tBuy('buyMore') : t('requiresFee', { price: fmt(lottery.ticket_price), symbol: nativeSymbol })}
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

            {/* ── Prize distribution ──
                🩸 Suppressed for a product lottery. `lotteries_product_single_winner` forces
                winners_config to [{place:1,percent:100}] and `…_no_prize_pool` forces
                winners_percent to 0, so this table rendered "1st Place · 100% · 0.00 TRX" — a
                confident, itemised statement that the winner receives nothing. The prize is the
                object, and ProductPrizePanel is where it is described. */}
            {!prize && lottery.winners_config?.length > 0 && (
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
                // 🩸 The prize-pool row is dropped for a product lottery — its share is 0 by
                // construction, so it read "Prize Pool (0%) · 0.00". The platform and creator
                // rows stay: those are real, and 0/10/90 is exactly what a buyer should see.
                ...(prize ? [] : [{ dot: '#2E6B50', label: t('prizePoolPct', { percent: lottery.winners_percent }), val: prizePool }]),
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
                  <CreatorBadge size={15} title={t('hostedBy')} />
                  {lottery.creator?.username && proNames.has(lottery.creator.username) && <ProBadge size={15} />}
                </div>
              </div>
              {lottery.creator?.username && (
                <button onClick={() => router.push(`${lp}/u/${lottery.creator!.username}`)}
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
                      <LottieIcon src={LOTTIE_WALLET} style={{ width: 56, height: 56, flexShrink: 0 }} />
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
                <p className="text-xs mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'rgba(255,255,255,0.5)' }}>
                  {t('verifiedWinners', { count: winners.length })}
                  <span aria-hidden>·</span>
                  {/* echo the settled figure here too — this card is where people land */}
                  <span style={{ color: 'rgba(255,255,255,0.78)' }}>
                    {t('drawnOnAmount')}&nbsp;
                    <span className="font-bold tabular-nums" style={{ color: 'var(--gold-lite)' }}>
                      {collected.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {nativeSymbol}
                    </span>
                  </span>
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
                            onClick={() => router.push(`${lp}/u/${uname}`)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); router.push(`${lp}/u/${uname}`) } }}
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
                      {(w.ticket?.ticket_number != null || w.tx_hash) && (
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          {w.ticket?.ticket_number != null && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded-md"
                              style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)', color: '#bfe0cf' }}
                              title={`Winning ticket #${w.ticket.ticket_number}`}>
                              🎫 #{w.ticket.ticket_number}
                            </span>
                          )}
                          {w.tx_hash && (
                            <a href={explorerTxUrl(w.tx_hash, chainNet)} target="_blank" rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-mono hover:underline"
                              style={{ color: 'rgba(255,255,255,0.42)' }}>
                              {w.tx_hash.slice(0, 8)}...{w.tx_hash.slice(-6)} <span style={{ fontSize: 10 }}>↗</span>
                            </a>
                          )}
                        </div>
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

        {/* On-Chain Transactions — the lottery wallet ledger, straight from the chain */}
        <OnChainTransactions
          className="mt-5"
          txs={txs}
          loading={walletLoading}
          symbol={nativeSymbol}
          network={chainNet}
          proNames={proNames}
          lotteryId={id}
        />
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

      {/* 3-step buy popup — reserve (assign numbers) → pay → on-chain ticket receipt (PDF/QR/share) */}
      {buyModalOpen && lottery && (
        <BuyTicketModal
          lottery={{
            id: lottery.id,
            title: lottery.title,
            ticket_price: lottery.ticket_price,
            ends_at: lottery.ends_at,
            network: lottery.network,
            token: lottery.token,
            type: lottery.type,
            target_amount: lottery.target_amount ?? null,
          }}
          maxRemaining={lottery.max_tickets ? Math.max(0, lottery.max_tickets - (lottery.tickets_sold || 0)) : null}
          onClose={() => setBuyModalOpen(false)}
          onComplete={() => { setHasTicket(true); loadLottery() }}
        />
      )}

      {/* the primary Buy CTA gets the same periodic sheen as the create page's primary buttons */}
      <style>{`
        .ld-buy { position: relative; overflow: hidden; }
        .ld-buy::after { content: ''; position: absolute; top: 0; left: -60%; width: 38%; height: 100%; background: linear-gradient(100deg, transparent, rgba(255,255,255,.22), transparent); transform: skewX(-18deg); animation: ldSheen 3.6s ease-in-out infinite; }
        @keyframes ldSheen { 0% { left: -60% } 55% { left: 135% } 100% { left: 135% } }
        .ld-buy:disabled::after { animation: none; opacity: 0; }
      `}</style>
    </div>
  )
}
