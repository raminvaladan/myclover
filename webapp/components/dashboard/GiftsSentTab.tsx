'use client'

import { useMemo, useState } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import Avatar from '@/components/ui/Avatar'
import LottieIcon from '@/components/LottieIcon'
import Listbox from '@/components/ui/Listbox'
import { explorerTxUrl, networkFromDbValue } from '@/lib/network'

/**
 * MY CLOVER — "Gifts I sent": every ticket this member bought for somebody else.
 *
 * One row is one PAYMENT, not one ticket. A gift of three tickets is a single on-chain transfer with a
 * single price, and splitting it into three rows would invent three purchases and show the amount three
 * times. So the rows are grouped by transaction, exactly as the ticket receipt already groups them.
 *
 * ── what a row has to answer, because it is a record of money leaving ──
 * who received it · which lottery · how much of the settlement coin · the date AND the time · a way into
 * the payment's own detail, and a way out to the chain explorer. Those six are the ask, and none of them
 * is optional: this list is the only place a member can audit what they spent on other people.
 *
 * ⚠️ The recipient's name and face cannot come from an ordinary join — `users` is own-row under RLS.
 * They arrive via `my_ticket_purchases()`, which the caller may read only for tickets they are a party
 * to. A missing avatar is normal (not everyone has one) and `Avatar` draws the initial instead.
 */

export interface SentGift {
  key: string
  txId: string | null
  txHash: string | null
  network: string | null
  /** total settlement coin paid for the whole batch, in human units */
  amountNative: number
  symbol: string
  purchasedAt: string
  /** true while the chain has not buried the transfer yet — paid, but not final */
  pending: boolean
  ticketCodes: string[]
  recipient: { id: string | null; username: string | null; displayName: string | null; avatarUrl: string | null }
  /** Enough of the lottery for the row AND for the receipt the row opens — a receipt that prints
   *  "$0.00" because the price was not carried is worse than one that is not offered. */
  lottery: {
    id: string; title: string
    ticketPriceUsd: number
    endsAt: string | null
    type?: string | null
    targetNative?: number
  } | null
}

export interface GiftLotteryOption { id: string; title: string }

const groupCode = (c: string) => (c || '').replace(/(\d{4})(?=\d)/g, '$1 ')

/**
 * Strip what can never be part of a decimal and NOTHING else. `.5` stays `.5` — "helpfully" making it
 * `0.5` is the same class of betrayal as a field that turns a typed 20 into 18.
 */
const sanitizeDecimal = (s: string) => {
  const cleaned = s.replace(/[^\d.]/g, '')
  const first = cleaned.indexOf('.')
  return first === -1 ? cleaned : cleaned.slice(0, first + 1) + cleaned.slice(first + 1).replace(/\./g, '')
}

type Period = 'all' | '7' | '30' | '90'
type Sort = 'newest' | 'oldest' | 'highest' | 'lowest'

