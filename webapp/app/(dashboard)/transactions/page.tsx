'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { networkFromDbValue, NETWORKS } from '@/lib/network'
import PageLoader from '@/components/PageLoader'
import LottieIcon from '@/components/LottieIcon'
import { TxIcon, txLabelKey, CANONICAL_TX_TYPES, metaOf } from '@/components/wallet/TxIcon'
import ReceiptModal, { type ReceiptData } from '@/components/wallet/ReceiptModal'
import { tournamentApi, type TournamentPayoutRow, type TournamentEntryRow } from '@/lib/games/tournaments'
import TournamentReceiptModal, {
  entryReceipt, refundReceipt, refundOf, type TournamentReceiptData,
} from '@/app/(dashboard)/play/backgammon/tournaments/TournamentReceiptModal'

/**
 * MY CLOVER — dedicated, secure transaction history.
 * SECURE: loads ONLY the signed-in user's own rows (`.eq('user_id', me)` + RLS).
 * Filter by type + date range (presets or custom), search by hash/note, and export
 * the *filtered* set to CSV or Excel. Clicking a row opens the shared on-chain receipt.
 * Each row's glyph is the same animated Lottie the wallet cards use (shared <TxIcon>).
 */

interface Transaction {
  id: string; type: string; status: string; amount: number; currency: string
  tx_hash: string; note: string; created_at: string
  from_address?: string | null; to_address?: string | null; network?: string | null
}

// Date presets. The multi-day ones (3d/1w/1mo/3mo) render as literal codes — no translation needed;
// only all/today/yesterday/custom are worded keys.
const DATE_PRESETS = ['all', 'today', 'yesterday', '3d', '1w', '1mo', '3mo', 'custom'] as const
const LITERAL_PRESET = new Set(['3d', '1w', '1mo', '3mo'])
const PRESET_DAYS: Record<string, number> = { '3d': 3, '1w': 7, '1mo': 30, '3mo': 90 }
const PER_PAGE = 25

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap"
      style={active
        ? { background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)', cursor: 'pointer' }
        : { background: 'var(--bg-card)', color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
      {children}
    </button>
  )
}

// A tiny direction dot (in = green, out = red, fee = grey) so the type chips read as a
// legend without a clutter of mismatched emoji.
function TypeDot({ type, active }: { type: string; active: boolean }) {
  const m = metaOf(type)
  const c = active ? 'rgba(255,255,255,0.9)' : m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
  return <span aria-hidden style={{ width: 6, height: 6, borderRadius: '50%', background: c, flexShrink: 0 }} />
}

