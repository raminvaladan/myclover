'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

/**
 * Search + filter bar for lottery grids.
 * - free-text search on title
 * - creator username search (optional, public browse only)
 * - status (all / active / closed / active+closed)
 * - ticket price range (USD — the price is USD-denominated; the buyer pays the live-rate native coin)
 * - prize pool range (native coin) — matches the "Prize Pool" shown on the card (total_collected)
 * - "ends within" time window
 *
 * Amounts on lottery rows are stored as on-chain integers (sun, 1 native coin = 1e6); the user types
 * plain values (USD for ticket price, native coin for the pool), so we convert when comparing.
 */

export type StatusFilter = 'all' | 'active' | 'closed'

export interface LotteryFilterState {
  q: string
  creatorQ: string
  status: StatusFilter
  ticketMin: string
  ticketMax: string
  poolMin: string
  poolMax: string
  endsWithinHours: number | null
}

export const emptyFilters: LotteryFilterState = {
  q: '', creatorQ: '', status: 'all',
  ticketMin: '', ticketMax: '', poolMin: '', poolMax: '', endsWithinHours: null,
}

const toNative = (sun: number) => (sun ? sun / 1_000_000 : 0)
const num = (s: string) => (s.trim() === '' ? null : Number(s))

export interface FilterableLottery {
  title: string
  ticket_price: number
  total_collected: number
  ends_at: string
  status?: string
  creator_username?: string | null
  share_code?: string | null
}

export function filterLotteries<T extends FilterableLottery>(list: T[], f: LotteryFilterState, now = Date.now()): T[] {
  const q = f.q.trim().toLowerCase()
  const cq = f.creatorQ.trim().toLowerCase()
  const tMin = num(f.ticketMin), tMax = num(f.ticketMax)
  const pMin = num(f.poolMin), pMax = num(f.poolMax)

  // Exact referral/share code in the search box → pinpoint that single lottery,
  // ignoring every other filter (status, price, time, …).
  if (q) {
    const byCode = list.filter(l => (l.share_code ?? '').toLowerCase() === q)
    if (byCode.length) return byCode
  }

  return list.filter(l => {
    if (q && !l.title.toLowerCase().includes(q)) return false
    if (cq && !(l.creator_username ?? '').toLowerCase().includes(cq)) return false
    if (f.status !== 'all' && l.status) {
      const isActive = l.status === 'active'
      // "Closed" = anything not open for buying and not a private draft — state the RULE, don't enumerate
      // the statuses. The old completed/cancelled/refunded list went stale and dropped sealed / refunding /
      // drawing from the "Closed" bucket; this bucket now covers every current + future non-active status.
      const isClosed = !isActive && l.status !== 'draft'
      if (f.status === 'active' && !isActive) return false
      if (f.status === 'closed' && !isClosed) return false
    }
    const ticket = toNative(l.ticket_price)
    if (tMin != null && ticket < tMin) return false
    if (tMax != null && ticket > tMax) return false
    const pool = toNative(l.total_collected)
    if (pMin != null && pool < pMin) return false
    if (pMax != null && pool > pMax) return false
    if (f.endsWithinHours != null) {
      const left = new Date(l.ends_at).getTime() - now
      if (left <= 0 || left > f.endsWithinHours * 3_600_000) return false
    }
    return true
  })
}

export function activeFilterCount(f: LotteryFilterState): number {
  let n = 0
  if (f.creatorQ.trim()) n++
  if (f.status !== 'all') n++
  if (f.ticketMin || f.ticketMax) n++
  if (f.poolMin || f.poolMax) n++
  if (f.endsWithinHours != null) n++
  return n
}

const TIME_PRESETS: { label: string; hours: number | null }[] = [
  { label: 'Any', hours: null },
  { label: '24h', hours: 24 },
  { label: '48h', hours: 48 },
  { label: '7d', hours: 24 * 7 },
  { label: '30d', hours: 24 * 30 },
]

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active only' },
  { value: 'closed', label: 'Closed only' },
]

function NumInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      type="number" min="0" inputMode="decimal"
      value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
      className="w-full rounded-lg px-2.5 py-2 text-sm outline-none"
      style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
    />
  )
}

