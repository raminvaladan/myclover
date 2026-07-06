'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'

/**
 * MY CLOVER — lottery activity & stats card.
 * Shows, on a brand-themed bar chart, when deposits (incoming on-chain native coin)
 * landed — so a creator can read which days/hours performed best — plus the
 * page-view count. Public, for transparency. Data is real: deposits come from
 * the lottery wallet's on-chain incoming transactions.
 */

export interface DepositPoint {
  timestamp: number // ms
  amount_native: number
}

interface Timeframe {
  key: string
  label: string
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
  { key: '15m', label: '15 min', ms: 15 * 60_000, buckets: 15, fmt: hm },
  { key: '1h', label: '1 h', ms: 60 * 60_000, buckets: 12, fmt: hm },
  { key: '5h', label: '5 h', ms: 5 * 60 * 60_000, buckets: 10, fmt: hm },
  { key: '1d', label: '1 d', ms: 24 * 60 * 60_000, buckets: 12, fmt: hr },
  { key: '1mo', label: '1 m', ms: 30 * 24 * 60 * 60_000, buckets: 15, fmt: dm },
  { key: '3mo', label: '3 m', ms: 90 * 24 * 60 * 60_000, buckets: 12, fmt: dm },
  { key: '6mo', label: '6 m', ms: 180 * 24 * 60 * 60_000, buckets: 12, fmt: dm },
  { key: '1y', label: '1 y', ms: 365 * 24 * 60 * 60_000, buckets: 12, fmt: mo },
]

const fmtAmount = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function LotteryStatsChart({ deposits, views, symbol = 'TRX', anchorTime }: { deposits: DepositPoint[]; views: number; symbol?: string; anchorTime?: number }) {
  const t = useTranslations('statsChart')
  const [tfKey, setTfKey] = useState('1d')
  const tf = TIMEFRAMES.find(f => f.key === tfKey) ?? TIMEFRAMES[3]

  const { bars, total, count, peakIdx } = useMemo(() => {
    // For a closed lottery, anchor the window to the lottery's end time so the
    // figures stay STABLE forever (deposits never "age out" of a trailing
    // now-based window). Active lotteries keep tracking live time.
    const now = anchorTime ?? Date.now()
    const start = now - tf.ms
    const size = tf.ms / tf.buckets
    const bars = Array.from({ length: tf.buckets }, (_, i) => ({ sum: 0, count: 0, start: start + i * size }))
    let total = 0, count = 0
    for (const d of deposits) {
      if (d.timestamp < start || d.timestamp > now) continue
      const idx = Math.min(tf.buckets - 1, Math.max(0, Math.floor((d.timestamp - start) / size)))
      bars[idx].sum += d.amount_native
      bars[idx].count += 1
      total += d.amount_native
      count += 1
    }
    let peakIdx = -1
    bars.forEach((b, i) => { if (b.sum > 0 && (peakIdx < 0 || b.sum > bars[peakIdx].sum)) peakIdx = i })
    return { bars, total, count, peakIdx }
  }, [deposits, tf, anchorTime])

  const max = Math.max(...bars.map(b => b.sum), 1)
  const CHART_H = 96

  return (
    <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
      {/* header */}
      <div className="flex items-center gap-2 mb-1">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/stocks.png" alt="" width={18} height={18} style={{ display: 'block' }} />
        <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('title')}</p>
        <span className="ml-auto inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full"
          style={{ background: 'rgba(28,63,42,0.06)', color: 'var(--accent)', border: '1px solid var(--border)' }}>
          {/* eye */}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" />
          </svg>
          {t('views', { count: views })}
        </span>
      </div>

      {/* headline figures */}
      <div className="flex items-end gap-4 mb-3">
        <div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('depositsRange')}</p>
          <div className="flex items-baseline gap-1.5">
            <span className="font-bold tabular-nums" style={{ fontSize: 22, color: 'var(--accent)' }}>{fmtAmount(total)}</span>
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{symbol}</span>
          </div>
        </div>
        <div className="pb-1">
          <span className="text-xs px-2 py-0.5 rounded-md" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--success)' }}>
            {t('depositsCount', { count })}
          </span>
        </div>
      </div>

      {/* bar chart */}
      <div className="relative" style={{ height: CHART_H }}>
        {/* baseline */}
        <div className="absolute left-0 right-0" style={{ bottom: 0, borderTop: '1px solid var(--border)' }} />
        {count === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
            <span style={{ fontSize: 20, opacity: 0.5 }}>🍃</span>
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('noDeposits')}</span>
          </div>
        ) : (
          <div className="flex items-end justify-between gap-[3px] h-full">
            {bars.map((b, i) => {
              const h = b.sum > 0 ? Math.max(4, (b.sum / max) * (CHART_H - 6)) : 2
              const isPeak = i === peakIdx
              return (
                <div key={i} className="flex-1 flex items-end justify-center h-full" title={t('barTitle', { time: tf.fmt(new Date(b.start)), amount: fmtAmount(b.sum), symbol, count: b.count })}>
                  <div className="w-full rounded-t-md transition-all" style={{
                    height: h,
                    background: b.sum > 0
                      ? (isPeak ? 'linear-gradient(180deg,#E8C578,#C79226)' : 'linear-gradient(180deg,#3E8C68,#1C3F2A)')
                      : 'var(--border)',
                    minWidth: 4,
                  }} />
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* x-axis ticks: start · peak · now */}
      <div className="flex items-center justify-between mt-1.5">
        <span className="text-xs" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{tf.fmt(new Date(bars[0].start))}</span>
        {peakIdx >= 0 && (
          <span className="text-xs font-medium" style={{ color: 'var(--gold)' }}>{t('peak', { time: tf.fmt(new Date(bars[peakIdx].start)) })}</span>
        )}
        <span className="text-xs" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{t('now')}</span>
      </div>

      {/* timeframe selector */}
      <div className="flex flex-wrap gap-1.5 mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
        {TIMEFRAMES.map(frame => {
          const active = frame.key === tfKey
          return (
            <button key={frame.key} onClick={() => setTfKey(frame.key)}
              className="text-xs px-2.5 py-1 rounded-lg font-medium transition-colors"
              style={{
                background: active ? 'linear-gradient(135deg,#1C3F2A,#2E6B50)' : 'var(--bg-input)',
                color: active ? '#fff' : 'var(--text-secondary)',
                border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
                cursor: 'pointer',
              }}>
              {t(`tf.${frame.key}`)}
            </button>
          )
        })}
      </div>
    </div>
  )
}