export default function GiftsSentTab({
  gifts, lotteryOptions, loaded, onOpenReceipt, onBrowse,
}: {
  gifts: SentGift[]
  /** every lottery this member has bought into — for THEMSELVES or for others, per the filter's promise */
  lotteryOptions: GiftLotteryOption[]
  loaded: boolean
  onOpenReceipt: (gift: SentGift) => void
  onBrowse: () => void
}) {
  const t = useTranslations('dashboard.gifts')
  const locale = useLocale()
  const intlLocale = locale === 'en' ? 'en-GB' : locale

  const [search, setSearch] = useState('')
  const [lotteryId, setLotteryId] = useState('all')
  const [period, setPeriod] = useState<Period>('all')
  const [sort, setSort] = useState<Sort>('newest')
  // Raw typed strings, converted to numbers exactly once (below). Never prefilled with 0 — an empty
  // field with a placeholder says "no minimum" without anyone having to notice and delete a digit.
  const [minAmount, setMinAmount] = useState('')
  const [maxAmount, setMaxAmount] = useState('')
  const [page, setPage] = useState(1)
  // "Now", pinned once at mount. Reading the clock during render is impure — the same result recomputed
  // a moment later would differ, which is what makes a render non-idempotent (eslint react-hooks/purity
  // rejects it, and `next build` compiles it happily). A period filter does not need a moving boundary,
  // and the transactions page pins its date presets the same way.
  const [nowTs] = useState(() => Date.now())

  const reset = () => {
    setSearch(''); setLotteryId('all'); setPeriod('all'); setSort('newest')
    setMinAmount(''); setMaxAmount(''); setPage(1)
  }
  // Any change to the filters puts the reader back on page 1 — otherwise a narrowed list lands them on
  // an empty page 3 and reads as "no results".
  const onFilterChange = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1) }

  const min = minAmount.trim() === '' ? null : Number(minAmount)
  const max = maxAmount.trim() === '' ? null : Number(maxAmount)
  // Validity is REPORTED, never corrected: the boxes keep exactly what was typed and the range simply
  // stops being applied while it says something impossible.
  const minBad = min !== null && !Number.isFinite(min)
  const maxBad = max !== null && !Number.isFinite(max)
  const rangeInverted = min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max) && min > max
  const rangeUsable = !minBad && !maxBad && !rangeInverted

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/\s+/g, '')
    const cutoff = period === 'all' ? null : nowTs - Number(period) * 86_400_000
    const out = gifts.filter(g => {
      if (lotteryId !== 'all' && g.lottery?.id !== lotteryId) return false
      if (cutoff !== null && new Date(g.purchasedAt).getTime() < cutoff) return false
      if (rangeUsable) {
        if (min !== null && g.amountNative < min) return false
        if (max !== null && g.amountNative > max) return false
      }
      if (!q) return true
      return (g.recipient.username ?? '').toLowerCase().includes(q)
        || (g.recipient.displayName ?? '').toLowerCase().replace(/\s+/g, '').includes(q)
        || (g.lottery?.title ?? '').toLowerCase().replace(/\s+/g, '').includes(q)
        || (g.txHash ?? '').toLowerCase().includes(q)
        || g.ticketCodes.some(c => c.includes(q))
    })
    const dir = sort === 'oldest' || sort === 'lowest' ? 1 : -1
    return out.sort((a, b) => (sort === 'highest' || sort === 'lowest'
      ? (a.amountNative - b.amountNative)
      : (new Date(a.purchasedAt).getTime() - new Date(b.purchasedAt).getTime())) * dir)
  }, [gifts, search, lotteryId, period, sort, min, max, rangeUsable, nowTs])

  const PER_PAGE = 10
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const safePage = Math.min(page, pageCount)
  const paged = filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  // Headline figures describe the FILTERED set, so they always agree with the list underneath.
  const totalSpent = filtered.reduce((s, g) => s + g.amountNative, 0)
  const ticketCount = filtered.reduce((s, g) => s + Math.max(g.ticketCodes.length, 1), 0)
  const people = new Set(filtered.map(g => g.recipient.id ?? g.recipient.username ?? '')).size
  const symbol = gifts[0]?.symbol || 'TRX'
  const filtersOn = search !== '' || lotteryId !== 'all' || period !== 'all' || sort !== 'newest' || minAmount !== '' || maxAmount !== ''

  const fmtWhen = (iso: string) =>
    new Date(iso).toLocaleString(intlLocale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const fmtCoin = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

  if (!loaded) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map(i => (
          <div key={i} className="rounded-2xl p-4 animate-pulse flex items-center gap-4" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div className="w-12 h-12 rounded-full flex-shrink-0" style={{ background: 'var(--bg-input)' }} />
            <div className="flex-1 space-y-2">
              <div className="h-3 rounded w-1/2" style={{ background: 'var(--bg-input)' }} />
              <div className="h-2.5 rounded w-1/3" style={{ background: 'var(--bg-input)' }} />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (gifts.length === 0) {
    return (
      <div className="rounded-3xl p-10 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)' }}>
        <LottieIcon src="/lottie/ticket.json" style={{ width: 96, height: 96 }} />
        <p className="font-semibold mb-1 mt-2">{t('empty')}</p>
        <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>{t('emptySub')}</p>
        <button onClick={onBrowse} className="px-5 py-2.5 rounded-xl text-sm font-semibold"
          style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('browse')}</button>
      </div>
    )
  }

  return (
    <div className="space-y-5">

      {/* ── headline: what these gifts add up to ── */}
      <div className="rounded-3xl p-6 relative overflow-hidden"
        style={{ background: 'linear-gradient(135deg,#1C3F2A 0%,#22513A 55%,#2E6B50 100%)', boxShadow: '0 18px 50px -22px rgba(0,0,0,0.5)' }}>
        <div className="absolute pointer-events-none" aria-hidden
          style={{ top: 0, right: 0, width: 240, height: 240, background: 'radial-gradient(circle, rgba(232,197,120,0.18) 0%, transparent 68%)', transform: 'translate(30%,-34%)' }} />
        <div className="relative">
          <div className="flex items-center gap-3 mb-5">
            <span className="text-3xl leading-none">🎁</span>
            <div>
              <p className="text-sm font-bold" style={{ color: '#fff', letterSpacing: '0.14em' }}>{t('title')}</p>
              <p className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>{t('subtitle')}</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: t('statGifts'), value: String(filtered.length), sub: t('statGiftsSub'), gold: false },
              { label: t('statTickets'), value: String(ticketCount), sub: t('statTicketsSub'), gold: false },
              { label: t('statPeople'), value: String(people), sub: t('statPeopleSub'), gold: false },
            ].map(s => (
              <div key={s.label} className="rounded-2xl px-3 py-3" style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.10)' }}>
                <p className="text-[11px] mb-1" style={{ color: 'rgba(255,255,255,0.55)' }}>{s.label}</p>
                <p className="text-xl font-bold tabular-nums leading-none" style={{ color: '#fff' }}>{s.value}</p>
                <p className="text-[10px] mt-1" style={{ color: 'rgba(255,255,255,0.4)' }}>{s.sub}</p>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between mt-4 pt-4" style={{ borderTop: '1px solid rgba(255,255,255,0.10)' }}>
            <span className="text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>{t('totalGifted')}</span>
            <span className="text-sm font-semibold flex items-center gap-1" style={{ color: 'var(--gold-lite)' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icons/tron.png" alt="" width={14} height={14} style={{ display: 'block' }} />
              {fmtCoin(totalSpent)} {symbol}
            </span>
          </div>
        </div>
      </div>

      {/* ── search + filters ── */}
      <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <div className="relative">
          <input value={search} onChange={e => { setSearch(e.target.value); setPage(1) }}
            placeholder={t('searchPlaceholder')}
            className="w-full rounded-xl pl-9 pr-3 py-2.5 text-sm"
            style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm" style={{ opacity: 0.5 }}>🔍</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-[11px] font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('filterLottery')}</label>
            {/* Listbox, never a native <select>: an <option> list is drawn by the OS and takes almost no
                CSS, so a themed closed control that opens a grey system menu is worse than never matching. */}
            <Listbox
              label={t('filterLottery')}
              value={lotteryId}
              onChange={onFilterChange(setLotteryId)}
              options={[{ value: 'all', label: t('allLotteries') }, ...lotteryOptions.map(l => ({ value: l.id, label: l.title }))]}
            />
          </div>
          <div>
            <label className="text-[11px] font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('sortBy')}</label>
            <Listbox
              label={t('sortBy')}
              value={sort}
              onChange={onFilterChange(v => setSort(v as Sort))}
              options={[
                { value: 'newest', label: t('sortNewest') },
                { value: 'oldest', label: t('sortOldest') },
                { value: 'highest', label: t('sortHighest') },
                { value: 'lowest', label: t('sortLowest') },
              ]}
            />
          </div>
        </div>

        <div>
          <label className="text-[11px] font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('filterAmount', { symbol })}</label>
          <div className="flex items-center gap-2">
            {/* type="text" + inputMode, raw string kept as typed. A `type="number"` with min/max lets the
                browser snap a value WHILE it is being typed — that is how a typed 20 becomes 18. */}
            <input value={minAmount} onChange={e => { setMinAmount(sanitizeDecimal(e.target.value)); setPage(1) }}
              type="text" inputMode="decimal" autoComplete="off" placeholder={t('amountMin')}
              className="flex-1 min-w-0 rounded-xl px-3 py-2.5 text-sm tabular-nums"
              style={{ background: 'var(--bg-input)', border: `1px solid ${minBad || rangeInverted ? 'var(--error)' : 'var(--border)'}`, color: 'var(--text-primary)', outline: 'none' }} />
            <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-secondary)' }}>—</span>
            <input value={maxAmount} onChange={e => { setMaxAmount(sanitizeDecimal(e.target.value)); setPage(1) }}
              type="text" inputMode="decimal" autoComplete="off" placeholder={t('amountMax')}
              className="flex-1 min-w-0 rounded-xl px-3 py-2.5 text-sm tabular-nums"
              style={{ background: 'var(--bg-input)', border: `1px solid ${maxBad || rangeInverted ? 'var(--error)' : 'var(--border)'}`, color: 'var(--text-primary)', outline: 'none' }} />
          </div>
          {rangeInverted && <p className="text-[11px] mt-1.5" style={{ color: 'var(--error)' }}>{t('amountInverted')}</p>}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {(['all', '7', '30', '90'] as const).map(p => {
            const on = period === p
            return (
              <button key={p} onClick={() => { setPeriod(p); setPage(1) }}
                className="px-3 py-1.5 rounded-full text-xs font-medium transition-colors"
                style={on
                  ? { background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)', cursor: 'pointer' }
                  : { background: 'var(--bg-input)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                {p === 'all' ? t('periodAll') : t('periodDays', { n: p })}
              </button>
            )
          })}
          {filtersOn && (
            <button onClick={reset} className="ml-auto text-xs font-semibold px-3 py-1.5 rounded-full"
              style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
              {t('clearFilters')}
            </button>
          )}
        </div>
      </div>

      {/* ── the list ── */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl p-10 text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          <p className="text-2xl mb-2">🔍</p>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('noMatches')}</p>
        </div>
      ) : (
        <>
          <div className="space-y-3">
            {paged.map(g => (
              <div key={g.key} className="rounded-2xl p-4" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>

                {/* who it went to, and what it cost */}
                <div className="flex items-start gap-3">
                  <Avatar src={g.recipient.avatarUrl} name={g.recipient.displayName || g.recipient.username} size={44} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {g.recipient.displayName || (g.recipient.username ? `@${g.recipient.username}` : t('someone'))}
                      </p>
                      {g.pending && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold flex-shrink-0"
                          style={{ background: 'rgba(199,146,38,0.14)', color: '#C79226' }}>{t('processing')}</span>
                      )}
                    </div>
                    {g.recipient.username && g.recipient.displayName && (
                      <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>@{g.recipient.username}</p>
                    )}
                    {/* A long lottery title truncates here at phone width — measured, and correct: the
                        recipient and the amount are what this row is for. `title` keeps the full name
                        one hover away, and the receipt beneath spells it out in full. */}
                    <p className="text-xs mt-1 truncate" style={{ color: 'var(--text-secondary)' }}
                      title={g.lottery?.title ?? undefined}>
                      🎟️ {t('ticketsIn', { n: Math.max(g.ticketCodes.length, 1), lottery: g.lottery?.title ?? t('someLottery') })}
                    </p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <div className="flex items-center gap-1 justify-end">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src="/icons/tron.png" alt="" width={14} height={14} style={{ display: 'block' }} />
                      <p className="text-sm font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{fmtCoin(g.amountNative)}</p>
                    </div>
                    <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{g.symbol}</p>
                  </div>
                </div>

                {/* when, and the ticket numbers it paid for */}
                <div className="mt-3 pt-3 space-y-2" style={{ borderTop: '1px dashed var(--border)' }}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>🕒 {fmtWhen(g.purchasedAt)}</span>
                  </div>
                  {g.ticketCodes.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {g.ticketCodes.slice(0, 3).map(c => (
                        <span key={c} className="font-mono text-[11px] px-2 py-1 rounded-md"
                          style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)', letterSpacing: '0.5px' }}>
                          {groupCode(c)}
                        </span>
                      ))}
                      {g.ticketCodes.length > 3 && (
                        <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>+{g.ticketCodes.length - 3}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* the two ways out: our own record of the payment, and the chain's */}
                <div className="flex items-center gap-2 mt-3 flex-wrap">
                  <button onClick={() => onOpenReceipt(g)}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
                    🧾 {t('receipt')}
                  </button>
                  {g.txHash && (
                    <>
                      <a href={`/transactions?search=${encodeURIComponent(g.txHash)}`}
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1"
                        style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)' }}>
                        📄 {t('txDetails')}
                      </a>
                      <a href={explorerTxUrl(g.txHash, networkFromDbValue(g.network))} target="_blank" rel="noopener noreferrer"
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1"
                        style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)' }}>
                        🔗 {t('viewOnChain')}
                      </a>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-center gap-4 pt-1">
              <button onClick={() => setPage(Math.max(1, safePage - 1))} disabled={safePage <= 1} aria-label={t('prevPage')}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold"
                style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safePage <= 1 ? 'var(--text-secondary)' : 'var(--accent)', opacity: safePage <= 1 ? 0.4 : 1, cursor: safePage <= 1 ? 'default' : 'pointer' }}>←</button>
              <span className="text-xs font-medium tabular-nums" style={{ color: 'var(--text-secondary)' }}>{safePage} / {pageCount}</span>
              <button onClick={() => setPage(Math.min(pageCount, safePage + 1))} disabled={safePage >= pageCount} aria-label={t('nextPage')}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold"
                style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safePage >= pageCount ? 'var(--text-secondary)' : 'var(--accent)', opacity: safePage >= pageCount ? 0.4 : 1, cursor: safePage >= pageCount ? 'default' : 'pointer' }}>→</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