export default function LotteryFilterBar({
  value, onChange, resultCount, showCreator = false,
}: {
  value: LotteryFilterState
  onChange: (v: LotteryFilterState) => void
  resultCount: number
  showCreator?: boolean
}) {
  const t = useTranslations('filter')
  const [open, setOpen] = useState(false)
  const set = (patch: Partial<LotteryFilterState>) => onChange({ ...value, ...patch })
  const count = activeFilterCount(value)
  const hasAny = count > 0 || value.q.trim() !== ''

  return (
    <div className="rounded-2xl p-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
      {/* search row */}
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 flex-1 rounded-xl px-3 py-2"
          style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/search.png" alt={t('search')} width={16} height={16} style={{ opacity: 0.6, flexShrink: 0 }} />
          <input
            value={value.q} onChange={e => set({ q: e.target.value })}
            placeholder={t('searchPlaceholder')}
            className="flex-1 bg-transparent text-sm outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          {value.q && (
            <button onClick={() => set({ q: '' })} aria-label={t('clearSearch')}
              style={{ color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 16, lineHeight: 1 }}>×</button>
          )}
        </div>
        <button onClick={() => setOpen(o => !o)} aria-label={t('filters')}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl flex-shrink-0"
          style={{
            background: open || count > 0 ? 'rgba(46,107,80,0.12)' : 'var(--bg-input)',
            border: `1px solid ${open || count > 0 ? 'rgba(46,107,80,0.3)' : 'var(--border)'}`,
            cursor: 'pointer', minHeight: 38,
          }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/filter.png" alt={t('filters')} width={18} height={18}
            style={{ opacity: count > 0 ? 1 : 0.7, flexShrink: 0 }} />
          {count > 0 && (
            <span className="inline-flex items-center justify-center rounded-full text-xs font-bold"
              style={{ minWidth: 18, height: 18, background: 'var(--accent)', color: '#fff', fontSize: 11 }}>{count}</span>
          )}
        </button>
      </div>

      {/* advanced filters */}
      {open && (
        <div className="mt-3 space-y-3">
          {/* creator + status */}
          <div className="grid grid-cols-2 gap-3">
            {showCreator && (
              <div>
                <p className="text-xs mb-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>{t('creator')}</p>
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-2"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/icons/user-circle.png" alt="" width={15} height={15} style={{ opacity: 0.6, flexShrink: 0 }} />
                  <input
                    value={value.creatorQ} onChange={e => set({ creatorQ: e.target.value })}
                    placeholder={t('creatorPlaceholder')}
                    className="flex-1 bg-transparent text-sm outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  {value.creatorQ && (
                    <button onClick={() => set({ creatorQ: '' })} aria-label={t('clearCreator')}
                      style={{ color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 16, lineHeight: 1 }}>×</button>
                  )}
                </div>
              </div>
            )}
            <div className={showCreator ? '' : 'col-span-2'}>
              <p className="text-xs mb-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>{t('status')}</p>
              <select
                value={value.status} onChange={e => set({ status: e.target.value as StatusFilter })}
                className="w-full rounded-lg px-2.5 py-2 text-sm outline-none"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>
                {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          {/* price + pool */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs mb-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>{t('ticketPrice')}</p>
              <div className="flex items-center gap-2">
                <NumInput value={value.ticketMin} onChange={v => set({ ticketMin: v })} placeholder={t('min')} />
                <span style={{ color: 'var(--text-secondary)' }}>–</span>
                <NumInput value={value.ticketMax} onChange={v => set({ ticketMax: v })} placeholder={t('max')} />
              </div>
            </div>
            <div>
              <p className="text-xs mb-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>{t('prizePool', { symbol: PLATFORM_NATIVE_SYMBOL })}</p>
              <div className="flex items-center gap-2">
                <NumInput value={value.poolMin} onChange={v => set({ poolMin: v })} placeholder={t('min')} />
                <span style={{ color: 'var(--text-secondary)' }}>–</span>
                <NumInput value={value.poolMax} onChange={v => set({ poolMax: v })} placeholder={t('max')} />
              </div>
            </div>
          </div>

          {/* ends within */}
          <div>
            <p className="text-xs mb-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>{t('endsWithin')}</p>
            <div className="flex flex-wrap gap-2">
              {TIME_PRESETS.map(p => {
                const sel = value.endsWithinHours === p.hours
                return (
                  <button key={p.label} onClick={() => set({ endsWithinHours: p.hours })}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium"
                    style={{
                      background: sel ? 'linear-gradient(135deg,#1C3F2A,#2E6B50)' : 'var(--bg-input)',
                      color: sel ? '#fff' : 'var(--text-secondary)',
                      border: `1px solid ${sel ? 'transparent' : 'var(--border)'}`, cursor: 'pointer',
                    }}>{p.hours === null ? t('any') : p.label}</button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* footer: result count + clear */}
      {hasAny && (
        <div className="flex items-center justify-between mt-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('results', { count: resultCount })}</span>
          <button onClick={() => onChange(emptyFilters)} className="text-xs font-medium" style={{ color: 'var(--error)', cursor: 'pointer' }}>
            {t('clearAll')}
          </button>
        </div>
      )}
    </div>
  )
}