export default function TransactionsPage() {
  const router = useRouter()
  const locale = useLocale()
  const t = useTranslations('txPage')
  const tTx = useTranslations('tx')
  const tStatus = useTranslations('dashboard.txStatus')
  const tWallet = useTranslations('dashboard.wallet')
  const tFilter = useTranslations('filter')
  const intlLocale = locale === 'en' ? 'en-GB' : locale

  const [loading, setLoading] = useState(true)
  const [txs, setTxs] = useState<Transaction[]>([])
  // Chain registry (code → display name) so the network filter labels read like the wallet's chain picker.
  const [chains, setChains] = useState<{ code: string; display_name: string }[]>([])
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  // Optional per-network scope. Defaults to 'all' (this page's ACTIVITY entry-point); the wallet's
  // TRANSACTIONS "View full history" arrives with ?network=<code> to pre-scope to one chain.
  const [netFilter, setNetFilter] = useState('all')
  const [preset, setPreset] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const [nowTs] = useState(() => Date.now())
  /**
   * 🩸 What each tournament payout ACTUALLY was, keyed by transaction id — read from
   * `game_ledger.kind`, because a prize, a host fee and a refund are all written as
   * `tx_type = 'tournament_prize'` and this page labels rows by type. Without it a cancelled
   * tournament's refund is described to the player as winnings.
   */
  const [tKinds, setTKinds] = useState<Record<string, TournamentPayoutRow>>({})
  /** Which tournament a `tournament_entry` transaction belongs to — it names one nowhere itself. */
  const [tEntries, setTEntries] = useState<Record<string, TournamentEntryRow>>({})
  /** The tournament document, when a row has one. Separate from the wallet receipt above. */
  const [tReceipt, setTReceipt] = useState<TournamentReceiptData | null>(null)
  /** The row whose receipt is being fetched, so its press can say so instead of looking dead. */
  const [opening, setOpening] = useState<string | null>(null)
  const [meName, setMeName] = useState<string | null>(null)

  // Read ?network= and ?search= from the URL on mount (client-only, so no Suspense boundary needed —
  // mirrors the dashboard's ?tab= handling). Absent → stays 'all', identical to the ACTIVITY full-history
  // view. ?search= is what makes "Transaction" on a gift row mean something: it lands here already
  // narrowed to that one payment, instead of on a full history the reader then has to search by hand.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const n = p.get('network')
    if (n) setNetFilter(n)
    const q = p.get('search')
    if (q) setSearch(q)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.push('/login'); return }
      // SECURE: own rows only (explicit user_id filter + RLS). Cap at 1000 — plenty for a personal history.
      const [{ data }, { data: chainRows }] = await Promise.all([
        supabase
          .from('transactions')
          .select('id,type,status,amount,currency,tx_hash,note,created_at,from_address,to_address,network')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1000),
        supabase.from('chains').select('code,display_name').order('sort_order'),
      ])
      if (cancelled) return
      const rows = (data ?? []) as Transaction[]
      setTxs(rows)
      setChains((chainRows ?? []) as { code: string; display_name: string }[])
      setLoading(false)

      // Only asked for when this player actually HAS tournament money — most histories have none,
      // and a request that answers `[]` for almost everybody is a request not worth making. Entirely
      // best-effort: a failure leaves the type-level label, which is vaguer but never wrong.
      if (!rows.some(r => r.type === 'tournament_prize' || r.type === 'tournament_entry')) return
      try {
        const [doc, { data: profile }] = await Promise.all([
          tournamentApi.myTournamentTransactions(),
          supabase.from('users').select('username').eq('id', user.id).single(),
        ])
        if (cancelled) return
        const byTx: Record<string, TournamentPayoutRow> = {}
        for (const p of doc?.payouts ?? []) if (p.transaction_id) byTx[p.transaction_id] = p
        const entriesByTx: Record<string, TournamentEntryRow> = {}
        for (const e of doc?.entries ?? []) if (e.transaction_id) entriesByTx[e.transaction_id] = e
        setTKinds(byTx)
        setTEntries(entriesByTx)
        // Printed on the receipt. Read from the profile, not from auth metadata, which carries
        // whatever an OAuth provider happened to send.
        setMeName((profile as { username?: string } | null)?.username ?? null)
      } catch { /* the ledger kind is a refinement, not a dependency */ }
    })()
    return () => { cancelled = true }
  }, [router])

  /**
   * The row's label. The LEDGER's kind wins where we have it, so a refund reads as a refund; the
   * type-level key is the fallback, and an unmapped type still renders its raw value rather than
   * nothing.
   */
  const txLabel = (type: string, txId?: string) => {
    const key = txLabelKey(type, txId ? tKinds[txId]?.kind : null)
    return key ? tTx(key) : type
  }
  const statusLabel = (s: string) => ['pending', 'completed', 'failed', 'processing'].includes(s) ? tStatus(s) : s
  const fmt = (sun: number, neutral?: boolean) => (sun / 1_000_000).toFixed(neutral ? 4 : 2)
  const fmtDate = (iso: string) => new Date(iso).toLocaleString(intlLocale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const shortHash = (h?: string | null) => h ? (h.length > 18 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h) : '—'
  const presetLabel = (p: string) => LITERAL_PRESET.has(p) ? p : t(p)
  // Chain display name for a stored network value (falls back to the registry's short label, then the raw code).
  const networkLabel = (code: string) => chains.find(c => c.code === code)?.display_name ?? NETWORKS[networkFromDbValue(code)]?.short ?? code

  // ── date bounds from the active preset / custom range ──
  const startOfDay = (ts: number) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }
  let bounds: [number, number] | null = null
  if (preset === 'custom') {
    const f = from ? new Date(`${from}T00:00:00`).getTime() : -Infinity
    const tt = to ? new Date(`${to}T23:59:59.999`).getTime() : Infinity
    bounds = [f, tt]
  } else if (preset === 'today') { bounds = [startOfDay(nowTs), nowTs] }
  else if (preset === 'yesterday') { const s = startOfDay(nowTs); bounds = [s - 86_400_000, s] }
  else if (PRESET_DAYS[preset]) { bounds = [nowTs - PRESET_DAYS[preset] * 86_400_000, nowTs] }

  const query = search.trim().toLowerCase()
  const filtered = txs.filter(tx => {
    if (typeFilter !== 'all' && tx.type !== typeFilter) return false
    if (netFilter !== 'all' && tx.network !== netFilter) return false
    if (bounds) { const ts = new Date(tx.created_at).getTime(); if (ts < bounds[0] || ts > bounds[1]) return false }
    if (query) {
      const hay = `${tx.tx_hash ?? ''} ${tx.note ?? ''} ${txLabel(tx.type, tx.id)}`.toLowerCase()
      if (!hay.includes(query)) return false
    }
    return true
  })
  // Canonical, ordered type chips so the filter bar reads the same regardless of the data: every type the
  // user has PLUS the two core wallet actions (Deposit + Withdraw) are always offered.
  const presentTypes = new Set(txs.map(x => x.type))
  const typeChips = CANONICAL_TX_TYPES.filter(ty => presentTypes.has(ty) || ty === 'deposit' || ty === 'withdrawal')
  // Networks the user actually has rows on. The filter row shows only when there's a real choice
  // (2+ networks) or the page arrived pre-scoped (?network=), so it stays hidden on a single-chain history.
  const networkOptions = Array.from(new Set(txs.map(x => x.network).filter((n): n is string => !!n)))
  // Always include the active scope so a ?network= that has no rows yet still renders (and is clearable).
  const netChips = Array.from(new Set(netFilter !== 'all' ? [netFilter, ...networkOptions] : networkOptions))
  const showNetRow = networkOptions.length >= 2 || netFilter !== 'all'
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const safePage = Math.min(page, pageCount)
  const paged = filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)
  const hasFilters = typeFilter !== 'all' || preset !== 'all' || query !== '' || netFilter !== 'all'

  const toReceipt = (tx: Transaction): ReceiptData => {
    const m = metaOf(tx.type)
    return {
      status: tx.status === 'completed' ? 'success' : tx.status === 'failed' ? 'failed' : 'pending',
      title: txLabel(tx.type, tx.id), asset: tx.currency || 'TRX', amount: tx.amount / 1_000_000,
      direction: m.positive ? 'in' : 'out', from: tx.from_address ?? null, to: tx.to_address ?? null,
      txHash: tx.tx_hash || null, networkCode: networkFromDbValue(tx.network), date: tx.created_at,
    }
  }

  /**
   * Opening a row. A tournament buy-in and a tournament REFUND each have a real document, so those
   * two open it; everything else — including a tournament prize and a host fee, for which this
   * initiative built no document — opens the ordinary on-chain wallet receipt, which is the truthful
   * thing to show rather than a page pretending a receipt exists.
   *
   * The document is built from the tournament and the entry through `entryReceipt`/`refundReceipt`,
   * the SAME mapping the tournament page uses — so the paper opened from a wallet row and the paper
   * opened from the tournament cannot disagree about somebody's money.
   */
  const openRow = async (tx: Transaction) => {
    const tid = tEntries[tx.id]?.tournament_id ?? tKinds[tx.id]?.tournament_id
    const wantsRefund = tKinds[tx.id]?.kind === 'tournament_refund'
    const wantsEntry = tx.type === 'tournament_entry'
    if (!tid || (!wantsEntry && !wantsRefund)) { setReceipt(toReceipt(tx)); return }

    setOpening(tx.id)
    try {
      const [t, entry] = await Promise.all([tournamentApi.get(tid), tournamentApi.myEntry(tid)])
      if (!t || !entry) { setReceipt(toReceipt(tx)); return }
      const refund = refundOf(entry)
      const doc = wantsRefund && refund
        ? refundReceipt(t, entry, refund, meName)
        : entryReceipt(t, entry, meName)
      // A free entry has no document; falling back is honest rather than opening an empty one.
      setTReceipt(doc)
      if (!doc) setReceipt(toReceipt(tx))
    } catch {
      // The wallet receipt is always available and always true — a failed enrichment must not leave
      // the press doing nothing.
      setReceipt(toReceipt(tx))
    } finally { setOpening(null) }
  }

  const resetFilters = () => { setTypeFilter('all'); setNetFilter('all'); setPreset('all'); setSearch(''); setFrom(''); setTo(''); setPage(1) }

  // ── export (the CURRENTLY FILTERED set) ──
  const HEADERS = ['Date (UTC)', 'Type', 'Status', 'Amount', 'Currency', 'Network', 'Tx Hash', 'Note', 'From', 'To']
  const signed = (tx: Transaction) => { const v = tx.amount / 1_000_000; return (metaOf(tx.type).positive ? v : -v).toFixed(6) }
  const exportRows = () => filtered.map(tx => [
    new Date(tx.created_at).toISOString(), txLabel(tx.type, tx.id), statusLabel(tx.status), signed(tx),
    tx.currency || 'TRX', tx.network || '', tx.tx_hash || '', (tx.note || '').replace(/\s+/g, ' ').trim(),
    tx.from_address || '', tx.to_address || '',
  ])
  const download = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob); const a = document.createElement('a')
    a.href = url; a.download = name; document.body.appendChild(a); a.click()
    a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
  }
  const stamp = () => new Date().toISOString().slice(0, 10)
  const exportCsv = () => {
    const esc = (v: string) => /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
    const csv = '﻿' + [HEADERS, ...exportRows()].map(r => r.map(c => esc(String(c))).join(',')).join('\r\n')
    download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `myclover-transactions-${stamp()}.csv`)
  }
  const exportExcel = () => {
    // SpreadsheetML 2003 — a genuine, dependency-free spreadsheet Excel/LibreOffice/Sheets open directly.
    const xe = (v: string) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const cell = (v: string, i: number) => `<Cell><Data ss:Type="${i === 3 ? 'Number' : 'String'}">${xe(v)}</Data></Cell>`
    const rowXml = (cells: string[], header = false) => `<Row>${cells.map((c, i) => header ? `<Cell><Data ss:Type="String">${xe(c)}</Data></Cell>` : cell(c, i)).join('')}</Row>`
    const body = exportRows().map(r => rowXml(r.map(String))).join('')
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n<Worksheet ss:Name="Transactions"><Table>${rowXml(HEADERS, true)}${body}</Table></Worksheet>\n</Workbook>`
    download(new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' }), `myclover-transactions-${stamp()}.xls`)
  }

  const exportBtn = (label: string, onClick: () => void) => (
    <button onClick={onClick} disabled={!filtered.length}
      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors"
      style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: filtered.length ? 'var(--accent)' : 'var(--text-secondary)', opacity: filtered.length ? 1 : 0.5, cursor: filtered.length ? 'pointer' : 'not-allowed' }}>
      ⤓ {label}
    </button>
  )

  // `loading` is the one-shot initial fetch (filters and paging are client-side), so the clover stands
  // in for the whole page rather than a skeleton inside a chrome that has nothing to frame yet.
  if (loading) return <PageLoader />

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* ── header (left-aligned only — the global .db-topbar floats over the top-right corner) ── */}
      <div className="flex items-center gap-3 min-w-0">
        <button onClick={() => router.push('/dashboard?tab=wallet')} aria-label="Back"
          className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[rgba(46,107,80,0.06)]"
          style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <div className="min-w-0">
          <h1 className="text-lg font-bold truncate" style={{ color: 'var(--text-primary)' }}>{t('title')}</h1>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{tFilter('results', { count: filtered.length })}</p>
        </div>
      </div>

      {/* ── filters ── */}
      <div className="rounded-2xl p-4 space-y-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <div className="relative">
          <input value={search} onChange={e => { setSearch(e.target.value); setPage(1) }}
            placeholder={t('searchPlaceholder')}
            className="w-full text-sm rounded-xl pl-10 pr-3 py-2.5"
            style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/search.png" alt="" width={18} height={18}
            className="absolute left-3 top-1/2 -translate-y-1/2" style={{ opacity: 0.6, pointerEvents: 'none' }} />
        </div>

        {/* type filter — canonical order, Deposit + Withdraw always present */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
          <Chip active={typeFilter === 'all'} onClick={() => { setTypeFilter('all'); setPage(1) }}>{t('all')}</Chip>
          {typeChips.map(ty => (
            <Chip key={ty} active={typeFilter === ty} onClick={() => { setTypeFilter(ty); setPage(1) }}>
              <TypeDot type={ty} active={typeFilter === ty} /> {txLabel(ty)}
            </Chip>
          ))}
        </div>

        {/* network filter — surfaces only when there are 2+ networks or the page arrived pre-scoped (?network=) */}
        {showNetRow && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            <Chip active={netFilter === 'all'} onClick={() => { setNetFilter('all'); setPage(1) }}>{t('all')}</Chip>
            {netChips.map(nc => (
              <Chip key={nc} active={netFilter === nc} onClick={() => { setNetFilter(nc); setPage(1) }}>
                {networkLabel(nc)}
              </Chip>
            ))}
          </div>
        )}

        {/* date range */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
          {DATE_PRESETS.map(p => (
            <Chip key={p} active={preset === p} onClick={() => { setPreset(p); setPage(1) }}>{presetLabel(p)}</Chip>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="flex items-center gap-2">
            <input type="date" value={from} onChange={e => { setFrom(e.target.value); setPage(1) }}
              className="text-xs rounded-lg px-2.5 py-2 flex-1 min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
            <span style={{ color: 'var(--text-secondary)' }}>→</span>
            <input type="date" value={to} onChange={e => { setTo(e.target.value); setPage(1) }}
              className="text-xs rounded-lg px-2.5 py-2 flex-1 min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', outline: 'none' }} />
          </div>
        )}

        {/* footer: clear (left) + export the filtered set (right) — kept out of the page-top to
            avoid the fixed .db-topbar that floats over the top-right corner. */}
        <div className="flex items-center justify-between gap-2 flex-wrap pt-1" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          {hasFilters ? (
            <button onClick={resetFilters} className="text-xs font-medium" style={{ color: 'var(--accent)', cursor: 'pointer' }}>
              ✕ {tFilter('clearAll')}
            </button>
          ) : <span />}
          <div className="flex items-center gap-2">
            {exportBtn('CSV', exportCsv)}
            {exportBtn('Excel', exportExcel)}
          </div>
        </div>
      </div>

      {/* ── list ── */}
      {txs.length === 0 ? (
        <div className="rounded-3xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px dashed var(--border)' }}>
          <LottieIcon src="/lottie/no_transactions.json" style={{ width: 150, height: 150, margin: '0 auto 4px' }} />
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{tWallet('noTransactions')}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl p-12 text-center flex flex-col items-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/search.png" alt="" width={38} height={38} style={{ opacity: 0.45, marginBottom: 10 }} />
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('noMatch')}</p>
        </div>
      ) : (
        <>
          <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            {paged.map((tx, i) => {
              const m = metaOf(tx.type)
              const amtColor = m.neutral ? 'var(--text-secondary)' : m.positive ? 'var(--success)' : 'var(--error)'
              return (
                <div key={tx.id} onClick={() => { void openRow(tx) }}
                  className="group flex items-center gap-3.5 px-4 sm:px-5 py-4 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
                  style={{ borderBottom: i < paged.length - 1 ? '1px solid var(--border)' : 'none', cursor: 'pointer' }}>
                  <TxIcon type={tx.type} size={44} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{txLabel(tx.type, tx.id)}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded-md font-medium" style={{ background: tx.status === 'completed' ? 'rgba(46,107,80,0.12)' : tx.status === 'failed' ? 'rgba(192,73,47,0.12)' : 'rgba(199,146,38,0.14)', color: tx.status === 'completed' ? 'var(--success)' : tx.status === 'failed' ? 'var(--error)' : 'var(--gold)' }}>{statusLabel(tx.status)}</span>
                    </div>
                    <p className="text-[11px] mt-1 font-mono truncate" style={{ color: 'var(--text-secondary)' }}>{tx.tx_hash ? shortHash(tx.tx_hash) : (tx.note || '—')}</p>
                    <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>{fmtDate(tx.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <div className="text-right">
                      <p className="text-[15px] font-bold tabular-nums" style={{ color: amtColor }}>{m.positive ? '+' : '−'}{fmt(tx.amount, m.neutral)}</p>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{tx.currency || 'TRX'}</p>
                    </div>
                    <span aria-hidden className={`transition-opacity text-lg ${opening === tx.id ? 'opacity-100 animate-pulse' : 'opacity-0 group-hover:opacity-100'}`} style={{ color: 'var(--text-secondary)' }}>›</span>
                  </div>
                </div>
              )
            })}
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

      <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />
      <TournamentReceiptModal receipt={tReceipt} onClose={() => setTReceipt(null)} />
    </div>
  )
}
