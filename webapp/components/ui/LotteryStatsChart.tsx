'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'

/**
 * MY CLOVER — lottery activity & stats card.
 *
 * A single-series, time-bucketed bar chart of deposits (incoming on-chain native
 * coin) so a creator can read which hours/days performed best, plus the page-view
 * count. Public, for transparency. The data is real: deposits are the lottery
 * wallet's incoming on-chain transactions.
 *
 * Live: for an open lottery the trailing window is anchored to *now* and advances
 * on a ticker, so the chart tracks real time between the parent's 30s on-chain
 * refresh instead of freezing on the timestamp of the last fetch. A closed lottery
 * anchors to its end time so its figures are stable forever.
 *
 * Colour: one hue, light→dark, for magnitude (never a rainbow); the peak bucket is
 * picked out in brand gold as a highlight and carries a direct label, so the gold
 * is never the only thing distinguishing it.
 */

const LOTTIE_EMPTY = '/lottie/bar_chart_loader.json'

/** Gold, darkened to clear 4.5:1 on the white card. `--gold` (#C79226) is 2.8:1 —
 *  fine as a bar fill, not as small text. */
const GOLD_INK = '#8A6516'
const BAR_GREEN = 'linear-gradient(180deg,#3E8C68,#1C3F2A)'
const BAR_GREEN_HOVER = 'linear-gradient(180deg,#4CA37B,#2A5C3F)'
const BAR_GOLD = 'linear-gradient(180deg,#E8C578,#C79226)'
const BAR_GOLD_HOVER = 'linear-gradient(180deg,#F2D699,#D9A337)'

export interface DepositPoint {
  timestamp: number // ms
  amount_native: number
}

interface Timeframe {
  key: string
  ms: number
  buckets: number
  /** how to label a bucket's start time */
  fmt: (d: Date) => string
}

const hm = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const hr = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit' }) + 'h'
const dm = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
const mo = (d: Date) => d.toLocaleDateString('en-US', { month: 'short' })

const TIMEFRAMES: Timeframe[] = [
  { key: '15m', ms: 15 * 60_000, buckets: 15, fmt: hm },
  { key: '1h', ms: 60 * 60_000, buckets: 12, fmt: hm },
  { key: '5h', ms: 5 * 60 * 60_000, buckets: 10, fmt: hm },
  { key: '1d', ms: 24 * 60 * 60_000, buckets: 12, fmt: hr },
  { key: '1mo', ms: 30 * 24 * 60 * 60_000, buckets: 15, fmt: dm },
  { key: '3mo', ms: 90 * 24 * 60 * 60_000, buckets: 12, fmt: dm },
  { key: '6mo', ms: 180 * 24 * 60 * 60_000, buckets: 12, fmt: dm },
  { key: '1y', ms: 365 * 24 * 60 * 60_000, buckets: 12, fmt: mo },
]

const fmtAmount = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const CHART_H = 118
/** Tallest the tooltip gets (value + range + footer). It is anchored by its bottom
 *  edge and grows upward, so the anchor must stay this far below the plot's top or
 *  the card escapes the plot and lands on the timeframe buttons. */
const TOOLTIP_H = 76

