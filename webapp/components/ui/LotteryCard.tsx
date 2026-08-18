'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import { coverThumb } from '@/lib/image-url'

/**
 * MY CLOVER — premium lottery card.
 * First touch-point a user has with a lottery, so it leans on the brand
 * palette (ivory + forest green + gold), a live day/hour/minute/second
 * countdown, and a Lottie accent (running hourglass while live, a "closed"
 * animation once the draw is over). The whole card is the click target —
 * no separate "Details" button.
 */

const NATIVE_ICON = '/icons/tron.png' // native-coin glyph (TRON art; other chains fall back to text)
const LOTTIE_TIME = '/lottie/lottery_time.json'   // time-based → clock/hourglass
const LOTTIE_TARGET = '/lottie/target.json'       // target-based → bullseye
const LOTTIE_GIFT = '/lottie/gift_premium.json'   // product_prize → a wrapped gift (same asset the create wizard's third type tile uses)
// Closed cards render a STATIC mark (ClosedGlyph below), never a Lottie — a browse grid full of closed
// lotteries would otherwise pay one lottie-web load + SVG animation per card for no motion benefit.

export interface LotteryCardProps {
  id: string
  title: string
  description?: string | null
  status: string
  type: string
  /** ticket price in micro-USD (native-coin-only: the USD price; buyer pays the live-rate native equiv) */
  ticketPrice: number
  ticketsSold: number
  /** total collected in the chain's NATIVE smallest units */
  totalCollected: number
  /** fund-raising target in the chain's NATIVE smallest units (target_based only) */
  targetAmount?: number | null
  /** the lottery chain's native settlement coin (defaults to TRON's TRX) */
  nativeSymbol?: string
  endsAt: string
  coverImage?: string | null
  winnerCount?: number
  onClick?: () => void
  /** optional area rendered at the bottom of the card (e.g. a Buy button) */
  footer?: ReactNode
}

const scaled = (raw: number) => (raw ? raw / 1_000_000 : 0)
// Full 2-decimals for normal magnitudes; switch to compact (K/M/B) once the
// number would grow long enough to overflow a narrow mini-card stat tile.
const fmt2 = (raw: number) => {
  const n = scaled(raw)
  if (Math.abs(n) >= 10_000)
    return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
// Whole-number counts (tickets sold / winners) with thousands separators + compact fallback.
const fmtCount = (n: number) =>
  Math.abs(n || 0) >= 100_000
    ? (n || 0).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })
    : (n || 0).toLocaleString('en-US')

interface TimeParts { d: number; h: number; m: number; s: number; ended: boolean }
function diffToParts(target: number, now: number): TimeParts {
  const diff = target - now
  if (diff <= 0) return { d: 0, h: 0, m: 0, s: 0, ended: true }
  return {
    d: Math.floor(diff / 86_400_000),
    h: Math.floor((diff % 86_400_000) / 3_600_000),
    m: Math.floor((diff % 3_600_000) / 60_000),
    s: Math.floor((diff % 60_000) / 1000),
    ended: false,
  }
}
const pad = (n: number) => String(n).padStart(2, '0')

// Ticket price is defined in USD (native-coin-only: the buyer pays the live-rate native equivalent).
function UsdAmount({ sun, size = 12 }: { sun: number; size?: number }) {
  return <span className="font-semibold tabular-nums whitespace-nowrap" style={{ fontSize: size }}>${fmt2(sun)}</span>
}
// Prize pool / collected are the chain's NATIVE coins. Wraps the symbol to a
// second line rather than overflowing when the amount is wide.
function NativeAmount({ sun, symbol, size = 12 }: { sun: number; symbol: string; size?: number }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-center gap-x-1 font-semibold leading-tight" style={{ fontSize: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={NATIVE_ICON} alt="" width={size + 1} height={size + 1} style={{ display: 'block', flexShrink: 0 }} />
      <span className="tabular-nums whitespace-nowrap">{fmt2(sun)}</span>
      <span className="whitespace-nowrap" style={{ fontSize: size - 3, fontWeight: 500, color: 'var(--text-secondary)' }}>{symbol}</span>
    </span>
  )
}

