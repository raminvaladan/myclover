'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import PageLoader from '@/components/PageLoader'
import LottieIcon from '@/components/LottieIcon'
import { networkFromDbValue, type NetworkCode } from '@/lib/network'
import { proUsernameSet } from '@/lib/pro'
import { OnChainTxRow, type OnChainTx } from '@/components/lottery/OnChainTransactions'

/**
 * MY CLOVER — a lottery's full on-chain ledger, searchable.
 *
 * The lottery page's ON-CHAIN TRANSACTIONS card caps its rows so a busy draw can't blow up the page;
 * this is its "view full history" destination. Every payment for the lottery wallet, paginated, with a
 * search box so a participant can find their own transaction by hash (or counterparty). Rows are the
 * exact same <OnChainTxRow> the card renders, so the two never drift.
 */

const PER_PAGE = 25

export default function LotteryTransactionsPage() {
  const router = useRouter()
  const { id } = useParams<{ id: string }>()
  const t = useTranslations('lottery')
  const tTx = useTranslations('txPage')
  const tFilter = useTranslations('filter')
  // Locale prefix for the back-to-lottery navigation (SEO Phase 5a-2).
  const lp = localePrefix(useLocale())

  const [loading, setLoading] = useState(true)
  const [title, setTitle] = useState('')
  const [txs, setTxs] = useState<OnChainTx[]>([])
  const [symbol, setSymbol] = useState('TRX')
  const [network, setNetwork] = useState<NetworkCode>('nile')
  const [proNames, setProNames] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        // 1) lottery → its wallet address + title (public detail endpoint).
        const detail = await fetch(`/api/lottery-detail?id=${id}`).then(r => (r.ok ? r.json() : null))
        if (!alive) return
        if (!detail?.lottery_wallet_address) { setLoading(false); return }
        setTitle(detail.title ?? '')
        // 2) the wallet's on-chain payments (same cached endpoint the lottery card polls).
        const w = await fetch(`/api/lottery-wallet?address=${detail.lottery_wallet_address}`).then(r => (r.ok ? r.json() : null))
        if (!alive) return
        const list = (Array.isArray(w?.transactions) ? w.transactions : []) as OnChainTx[]
        setTxs(list)
        setSymbol(w?.native_symbol || 'TRX')
        setNetwork(networkFromDbValue(w?.network ?? detail.network))
        // Pro badges for platform-user counterparties (best-effort, mirrors the lottery page).
        // Both parties on a gift row, or the recipient's Pro tick is the one thing missing from the page.
        proUsernameSet([...list.map(x => x.counterparty_username), ...list.map(x => x.recipient_username)])
          .then(set => { if (alive && set.size) setProNames(set) })
      } catch { /* leave empty on any failure — the page still renders its shell */ }
      finally { if (alive) setLoading(false) }
    })()
    return () => { alive = false }
  }, [id])

  // Search by transaction hash first (the primary ask), then counterparty name/label as a convenience.
  // A gift row names TWO people, and the recipient is the one a participant is most likely to look for —
  // it is their ticket. Searching only the sender would hide their own row from them.
  const query = search.trim().toLowerCase()
  const filtered = query
    ? txs.filter(tx =>
        (tx.tx_hash || '').toLowerCase().includes(query)
        || (tx.counterparty_username || '').toLowerCase().includes(query)
        || (tx.counterparty_display_name || '').toLowerCase().includes(query)
        || (tx.counterparty_label || '').toLowerCase().includes(query)
        || (tx.recipient_username || '').toLowerCase().includes(query)
        || (tx.recipient_display_name || '').toLowerCase().includes(query))
    : txs
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const safePage = Math.min(page, pageCount)
  const paged = filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  if (loading) return <PageLoader />

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      {/* ── header ── */}
      <div className="flex items-center gap-3 min-w-0">
        <button onClick={() => router.push(`${lp}/lottery/${id}`)} aria-label="Back"
          className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[rgba(46,107,80,0.06)]"
          style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <div className="min-w-0">
          <h1 className="text-lg font-bold truncate" style={{ color: 'var(--text-primary)' }}>{t('onChainTx')}</h1>
          <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
            {title ? `${title} · ${tFilter('results', { count: filtered.length })}` : tFilter('results', { count: filtered.length })}
          </p>
        </div>
      </div>

      {/* ── search ── */}
      <div className="rounded-2xl p-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <div className="relative">
          <input value={search} onChange={e => { setSearch(e.target.value); setPage(1) }}
            placeholder={tTx('searchPlaceholder')}
            className="w-full text-sm rounded-xl pl-10 pr-3 py-2.5"
            style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/search.png" alt="" width={18} height={18}
            className="absolute left-3 top-1/2 -translate-y-1/2" style={{ opacity: 0.6, pointerEvents: 'none' }} />
        </div>
      </div>

      {/* ── list ── */}
      {txs.length === 0 ? (
        <div className="rounded-3xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)' }}>
          <LottieIcon src="/lottie/no_transactions.json" style={{ width: 140, height: 140, margin: '0 auto 4px' }} />
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('noTx')}</p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)', maxWidth: 280 }}>{t('noTxSub')}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/search.png" alt="" width={38} height={38} style={{ opacity: 0.45, marginBottom: 10 }} />
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{tTx('noMatch')}</p>
        </div>
      ) : (
        <>
          <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            {paged.map(tx => (
              <OnChainTxRow key={tx.tx_hash} tx={tx} symbol={symbol} network={network} proNames={proNames} />
            ))}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-center gap-4">
              <button onClick={() => setPage(Math.max(1, safePage - 1))} disabled={safePage <= 1} aria-label="Previous page"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
                style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safePage <= 1 ? 'var(--text-secondary)' : 'var(--accent)', opacity: safePage <= 1 ? 0.4 : 1, cursor: safePage <= 1 ? 'default' : 'pointer' }}>←</button>
              <span className="text-xs font-medium tabular-nums" style={{ color: 'var(--text-secondary)' }}>{safePage} / {pageCount}</span>
              <button onClick={() => setPage(Math.min(pageCount, safePage + 1))} disabled={safePage >= pageCount} aria-label="Next page"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
                style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: safePage >= pageCount ? 'var(--text-secondary)' : 'var(--accent)', opacity: safePage >= pageCount ? 0.4 : 1, cursor: safePage >= pageCount ? 'default' : 'pointer' }}>→</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
