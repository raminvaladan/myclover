'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import LotteryComments from '@/components/ui/LotteryComments'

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
  creator: { username: string } | null
  category: { name: string; icon: string } | null
  cover_image: string | null
}

interface OnChainTx {
  tx_hash: string
  from: string
  to: string
  amount_usdt: number
  timestamp: number
  direction: 'in' | 'out'
  counterparty_address: string
  counterparty_username: string | null
  is_platform_user: boolean
  sender_username: string | null
}

interface LotteryWalletData {
  usdt_balance: number
  trx_balance: number
  transactions: OnChainTx[]
  unique_participants: number
}

interface LotteryWinner {
  place: number
  percent: number
  prize_amount: number
  prize_percent: number
  tx_hash: string | null
  draw_pool: string
  user: { username: string } | null
}

export default function LotteryDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [lottery, setLottery] = useState<Lottery | null>(null)
  const [walletData, setWalletData] = useState<LotteryWalletData | null>(null)
  const [winners, setWinners] = useState<LotteryWinner[]>([])
  const [authUserId, setAuthUserId] = useState('')
  const [hasTicket, setHasTicket] = useState(false)
  const [loading, setLoading] = useState(true)
  const [walletLoading, setWalletLoading] = useState(true)
  const [buying, setBuying] = useState(false)
  const [buyError, setBuyError] = useState('')
  const [buySuccess, setBuySuccess] = useState(false)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())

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
    if (!lottery?.lottery_wallet_address) return
    const interval = setInterval(() => loadOnChain(lottery.lottery_wallet_address), 15_000)
    return () => clearInterval(interval)
  }, [lottery?.lottery_wallet_address])

  const handleBuy = async () => {
    if (!authUserId) { router.push('/login'); return }
    if (lottery?.creator_id === authUserId) {
      setBuyError('You cannot buy tickets for your own lottery')
      return
    }
    setBuying(true)
    setBuyError('')
    try {
      const res = await fetch(`/api/lottery/${id}/tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Failed')
      setBuySuccess(true)
      setHasTicket(true)
      setTimeout(() => { setBuySuccess(false); loadLottery() }, 4000)
    } catch (e: unknown) {
      setBuyError((e as Error).message)
    } finally {
      setBuying(false)
    }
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
  const fmtDate = (ts: number) => new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  const timeLeft = () => {
    if (!lottery?.ends_at) return '—'
    const diff = new Date(lottery.ends_at).getTime() - now
    if (diff <= 0) return 'Ended'
    const d = Math.floor(diff / 86_400_000)
    const h = Math.floor((diff % 86_400_000) / 3_600_000)
    const m = Math.floor((diff % 3_600_000) / 60_000)
    if (d > 0) return `${d}d ${h}h left`
    return `${h}h ${m}m left`
  }
  const isOwn = lottery?.creator_id === authUserId
  const prizePool = lottery && walletData
    ? (walletData.usdt_balance * (lottery.winners_percent / 100))
    : lottery
    ? (lottery.total_collected / 1_000_000) * (lottery.winners_percent / 100)
    : 0

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-primary)' }}>
      <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
    </div>
  )
  if (!lottery) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-primary)' }}>
      <p style={{ color: 'var(--text-secondary)' }}>Lottery not found</p>
    </div>
  )

  return (
    <div className="min-h-screen pb-8" style={{ background: 'var(--bg-primary)' }}>

      {/* Header (paddingRight clears the dashboard's floating chat/notification icons) */}
      <div className="sticky top-0 z-10 py-3 flex items-center gap-3"
        style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)', paddingLeft: 16, paddingRight: 124 }}>
        <button onClick={() => router.back()} className="text-sm px-3 py-1.5 rounded-lg"
          style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          ← Back
        </button>
        <h1 className="flex-1 font-semibold truncate text-sm">{lottery.title}</h1>
        <span className="text-xs px-2 py-1 rounded-lg flex-shrink-0"
          style={{ background: lottery.status === 'active' ? 'rgba(16,185,129,0.1)' : 'rgba(100,116,139,0.1)', color: lottery.status === 'active' ? 'var(--success)' : 'var(--text-secondary)', border: `1px solid ${lottery.status === 'active' ? 'rgba(16,185,129,0.2)' : 'var(--border)'}` }}>
          {lottery.status}
        </span>
      </div>

      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">

        {/* Info Card */}
        <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          {lottery.cover_image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={lottery.cover_image} alt={lottery.title}
              style={{ width: '100%', maxHeight: 240, objectFit: 'cover', display: 'block' }} />
          )}
          <div className="p-5">
          <div className="flex items-start justify-between mb-3">
            <div>
              <h2 className="font-bold text-lg leading-tight">{lottery.title}</h2>
              <div className="flex items-center gap-2 mt-1">
                {lottery.category && <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{lottery.category.icon} {lottery.category.name}</span>}
                <span className="text-xs px-2 py-0.5 rounded-md" style={{ background: 'rgba(37,99,235,0.1)', color: 'var(--accent)' }}>
                  {lottery.type === 'time_based' ? '⏱ Time based' : '🎯 Target based'}
                </span>
              </div>
            </div>
          </div>
          {lottery.description && (
            <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>{lottery.description}</p>
          )}
          <div className="grid grid-cols-3 gap-2 mb-4">
            {[
              { label: 'Ticket', value: `${fmt(lottery.ticket_price)} USDT` },
              { label: 'Sold', value: `${lottery.tickets_sold}${lottery.max_tickets ? `/${lottery.max_tickets}` : ''}` },
              { label: 'Time Left', value: timeLeft() },
              { label: 'Collected', value: walletData ? `${walletData.usdt_balance.toFixed(2)} USDT` : '...' },
              { label: `Prize Pool (${lottery.winners_percent}%)`, value: walletData ? `${(walletData.usdt_balance * lottery.winners_percent / 100).toFixed(2)} USDT` : '...' },
              { label: `Platform Fee (${lottery.platform_fee_percent}%)`, value: walletData ? `${(walletData.usdt_balance * lottery.platform_fee_percent / 100).toFixed(2)} USDT` : '...' },
              { label: `Creator Fee (${lottery.creator_fee_percent}%)`, value: walletData ? `${(walletData.usdt_balance * lottery.creator_fee_percent / 100).toFixed(2)} USDT` : '...' },
              { label: 'Winners', value: lottery.winner_count },
              { label: 'Creator', value: `@${lottery.creator?.username ?? '—'}` },
              { label: 'Participants', value: walletData ? walletData.unique_participants : '—' },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-xl p-3" style={{ background: 'rgba(0,0,0,0.02)', border: '1px solid var(--border)' }}>
                <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{label}</p>
                <p className="text-xs font-semibold">{value}</p>
              </div>
            ))}
          </div>

          {/* Winners distribution */}
          {lottery.winners_config?.length > 0 && (
            <div className="pt-3" style={{ borderTop: '1px solid var(--border)' }}>
              <p className="text-xs font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>PRIZE DISTRIBUTION</p>
              <div className="flex gap-2">
                {lottery.winners_config.slice(0, 3).map((w, i) => (
                  <div key={`winner-${i}-${w.place ?? i}`} className="flex-1 rounded-xl p-2.5 text-center"
                    style={{ background: (w.place ?? i+1) === 1 ? 'rgba(234,179,8,0.08)' : (w.place ?? i+1) === 2 ? 'rgba(148,163,184,0.08)' : 'rgba(205,127,50,0.08)', border: `1px solid ${(w.place ?? i+1) === 1 ? 'rgba(234,179,8,0.15)' : (w.place ?? i+1) === 2 ? 'rgba(148,163,184,0.15)' : 'rgba(205,127,50,0.15)'}` }}>
                    <p className="text-base mb-0.5">{(w.place ?? i+1) === 1 ? '🥇' : (w.place ?? i+1) === 2 ? '🥈' : '🥉'}</p>
                    <p className="text-xs font-bold">{w.percent != null ? `${w.percent}%` : '—'}</p>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{walletData && w.percent != null ? (walletData.usdt_balance * lottery.winners_percent / 100 * w.percent / 100).toFixed(2) : '...'}</p>
                  </div>
                ))}
                {lottery.winners_config.length > 3 && (
                  <div className="flex-1 rounded-xl p-2.5 text-center" style={{ background: 'rgba(0,0,0,0.02)', border: '1px solid var(--border)' }}>
                    <p className="text-xs font-bold mt-3">+{lottery.winners_config.length - 3}</p>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>more</p>
                  </div>
                )}
              </div>
            </div>
          )}
          </div>
        </div>

        {/* Winners Section — only when completed */}
        {lottery.status === 'completed' && winners.length > 0 && (
          <div className="rounded-2xl overflow-hidden"
            style={{ background: 'linear-gradient(135deg,#0d1f0d,#0a1a0a)', border: '1px solid rgba(16,185,129,0.3)' }}>
            <div className="px-5 py-4" style={{ borderBottom: '1px solid rgba(16,185,129,0.2)' }}>
              <div className="flex items-center gap-2">
                <span className="text-lg">🏆</span>
                <p className="text-sm font-semibold" style={{ color: 'var(--success)' }}>WINNERS</p>
                <span className="text-xs px-2 py-0.5 rounded-md ml-auto"
                  style={{ background: 'rgba(16,185,129,0.15)', color: 'var(--success)' }}>Completed</span>
              </div>
            </div>
            {winners.map((w, i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-4"
                style={{ borderBottom: i < winners.length - 1 ? '1px solid rgba(16,185,129,0.1)' : 'none' }}>
                <div className="w-10 h-10 rounded-full flex items-center justify-center text-lg flex-shrink-0"
                  style={{ background: w.place === 1 ? 'rgba(234,179,8,0.15)' : w.place === 2 ? 'rgba(148,163,184,0.15)' : 'rgba(205,127,50,0.15)' }}>
                  {w.place === 1 ? '🥇' : w.place === 2 ? '🥈' : '🥉'}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">@{(w.user as { username: string } | null)?.username ?? '—'}</span>
                    <span className="text-xs px-1.5 py-0.5 rounded-md"
                      style={{ background: w.draw_pool === 'merit' ? 'rgba(99,102,241,0.15)' : 'rgba(59,130,246,0.15)', color: w.draw_pool === 'merit' ? '#a5b4fc' : '#60a5fa' }}>
                      {w.draw_pool === 'merit' ? '⭐ merit' : '🎲 random'}
                    </span>
                  </div>
                  {w.tx_hash && (
                    <p className="text-xs font-mono mt-0.5" style={{ color: 'rgba(100,116,139,0.7)' }}>
                      {w.tx_hash.slice(0, 8)}...{w.tx_hash.slice(-6)}
                    </p>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="text-sm font-bold" style={{ color: 'var(--success)' }}>+{(w.prize_amount / 1_000_000).toFixed(2)}</p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>USDT ({w.prize_percent}%)</p>
                </div>
              </div>
            ))}
          </div>
        )}
        {lottery.lottery_wallet_address && (
      <div className="rounded-2xl p-5 relative overflow-hidden"
        style={{ background: 'linear-gradient(135deg,#EFF6FF,#F0F9FF)', border: '1px solid #BFDBFE' }}>
      <div className="absolute top-0 right-0 w-40 h-40 pointer-events-none"
        style={{ background: 'radial-gradient(circle,rgba(37,99,235,0.06) 0%,transparent 70%)', transform: 'translate(30%,-30%)' }} />
            <div className="relative z-10">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg flex items-center justify-center text-sm"
                    style={{ background: 'rgba(37,99,235,0.2)', border: '1px solid rgba(37,99,235,0.3)' }}>💎</div>
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Lottery Wallet · On-Chain</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {walletLoading
                    ? <div className="w-3 h-3 rounded-full border border-t-transparent animate-spin" style={{ borderColor: 'var(--text-secondary)', borderTopColor: 'transparent' }} />
                    : <><div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                      <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>live</span></>
                  }
                </div>
              </div>

              <div className="mb-4">
                <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Collected (on-chain)</p>
                <div className="flex items-baseline gap-2">
                  <span className="text-3xl font-bold">
                    {walletData ? walletData.usdt_balance.toFixed(2) : '—'}
                  </span>
                  <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>USDT</span>
                </div>
              </div>

              <div>
                <p className="text-xs mb-2" style={{ color: 'var(--text-secondary)' }}>Lottery wallet address (public)</p>
                <div className="flex items-center gap-2 rounded-xl px-4 py-3"
                  style={{ background: 'rgba(37,99,235,0.04)', border: '1px solid rgba(37,99,235,0.12)' }}>
                  <span className="text-sm font-mono flex-1">{shortAddr(lottery.lottery_wallet_address)}</span>
                  <button onClick={copyAddr} className="text-xs px-3 py-1 rounded-lg flex-shrink-0"
                    style={{ background: copied ? 'rgba(16,185,129,0.15)' : 'rgba(37,99,235,0.15)', border: `1px solid ${copied ? 'rgba(16,185,129,0.3)' : 'rgba(37,99,235,0.3)'}`, color: copied ? 'var(--success)' : 'var(--accent)', cursor: 'pointer' }}>
                    {copied ? '✓ Copied' : 'Copy'}
                  </button>
                </div>
                <p className="text-xs mt-2 font-mono break-all" style={{ color: 'rgba(100,116,139,0.6)' }}>
                  {lottery.lottery_wallet_address}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Buy Ticket */}
        {lottery.status === 'active' && (
          <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            {buyError && (
              <div className="rounded-xl px-4 py-3 mb-4 text-sm"
                style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', color: 'var(--error)' }}>
                ⚠️ {buyError}
              </div>
            )}
            {buySuccess && (
              <div className="rounded-xl px-4 py-3 mb-4 text-sm"
                style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)', color: 'var(--success)' }}>
                ✓ Ticket purchased! Transaction visible on blockchain shortly.
              </div>
            )}
            <button onClick={handleBuy} disabled={buying || isOwn || hasTicket}
              className="w-full py-3.5 rounded-xl text-sm font-semibold"
              style={{
                background: isOwn || hasTicket ? 'rgba(100,116,139,0.1)' : 'linear-gradient(135deg,#1D4ED8,#2563EB)',
                color: isOwn || hasTicket ? 'var(--text-secondary)' : '#fff',
                border: isOwn || hasTicket ? '1px solid var(--border)' : 'none',
                boxShadow: isOwn || hasTicket ? 'none' : '0 0 20px rgba(37,99,235,0.3)',
                cursor: (buying || isOwn || hasTicket) ? 'not-allowed' : 'pointer',
                opacity: buying ? 0.7 : 1,
              }}>
              {isOwn ? 'Your lottery' : hasTicket ? '✓ Already have a ticket' : buying ? '⏳ Processing...' : `🎫 Buy Ticket — ${fmt(lottery.ticket_price)} USDT`}
            </button>
            {!isOwn && (
              <p className="text-xs text-center mt-2" style={{ color: 'var(--text-secondary)' }}>
                Requires {fmt(lottery.ticket_price)} USDT + ~10 TRX for network fee
              </p>
            )}
          </div>
        )}

        {/* On-Chain Transactions */}
        <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
            <div>
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>ON-CHAIN TRANSACTIONS</p>
              <p className="text-xs mt-0.5" style={{ color: 'rgba(100,116,139,0.6)' }}>Verified on TRON blockchain — public data</p>
            </div>
            <div className="flex items-center gap-1.5">
              {walletLoading
                ? <div className="w-3 h-3 rounded-full border border-t-transparent animate-spin" style={{ borderColor: 'var(--text-secondary)', borderTopColor: 'transparent' }} />
                : <><div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>blockchain</span></>
              }
            </div>
          </div>

          {!walletData || walletData.transactions.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-2xl mb-2">🔗</p>
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                {walletLoading ? 'Loading from blockchain...' : 'No on-chain transactions yet. Be the first!'}
              </p>
            </div>
          ) : (
            walletData.transactions.map((tx, i) => (
              <div key={tx.tx_hash} className="flex items-center gap-3 px-5 py-4"
              style={{ borderBottom: i < walletData.transactions.length - 1 ? '1px solid var(--border)' : 'none' }}>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 text-sm"
              style={{ background: tx.direction === 'in' ? 'rgba(37,99,235,0.1)' : 'rgba(239,68,68,0.08)' }}>
                {tx.direction === 'in' ? (tx.is_platform_user ? '🎫' : '🔗') : '↑'}
              </div>
              <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
              {tx.is_platform_user ? (
                <span className="text-sm font-medium">@{tx.counterparty_username}</span>
              ) : (
              <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>Unknown</span>
              )}
                <span className="text-xs px-1.5 py-0.5 rounded-md"
                  style={{ background: tx.direction === 'in' ? 'rgba(37,99,235,0.1)' : 'rgba(239,68,68,0.08)', color: tx.direction === 'in' ? 'var(--accent)' : 'var(--error)' }}>
                {tx.direction === 'in' ? 'received' : 'sent'}
                </span>
              </div>
              <p className="text-xs font-mono" style={{ color: 'rgba(100,116,139,0.7)' }}>
                {shortHash(tx.tx_hash)}
                </p>
                <p className="text-xs mt-0.5" style={{ color: 'rgba(100,116,139,0.5)' }}>
                {fmtDate(tx.timestamp)}
              </p>
              </div>
              <div className="text-right">
                <p className="text-sm font-bold" style={{ color: tx.direction === 'in' ? 'var(--success)' : 'var(--error)' }}>
                    {tx.direction === 'in' ? '+' : '-'}{tx.amount_usdt.toFixed(2)}
                  </p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>USDT</p>
                </div>
              </div>
            ))
          )}
        </div>

      </div>

      {/* Comments */}
      {lottery && (
        <LotteryComments
          lotteryId={lottery.id}
          lotteryStatus={lottery.status}
          lotteryCreatorId={lottery.creator_id}
          currentUserId={authUserId}
        />
      )}

    </div>
  )
}