function CountdownUnit({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col items-center" style={{ flex: 1, maxWidth: 52 }}>
      <div
        className="w-full rounded-md flex items-center justify-center font-bold tabular-nums"
        style={{
          padding: '3px 0',
          fontSize: 15,
          color: '#fff',
          background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.15), 0 1px 3px rgba(28,63,42,0.2)',
          letterSpacing: 0.5,
        }}
      >
        {pad(value)}
      </div>
      <span style={{ fontSize: 8, fontWeight: 600, letterSpacing: 0.6, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
        {label}
      </span>
    </div>
  )
}

function Sep() {
  return <span className="font-bold pb-3" style={{ fontSize: 13, color: 'var(--gold)' }}>:</span>
}

/**
 * Static "closed" mark — the closed-state stand-in for the live countdown's Lottie. Inline SVG padlock:
 * no lottie-web load, no per-frame SVG animation, so a grid full of closed cards stays cheap. Neutral
 * (muted) so it reads right for every terminal state (completed / cancelled / refunded / sealed / …).
 */
function ClosedGlyph() {
  return (
    <svg width={40} height={40} viewBox="0 0 24 24" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      <rect x="4.75" y="10.5" width="14.5" height="9.75" rx="2.4"
        fill="var(--bg-input)" stroke="var(--text-secondary)" strokeWidth="1.5" />
      <path d="M8 10.5V7.9a4 4 0 0 1 8 0v2.6" fill="none"
        stroke="var(--text-secondary)" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M12 14.2v2.4" stroke="var(--text-secondary)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export default function LotteryCard(props: LotteryCardProps) {
  const {
    title, description, status, type, ticketPrice, ticketsSold,
    totalCollected, targetAmount, nativeSymbol = 'TRX', endsAt, coverImage, winnerCount, onClick, footer,
  } = props

  const t = useTranslations('lotteryCard')
  const tStatus = useTranslations('status')
  const [now, setNow] = useState(() => Date.now())

  const target = endsAt ? new Date(endsAt).getTime() : 0
  const parts = diffToParts(target, now)
  // Not open for buying → render "closed" (grayscale cover, static closed mark, no live countdown). Covers
  // the draw-in-progress states too: `sealed` (target hit, entries frozen, draw pending) and `drawing`.
  const isClosed = status === 'completed' || status === 'closed' || status === 'cancelled'
    || status === 'sealed' || status === 'drawing' || status === 'refunding' || status === 'refunded' || parts.ended

  // Only a live, still-counting card needs the per-second re-render. Once closed — a terminal status OR the
  // countdown reaching zero — no countdown is shown, so a setInterval + full re-render every second is pure
  // waste; the browse grid previously ran one ticker PER card regardless of state. When `isClosed` flips
  // true (a live card's timer ends) the effect re-runs and clears the interval, so ticking stops on its own.
  useEffect(() => {
    if (isClosed) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [isClosed])
  const isTimeBased = type === 'time_based'
  const isTargetBased = type === 'target_based'
  // Marketplace P2. Before this, `type` was a two-way question and every branch was written as
  // `isTimeBased ? … : …` — so a product lottery inherited the target-based answer everywhere: it was
  // LABELLED "target based", drew a bullseye, and counted down to "draw closes in" instead of to its
  // own deadline. Naming the third type is what makes those branches say what they mean.
  const isProduct = type === 'product_prize'
  const targetPct = isTargetBased && targetAmount ? Math.min(100, Math.round((totalCollected / targetAmount) * 100)) : 0

  const statusStyle: Record<string, { bg: string; fg: string; bd: string }> = {
    active:    { bg: 'rgba(46,107,80,0.12)',  fg: 'var(--success)', bd: 'rgba(46,107,80,0.3)' },
    draft:     { bg: 'rgba(199,146,38,0.12)', fg: 'var(--gold)',    bd: 'rgba(199,146,38,0.3)' },
    completed: { bg: 'rgba(106,101,88,0.12)', fg: 'var(--text-secondary)', bd: 'var(--border)' },
    closed:    { bg: 'rgba(106,101,88,0.12)', fg: 'var(--text-secondary)', bd: 'var(--border)' },
    cancelled: { bg: 'rgba(192,73,47,0.12)',  fg: 'var(--error)',   bd: 'rgba(192,73,47,0.3)' },
    sealed:    { bg: 'rgba(199,146,38,0.12)', fg: 'var(--gold)',    bd: 'rgba(199,146,38,0.3)' },
    drawing:   { bg: 'rgba(199,146,38,0.12)', fg: 'var(--gold)',    bd: 'rgba(199,146,38,0.3)' },
    refunding: { bg: 'rgba(199,146,38,0.12)', fg: 'var(--gold)',    bd: 'rgba(199,146,38,0.3)' },
    refunded:  { bg: 'rgba(106,101,88,0.12)', fg: 'var(--text-secondary)', bd: 'var(--border)' },
  }
  const st = statusStyle[status] ?? statusStyle.active
  const statusLabel = ['active', 'draft', 'completed', 'closed', 'cancelled', 'sealed', 'drawing', 'refunding', 'refunded'].includes(status) ? tStatus(status) : status

  return (
    <div
      onClick={onClick}
      className="rounded-2xl overflow-hidden transition-all duration-200 hover:-translate-y-0.5"
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        boxShadow: '0 1px 2px rgba(28,63,42,0.04), 0 8px 24px rgba(28,63,42,0.06)',
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      {/* ── Cover ── */}
      <div className="relative" style={{ height: 168 }}>
        {coverImage ? (
          // Serve a resized/edge-cached thumbnail, not the raw 1–5 MB upload: at 168px tall a full-res
          // cover is ~35× larger than needed and its main-thread decode is what janks the browse grid.
          // `loading="lazy"` + `decoding="async"` keep off-screen covers off the critical path.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={coverThumb(coverImage, { size: 1000, quality: 65 }) ?? coverImage}
            alt={title}
            loading="lazy"
            decoding="async"
            style={{
              width: '100%', height: '100%', objectFit: 'cover', display: 'block',
              filter: isClosed ? 'grayscale(0.55) brightness(0.92)' : 'none',
            }}
          />
        ) : (
          <div style={{ width: '100%', height: '100%', background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }} />
        )}

        {/* gradient for top-badge legibility + brand tint */}
        <div className="absolute inset-0 pointer-events-none"
          style={{ background: 'linear-gradient(180deg, rgba(26,24,20,0.32) 0%, transparent 38%)' }} />

        {/* type badge */}
        <div className="absolute top-3 left-3">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold"
            style={{ background: 'rgba(26,24,20,0.55)', backdropFilter: 'blur(6px)', color: '#fff', border: '1px solid rgba(255,255,255,0.18)' }}>
            {isProduct ? `🎁 ${t('productPrize')}` : isTimeBased ? t('timeBased') : t('targetBased')}
          </span>
        </div>

        {/* status badge */}
        <div className="absolute top-3 right-3">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold"
            style={{ background: 'rgba(255,255,255,0.92)', backdropFilter: 'blur(6px)', color: st.fg, border: `1px solid ${st.bd}` }}>
            {status === 'active' && <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />}
            {statusLabel}
          </span>
        </div>
      </div>

      {/* ── Countdown strip (floats over the cover/body seam) ── */}
      <div className="px-4">
        <div className="rounded-xl flex items-center gap-2.5 px-3 py-2"
          style={{
            marginTop: -26, position: 'relative', zIndex: 2,
            background: 'rgba(255,255,255,0.96)', backdropFilter: 'blur(8px)',
            border: '1px solid var(--border)',
            boxShadow: '0 6px 20px rgba(28,63,42,0.12)',
          }}>
          {isClosed ? (
            <ClosedGlyph />
          ) : (
            <LottieIcon
              // A product lottery is DEADLINE-driven (it has ends_at and no target), so it takes the
              // clock's semantics with its own glyph — the gift the create wizard already uses for it.
              src={isProduct ? LOTTIE_GIFT : isTimeBased ? LOTTIE_TIME : LOTTIE_TARGET}
              style={{ width: 46, height: 46, flexShrink: 0 }}
              loop
            />
          )}
          {isClosed ? (
            <div className="flex-1">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('thisLotteryIs')}</p>
              <p className="font-bold" style={{ fontSize: 15, color: 'var(--text-primary)' }}>{tStatus('closed')}</p>
            </div>
          ) : (
            <div className="flex-1">
              <p className="mb-1 font-medium" style={{ fontSize: 9, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                {isTimeBased || isProduct ? t('timeRemaining') : t('drawClosesIn')}
              </p>
              <div className="flex items-end justify-center gap-2">
                <CountdownUnit value={parts.d} label={t('days')} />
                <Sep />
                <CountdownUnit value={parts.h} label={t('hrs')} />
                <Sep />
                <CountdownUnit value={parts.m} label={t('min')} />
                <Sep />
                <CountdownUnit value={parts.s} label={t('sec')} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Body ── */}
      <div className="px-4 pt-3 pb-4">
        <h3 className="font-bold leading-tight mb-1" style={{ fontSize: 17, color: 'var(--text-primary)' }}>
          {title}
        </h3>
        {description && (
          <p className="text-xs mb-3 line-clamp-2" style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            {description}
          </p>
        )}
        {!description && <div className="mb-3" />}

        {/* stat tiles */}
        <div className="grid grid-cols-3 gap-1.5">
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{t('ticket')}</p>
            <div className="flex justify-center min-w-0"><UsdAmount sun={ticketPrice} /></div>
          </div>
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{winnerCount != null ? t('winners') : t('sold')}</p>
            <p className="font-semibold tabular-nums" style={{ fontSize: 12 }}>{fmtCount(winnerCount != null ? winnerCount : ticketsSold)}</p>
          </div>
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0"
            style={{ background: 'linear-gradient(135deg,rgba(199,146,38,0.10),rgba(232,197,120,0.12))', border: '1px solid rgba(199,146,38,0.25)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{t('prizePool')}</p>
            <div className="flex justify-center min-w-0"><NativeAmount sun={totalCollected} symbol={nativeSymbol} /></div>
          </div>
        </div>

        {/* target progress (target_based only) — collected vs fund-raising goal */}
        {isTargetBased && targetAmount != null && targetAmount > 0 && (
          <div className="mt-3">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('target')}</span>
              <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{targetPct}%</span>
            </div>
            <div className="relative w-full rounded-full overflow-hidden" style={{ height: 7, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
              <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${targetPct}%`, background: 'linear-gradient(90deg,#2E6B50,#C79226)', transition: 'width .3s' }} />
            </div>
            <p className="text-[11px] mt-1 text-right tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {fmt2(totalCollected)} / {fmt2(targetAmount)} {nativeSymbol}
            </p>
          </div>
        )}

        {footer && <div className="mt-3">{footer}</div>}
      </div>
    </div>
  )
}