export default function LotteryStatsChart({
  deposits,
  views,
  symbol = 'TRX',
  anchorTime,
}: {
  deposits: DepositPoint[]
  views: number
  symbol?: string
  /** set for a closed lottery — freezes the window at its end time */
  anchorTime?: number
}) {
  const t = useTranslations('statsChart')
  const [tfKey, setTfKey] = useState('1d')
  const [hovered, setHovered] = useState<number | null>(null)
  const tf = TIMEFRAMES.find((f) => f.key === tfKey) ?? TIMEFRAMES[3]

  const live = anchorTime === undefined

  // The live cursor. Short windows want a second-by-second edge; a 1-year window
  // does not, so the tick scales with the bucket size rather than burning a render
  // every second for a bar that moves once a month.
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const bucketMs = tf.ms / tf.buckets
    const period = Math.min(30_000, Math.max(1_000, Math.round(bucketMs / 60)))
    const id = setInterval(() => setNowTick(Date.now()), period)
    return () => clearInterval(id)
  }, [live, tf])

  const { bars, total, count, peakIdx, bucketMs } = useMemo(() => {
    // For a closed lottery, anchor the window to the lottery's end time so the
    // figures stay STABLE forever (deposits never "age out" of a trailing
    // now-based window). Active lotteries keep tracking live time.
    const now = anchorTime ?? nowTick
    const start = now - tf.ms
    const size = tf.ms / tf.buckets
    const bars = Array.from({ length: tf.buckets }, (_, i) => ({
      sum: 0,
      count: 0,
      start: start + i * size,
    }))
    let total = 0
    let count = 0
    for (const d of deposits) {
      if (d.timestamp < start || d.timestamp > now) continue
      const idx = Math.min(tf.buckets - 1, Math.max(0, Math.floor((d.timestamp - start) / size)))
      bars[idx].sum += d.amount_native
      bars[idx].count += 1
      total += d.amount_native
      count += 1
    }
    // A "peak" only means something against other buckets — with a single filled
    // bucket the gold highlight and its direct label would just be decoration.
    let peakIdx = -1
    const filled = bars.filter((b) => b.sum > 0).length
    if (filled >= 2) {
      bars.forEach((b, i) => {
        if (b.sum > 0 && (peakIdx < 0 || b.sum > bars[peakIdx].sum)) peakIdx = i
      })
    }
    return { bars, total, count, peakIdx, bucketMs: size }
  }, [deposits, tf, anchorTime, nowTick])

  const max = Math.max(...bars.map((b) => b.sum), 1)

  // close the tooltip when the pointer leaves the plot entirely
  const plotRef = useRef<HTMLDivElement>(null)

  const barHeight = (sum: number) => (sum > 0 ? Math.max(6, (sum / max) * (CHART_H - 10)) : 2)

  const rangeLabel = (i: number) =>
    `${tf.fmt(new Date(bars[i].start))} – ${tf.fmt(new Date(bars[i].start + bucketMs))}`

  return (
    <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
      {/* ── header ── */}
      <div className="flex items-center gap-2 mb-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/stocks.png" alt="" width={18} height={18} style={{ display: 'block' }} />
        <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>
          {t('title')}
        </p>
        {live && (
          <span
            className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full uppercase"
            style={{
              background: 'rgba(46,107,80,0.1)',
              color: 'var(--success)',
              border: '1px solid rgba(46,107,80,0.22)',
              letterSpacing: 0.6,
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
            {t('live')}
          </span>
        )}
        <span
          className="ml-auto inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full"
          style={{ background: 'rgba(28,63,42,0.06)', color: 'var(--accent)', border: '1px solid var(--border)' }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          {t('views', { count: views })}
        </span>
      </div>

      {/* ── headline figures ── */}
      <div className="flex items-end gap-4 mb-3">
        <div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('depositsRange')}</p>
          <div className="flex items-baseline gap-1.5">
            <span className="font-bold tabular-nums" style={{ fontSize: 26, color: 'var(--accent)', letterSpacing: -0.5 }}>
              {fmtAmount(total)}
            </span>
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{symbol}</span>
          </div>
        </div>
        <div className="pb-1.5">
          <span className="text-xs px-2 py-0.5 rounded-md" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--success)' }}>
            {t('depositsCount', { count })}
          </span>
        </div>
      </div>

      {/* ── timeframe selector — one row, above the plot it scopes ── */}
      <div className="flex flex-wrap gap-1.5 mb-3">
        {TIMEFRAMES.map((frame) => {
          const active = frame.key === tfKey
          return (
            <button
              key={frame.key}
              onClick={() => { setTfKey(frame.key); setHovered(null) }}
              aria-pressed={active}
              className="text-xs px-2.5 py-1 rounded-lg font-medium transition-colors"
              style={{
                background: active ? 'linear-gradient(135deg,#1C3F2A,#2E6B50)' : 'var(--bg-input)',
                color: active ? '#fff' : 'var(--text-secondary)',
                border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
                cursor: 'pointer',
              }}
            >
              {t(`tf.${frame.key}`)}
            </button>
          )
        })}
      </div>

      {/* ── plot ── */}
      <div
        ref={plotRef}
        className="relative"
        style={{ height: CHART_H }}
        onPointerLeave={() => setHovered(null)}
      >
        {/* recessive gridlines + baseline */}
        {[0.25, 0.5, 0.75].map((f) => (
          <div key={f} className="absolute left-0 right-0 pointer-events-none" style={{ bottom: CHART_H * f, borderTop: '1px dashed var(--border)', opacity: 0.55 }} />
        ))}
        <div className="absolute left-0 right-0 pointer-events-none" style={{ bottom: 0, borderTop: '1px solid var(--border)' }} />

        {count === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <LottieIcon src={LOTTIE_EMPTY} style={{ width: 78, height: 78 }} />
            <span className="text-xs font-medium" style={{ color: 'var(--text-primary)', marginTop: -6 }}>{t('noDeposits')}</span>
            <span className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('noDepositsSub')}</span>
          </div>
        ) : (
          <div className="flex items-end justify-between h-full" style={{ gap: 2 }}>
            {bars.map((b, i) => {
              const h = barHeight(b.sum)
              const isPeak = i === peakIdx
              const isHot = hovered === i
              return (
                // The whole column is the hit target — bigger than the mark it selects,
                // and it works for a 2px empty stub as well as a full-height bar.
                <div
                  key={i}
                  tabIndex={0}
                  role="button"
                  aria-label={`${rangeLabel(i)}: ${fmtAmount(b.sum)} ${symbol}, ${t('depositsCount', { count: b.count })}`}
                  onPointerEnter={() => setHovered(i)}
                  onFocus={() => setHovered(i)}
                  onBlur={() => setHovered((cur) => (cur === i ? null : cur))}
                  className="flex-1 flex items-end justify-center h-full outline-none"
                  style={{ cursor: 'default', minWidth: 4 }}
                >
                  <div
                    className="w-full"
                    style={{
                      height: h,
                      borderRadius: '4px 4px 0 0',
                      background:
                        b.sum > 0
                          ? isPeak
                            ? isHot ? BAR_GOLD_HOVER : BAR_GOLD
                            : isHot ? BAR_GREEN_HOVER : BAR_GREEN
                          : 'var(--border)',
                      // a 2px surface ring lifts the hovered mark off its neighbours
                      boxShadow: isHot && b.sum > 0 ? '0 0 0 2px var(--bg-card), 0 0 0 3px rgba(28,63,42,0.28)' : 'none',
                      transition: 'height .35s cubic-bezier(.4,0,.2,1), background .15s, box-shadow .15s',
                    }}
                  />
                </div>
              )
            })}
          </div>
        )}

        {/* ── tooltip — values lead, labels follow ── */}
        {hovered !== null && count > 0 && (() => {
          const b = bars[hovered]
          const share = total > 0 ? (b.sum / total) * 100 : 0
          const pct = (hovered + 0.5) / bars.length
          // keep the card inside the plot at both edges
          const shift = pct < 0.18 ? '0%' : pct > 0.82 ? '-100%' : '-50%'
          return (
            <div
              className="absolute z-20 pointer-events-none rounded-xl"
              style={{
                left: `${pct * 100}%`,
                bottom: Math.max(4, Math.min(CHART_H - TOOLTIP_H, barHeight(b.sum) + 10)),
                transform: `translateX(${shift})`,
                background: 'var(--text-primary)',
                color: '#fff',
                padding: '8px 10px',
                minWidth: 132,
                boxShadow: '0 10px 28px rgba(26,24,20,0.28)',
              }}
            >
              <p className="tabular-nums font-bold" style={{ fontSize: 15, lineHeight: 1.2 }}>
                {fmtAmount(b.sum)} <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.7 }}>{symbol}</span>
              </p>
              <p style={{ fontSize: 10, opacity: 0.62, marginTop: 2 }}>{rangeLabel(hovered)}</p>
              <div className="flex items-center gap-2" style={{ marginTop: 6 }}>
                <span
                  className="inline-block rounded-sm"
                  style={{ width: 10, height: 3, background: hovered === peakIdx ? '#E8C578' : '#4CA37B' }}
                />
                <span style={{ fontSize: 10, opacity: 0.8 }}>{t('depositsCount', { count: b.count })}</span>
                <span className="ml-auto tabular-nums" style={{ fontSize: 10, opacity: 0.8 }}>
                  {t('share', { percent: share.toFixed(0) })}
                </span>
              </div>
            </div>
          )
        })()}
      </div>

      {/* ── x-axis: start · peak (direct label) · now ── */}
      <div className="flex items-center justify-between mt-1.5">
        <span className="text-xs" style={{ color: 'var(--text-secondary)', opacity: 0.75 }}>{tf.fmt(new Date(bars[0].start))}</span>
        {peakIdx >= 0 && (
          <span className="text-xs font-semibold inline-flex items-center gap-1" style={{ color: GOLD_INK }}>
            <span className="inline-block rounded-sm" style={{ width: 8, height: 8, background: 'var(--gold)' }} />
            {t('peak', { time: tf.fmt(new Date(bars[peakIdx].start)) })}
          </span>
        )}
        <span className="text-xs" style={{ color: 'var(--text-secondary)', opacity: 0.75 }}>{t('now')}</span>
      </div>
    </div>
  )
}
