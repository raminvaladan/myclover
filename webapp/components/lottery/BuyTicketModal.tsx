'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { networkFromDbValue, explorerTxUrl } from '@/lib/network'
import TicketReceiptModal, { type TicketReceiptData } from './TicketReceiptModal'
import Avatar from '@/components/ui/Avatar'
import LottieIcon from '@/components/LottieIcon'
import { useModalChrome } from '@/lib/ui/use-modal-chrome'

export interface BuyLottery {
  id: string
  title: string
  ticket_price: number        // micro-USD (6dp), reused as the USD price
  ends_at?: string | null
  network?: string | null     // e.g. 'tron_nile'
  token?: string | null       // native symbol, e.g. 'TRX'
  type?: string | null        // 'target_based' | 'time_based'
  target_amount?: number | null  // fund-raising target in native smallest units (target_based)
}

interface ReservedTicket { id: string; ticket_number: number; ticket_code: string }
interface Quote {
  per_ticket_usd: number; total_usd: number
  per_ticket_native: number; total_native: number
  native_symbol: string; usd_per_native: number; network: string
}
/** The one account a gift would go to, as resolved by the backend — never a string the buyer typed. */
interface Recipient { id: string; username: string; display_name: string | null; avatar_url: string | null }

type Step = 'recipient' | 'quantity' | 'numbers' | 'pay' | 'processing' | 'receipt' | 'error'

const groupCode = (c: string) => (c || '').replace(/(\d{4})(?=\d)/g, '$1 ')
const fmtUsd = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtCoin = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

async function api(method: string, path: string, body?: object) {
  const res = await fetch(`/api/lottery/${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || 'Request failed')
  return data
}

export default function BuyTicketModal({ lottery, maxRemaining, onClose, onComplete }: {
  lottery: BuyLottery
  maxRemaining?: number | null
  onClose: () => void
  onComplete?: () => void
}) {
  const t = useTranslations('buyTicket')
  const perTicketUsd = lottery.ticket_price / 1_000_000
  const symbol = lottery.token || 'TRX'
  const cap = Math.max(1, Math.min(100, maxRemaining && maxRemaining > 0 ? maxRemaining : 100))

  const [step, setStep] = useState<Step>('recipient')
  const [qty, setQty] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tickets, setTickets] = useState<ReservedTicket[]>([])
  const [quote, setQuote] = useState<Quote | null>(null)
  const [receipt, setReceipt] = useState<TicketReceiptData | null>(null)
  // Who the tickets are FOR. null = the buyer themselves, which is what "for myself" means all the way
  // down: the reserve simply omits recipient_id and the purchase is an ordinary one.
  const [forWhom, setForWhom] = useState<'self' | 'other' | null>(null)
  const [lookup, setLookup] = useState('')
  const [lookupError, setLookupError] = useState('')
  const [recipient, setRecipient] = useState<Recipient | null>(null)
  useModalChrome()
  const [confirm, setConfirm] = useState<{ hash: string; network: string | null } | null>(null)  // recorded on-chain, awaiting finality

  const paidRef = useRef(false)          // once payment is enqueued, never release
  const ticketIdsRef = useRef<string[]>([])
  const confirmRef = useRef<{ hash: string; network: string | null } | null>(null)  // poll reads this (avoids a stale closure)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Free an abandoned reservation (best-effort) — the popup closed before paying.
  const releaseIfNeeded = useCallback(() => {
    const ids = ticketIdsRef.current
    if (!paidRef.current && ids.length) {
      navigator.sendBeacon?.('/api/lottery/tickets/release', new Blob([JSON.stringify({ ticket_ids: ids })], { type: 'application/json' }))
        || api('POST', 'tickets/release', { ticket_ids: ids }).catch(() => {})
      ticketIdsRef.current = []
    }
  }, [])

  useEffect(() => {
    const onUnload = () => releaseIfNeeded()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [releaseIfNeeded])

  // While confirming on-chain the tickets are already paid (paidRef) — closing is safe: it just hands off to
  // the reconciler. Signal onComplete so the parent refreshes and the ticket shows as "Processing".
  const close = () => {
    if (step === 'processing') { onComplete?.(); onClose(); return }
    releaseIfNeeded(); onClose()
  }

  // Resolve a username or referral code to ONE account, and show the buyer that account's face before a
  // single coin is committed. The backend answers a reason rather than a bare miss, so "that's you" and
  // "they're hosting this lottery" are said here — at the search box — instead of surfacing later as a
  // failed reserve the buyer cannot interpret.
  const findRecipient = async () => {
    const q = lookup.trim().replace(/^@/, '')
    if (!q) return
    setBusy(true); setLookupError(''); setRecipient(null)
    try {
      const data = await api('GET', `${lottery.id}/recipient?q=${encodeURIComponent(q)}`)
      if (data.found) setRecipient(data as Recipient)
      else setLookupError(t(`recipient.reason.${data.reason || 'not_found'}`))
    } catch (e) { setLookupError((e as Error).message) }
    finally { setBusy(false) }
  }

  const reserve = async () => {
    setBusy(true); setError('')
    try {
      const data = await api('POST', `${lottery.id}/reserve`, { quantity: qty, recipient_id: recipient?.id ?? null })
      const ts: ReservedTicket[] = data.tickets || []
      setTickets(ts)
      ticketIdsRef.current = ts.map(x => x.id)
      setQuote(data.quote as Quote)
      setStep('numbers')
    } catch (e) { setError((e as Error).message); setStep('error') }
    finally { setBusy(false) }
  }

  const pay = async () => {
    setBusy(true); setError('')
    try {
      const ids = tickets.map(x => x.id)
      const data = await api('POST', 'tickets/pay', { ticket_ids: ids })
      paidRef.current = true
      const firstId = data.ticket?.id || ids[0]
      setStep('processing')
      // The ticket now goes reserved → confirming → active. 19-conf finality + a ≤60s reconciler tick can
      // take ~1–2 min, so give it a generous window; a slow-but-valid purchase ends on a pending receipt.
      pollStatus(firstId, Date.now() + 180_000)
    } catch (e) { setError((e as Error).message); setStep('error'); setBusy(false) }
  }

  const pollStatus = (ticketId: string, deadline: number) => {
    const tick = async () => {
      try {
        const s = await api('GET', `ticket/${ticketId}/status`)
        if (s.status === 'active') {
          buildReceipt(s)
          setBusy(false)
          setStep('receipt')
          onComplete?.()
          return
        }
        // Recorded on-chain, settling: reveal the explorer link under the spinner and keep polling.
        if (s.status === 'confirming' && s.tx_hash && confirmRef.current?.hash !== s.tx_hash) {
          confirmRef.current = { hash: s.tx_hash, network: s.network ?? null }
          setConfirm(confirmRef.current)
        }
        if (s.status === 'gone') { setError(t('errors.failed')); setStep('error'); setBusy(false); return }
      } catch { /* transient — keep polling */ }
      if (Date.now() > deadline) {
        // The purchase is valid and recorded on-chain — just slow to finalise. Hand over a PENDING receipt
        // (codes + hash + explorer) instead of an error; the reconciler will settle it shortly.
        if (confirmRef.current) { showPendingReceipt(confirmRef.current.hash, confirmRef.current.network); return }
        setError(t('errors.timeout')); setStep('error'); setBusy(false); return
      }
      pollTimer.current = setTimeout(tick, 2000)
    }
    pollTimer.current = setTimeout(tick, 1500)
  }

  // A confirming purchase that outran the poll window: same receipt, PENDING pill. Amount/codes come from
  // the quote we already have; the reconciler credits the pool once finality lands.
  const showPendingReceipt = (hash: string, network: string | null) => {
    setReceipt({
      status: 'pending',
      lotteryTitle: lottery.title,
      ticketCodes: tickets.map(x => x.ticket_code),
      coinAmount: quote?.total_native ?? perTicketUsd,
      coinSymbol: quote?.native_symbol || symbol,
      priceUsd: quote?.per_ticket_usd ?? perTicketUsd,
      totalUsd: quote?.total_usd ?? perTicketUsd * tickets.length,
      drawAt: lottery.ends_at ?? null,
      purchasedAt: new Date().toISOString(),
      txHash: hash,
      networkCode: networkFromDbValue(network ?? lottery.network),
      lotteryType: lottery.type ?? undefined,
      targetNative: lottery.target_amount != null ? lottery.target_amount / 1_000_000 : undefined,
      giftedTo: recipient?.username ?? null,
    })
    setBusy(false)
    setStep('receipt')
    onComplete?.()
  }

  const buildReceipt = (s: { tx_hash?: string; amount?: number; confirmed_at?: string; network?: string }) => {
    // amount is the batch total in native smallest units (TRON = 6dp today); fall back to the quote.
    const coinAmount = typeof s.amount === 'number' ? s.amount / 1_000_000 : (quote?.total_native ?? perTicketUsd)
    setReceipt({
      status: 'success',
      lotteryTitle: lottery.title,
      ticketCodes: tickets.map(x => x.ticket_code),
      coinAmount,
      coinSymbol: quote?.native_symbol || symbol,
      priceUsd: quote?.per_ticket_usd ?? perTicketUsd,
      totalUsd: quote?.total_usd ?? perTicketUsd * tickets.length,
      drawAt: lottery.ends_at ?? null,
      purchasedAt: s.confirmed_at ?? new Date().toISOString(),
      txHash: s.tx_hash ?? null,
      networkCode: networkFromDbValue(s.network ?? lottery.network),
      lotteryType: lottery.type ?? undefined,
      targetNative: lottery.target_amount != null ? lottery.target_amount / 1_000_000 : undefined,
      giftedTo: recipient?.username ?? null,
    })
  }

  // The final receipt takes over the whole overlay.
  if (step === 'receipt' && receipt) {
    return <TicketReceiptModal receipt={receipt} onClose={() => { onClose() }} />
  }

  const stepIndex = step === 'recipient' ? 0 : step === 'quantity' ? 1 : step === 'numbers' ? 2 : 3
  const stepLabels = [t('steps.forWho'), t('steps.numbers'), t('steps.price'), t('steps.receipt')]

  return (
    <div className="app-modal" onClick={close}>
      <div className="app-modal-card" onClick={e => e.stopPropagation()}>

        {/* header */}
        <div className="relative px-6 pt-6 pb-5" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }}>
          <div className="absolute pointer-events-none" aria-hidden style={{ top: 0, right: 0, width: 200, height: 200, background: 'radial-gradient(circle, rgba(232,197,120,0.16) 0%, transparent 68%)', transform: 'translate(28%,-32%)' }} />
          <button onClick={close} aria-label={t('close')} className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', cursor: 'pointer' }}>×</button>
          <p className="text-xs font-semibold tracking-wide" style={{ color: 'rgba(255,255,255,0.7)' }}>{t('title')}</p>
          <p className="text-lg font-bold truncate pr-8" style={{ color: '#fff' }}>{lottery.title}</p>
          {/* stepper */}
          <div className="flex items-center gap-1 mt-3">
            {stepLabels.map((label, i) => (
              <div key={i} className="flex items-center gap-1 flex-1 min-w-0">
                <div className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0"
                  style={{ background: i <= stepIndex ? 'linear-gradient(135deg,#E8C578,#C79226)' : 'rgba(255,255,255,0.16)', color: i <= stepIndex ? '#1C3F2A' : 'rgba(255,255,255,0.7)' }}>
                  {i < stepIndex ? '✓' : i + 1}
                </div>
                <span className="text-[10px] truncate" style={{ color: i <= stepIndex ? '#fff' : 'rgba(255,255,255,0.55)' }}>{label}</span>
                {i < stepLabels.length - 1 && <div className="flex-1 h-px min-w-[6px]" style={{ background: 'rgba(255,255,255,0.2)' }} />}
              </div>
            ))}
          </div>
        </div>

        <div className="px-6 py-5">
          {/* STEP: recipient — the first question, before quantity or price.
              Choosing "myself" advances immediately: it is the common case and it needs no confirmation. */}
          {step === 'recipient' && (
            <div className="space-y-4">
              <div className="text-center">
                {/* Lottie rather than an emoji: an emoji is drawn by the OS in its own style, so the
                    same glyph is a different picture on every platform. LottieIcon reserves its box
                    before the animation mounts, so nothing shifts while it loads. */}
                <LottieIcon src="/lottie/ticket.json" style={{ width: 56, height: 56, margin: '0 auto' }} />
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('recipient.title')}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('recipient.subtitle')}</p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {([
                  { key: 'self' as const, icon: '/lottie/Star.json', label: t('recipient.forMyself'), hint: t('recipient.forMyselfHint') },
                  { key: 'other' as const, icon: '/lottie/gift_premium.json', label: t('recipient.forSomeone'), hint: t('recipient.forSomeoneHint') },
                ]).map(opt => {
                  const on = forWhom === opt.key
                  return (
                    <button key={opt.key}
                      onClick={() => {
                        setForWhom(opt.key); setLookupError('')
                        // Switching back to "myself" must drop any recipient already found, or the reserve
                        // would still carry their id and quietly gift a ticket the buyer meant to keep.
                        if (opt.key === 'self') { setRecipient(null); setStep('quantity') }
                      }}
                      className="rounded-2xl px-3 py-4 text-center transition-colors"
                      style={{
                        background: on ? 'rgba(46,107,80,0.08)' : 'var(--bg-input)',
                        border: `1.5px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
                        cursor: 'pointer',
                      }}>
                      <LottieIcon src={opt.icon} style={{ width: 44, height: 44, margin: '0 auto 6px' }} />
                      <p className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{opt.label}</p>
                      <p className="text-[10px] mt-1 leading-snug" style={{ color: 'var(--text-secondary)' }}>{opt.hint}</p>
                    </button>
                  )
                })}
              </div>

              {forWhom === 'other' && (
                <div className="space-y-3">
                  {!recipient ? (
                    <>
                      <div>
                        <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('recipient.lookupLabel')}</label>
                        <div className="flex gap-2 mt-1.5">
                          <input
                            value={lookup}
                            onChange={e => { setLookup(e.target.value); setLookupError('') }}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); findRecipient() } }}
                            placeholder={t('recipient.lookupPlaceholder')}
                            autoComplete="off" spellCheck={false}
                            className="flex-1 min-w-0 rounded-xl px-3 py-2.5 text-sm"
                            style={{ background: 'var(--bg-input)', border: `1px solid ${lookupError ? 'var(--error)' : 'var(--border)'}`, color: 'var(--text-primary)', outline: 'none' }} />
                          <button onClick={findRecipient} disabled={busy || !lookup.trim()}
                            className="px-4 rounded-xl text-sm font-bold flex-shrink-0"
                            style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: busy || !lookup.trim() ? 'default' : 'pointer', opacity: busy || !lookup.trim() ? 0.6 : 1 }}>
                            {busy ? '…' : t('recipient.find')}
                          </button>
                        </div>
                        {lookupError && <p className="text-xs mt-2" style={{ color: 'var(--error)' }}>{lookupError}</p>}
                      </div>
                      <p className="text-[11px] leading-relaxed px-1" style={{ color: 'var(--text-secondary)' }}>
                        💡 {t('recipient.onlyOwnerWins')}
                      </p>
                    </>
                  ) : (
                    <div className="rounded-2xl p-3.5 flex items-center gap-3"
                      style={{ background: 'rgba(199,146,38,0.06)', border: '1px solid rgba(199,146,38,0.3)' }}>
                      <Avatar src={recipient.avatar_url} name={recipient.display_name || recipient.username} size={42} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>{recipient.display_name || recipient.username}</p>
                        <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>@{recipient.username}</p>
                      </div>
                      <button onClick={() => { setRecipient(null); setLookup(''); setLookupError('') }}
                        className="text-xs font-semibold px-2.5 py-1.5 rounded-lg flex-shrink-0"
                        style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        {t('recipient.change')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Distinct key: React reuses a DOM node that sits in the same slot across two conditional
                  branches, and this button changes what it DOES between them. */}
              {forWhom === 'other' && (
                <button key="recipient-continue" onClick={() => setStep('quantity')} disabled={!recipient}
                  className="w-full py-3 rounded-xl text-sm font-bold"
                  style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: recipient ? 'pointer' : 'default', opacity: recipient ? 1 : 0.5 }}>
                  {t('continue')}
                </button>
              )}
            </div>
          )}

          {/* STEP: quantity */}
          {step === 'quantity' && (
            <div className="space-y-5">
              {recipient && (
                <div className="rounded-xl px-3 py-2.5 flex items-center gap-2.5"
                  style={{ background: 'rgba(199,146,38,0.06)', border: '1px solid rgba(199,146,38,0.28)' }}>
                  <Avatar src={recipient.avatar_url} name={recipient.display_name || recipient.username} size={26} />
                  <span className="text-xs flex-1 min-w-0 truncate" style={{ color: 'var(--text-secondary)' }}>
                    {t('recipient.buyingFor', { name: recipient.display_name || `@${recipient.username}` })}
                  </span>
                  <button onClick={() => setStep('recipient')}
                    className="text-[11px] font-semibold flex-shrink-0"
                    style={{ color: 'var(--accent)', background: 'transparent', cursor: 'pointer' }}>
                    {t('recipient.change')}
                  </button>
                </div>
              )}
              <div>
                <label className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('quantityLabel')}</label>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('perTicket', { price: `$${fmtUsd(perTicketUsd)}` })} · {t('moreChances')}</p>
                <div className="flex items-center justify-center gap-4 mt-4">
                  <button onClick={() => setQty(q => Math.max(1, q - 1))} className="w-11 h-11 rounded-xl text-xl font-bold flex items-center justify-center" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>−</button>
                  <div className="text-center min-w-[5rem]">
                    <div className="text-4xl font-extrabold tabular-nums" style={{ color: 'var(--text-primary)' }}>{qty}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{qty === 1 ? t('ticketOne') : t('ticketMany')}</div>
                  </div>
                  <button onClick={() => setQty(q => Math.min(cap, q + 1))} className="w-11 h-11 rounded-xl text-xl font-bold flex items-center justify-center" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>+</button>
                </div>
                {maxRemaining && maxRemaining <= 20 && <p className="text-center text-[11px] mt-3" style={{ color: 'var(--gold)' }}>{t('remaining', { n: maxRemaining })}</p>}
              </div>
              <div className="rounded-xl p-3 flex items-center justify-between" style={{ background: 'rgba(46,107,80,0.06)', border: '1px solid rgba(46,107,80,0.14)' }}>
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('estTotal')}</span>
                <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>${fmtUsd(perTicketUsd * qty)}</span>
              </div>
              <div className="flex gap-2">
                <button onClick={() => setStep('recipient')} className="px-4 py-3 rounded-xl text-sm font-medium flex-shrink-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('back')}</button>
                <button key="quantity-reserve" onClick={reserve} disabled={busy} className="flex-1 py-3 rounded-xl text-sm font-bold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1 }}>
                  {busy ? t('reserving') : t('getNumbers', { n: qty })}
                </button>
              </div>
            </div>
          )}

          {/* STEP: numbers */}
          {step === 'numbers' && (
            <div className="space-y-4">
              <div className="text-center">
                <div className="text-3xl mb-1">🎫</div>
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{tickets.length > 1 ? t('numbersTitleMany', { n: tickets.length }) : t('numbersTitleOne')}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('numbersHint')}</p>
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {tickets.map(tk => (
                  <div key={tk.id} className="px-3.5 py-3 rounded-xl font-mono text-center text-base font-bold" style={{ background: 'var(--bg-input)', border: '1px dashed var(--accent)', color: 'var(--accent)', letterSpacing: '1px' }}>
                    {groupCode(tk.ticket_code)}
                  </div>
                ))}
              </div>
              <button onClick={() => setStep('pay')} className="w-full py-3 rounded-xl text-sm font-bold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>{t('continue')}</button>
            </div>
          )}

          {/* STEP: pay */}
          {step === 'pay' && quote && (
            <div className="space-y-4">
              <p className="text-sm font-semibold text-center" style={{ color: 'var(--text-primary)' }}>{t('priceTitle')}</p>
              {/* The last screen before coin moves states who ends up holding the ticket. A gift is the one
                  purchase where "what am I paying for" and "what do I get" have different answers. */}
              {recipient && (
                <div className="rounded-xl px-3 py-2.5 flex items-center gap-2.5"
                  style={{ background: 'rgba(199,146,38,0.06)', border: '1px solid rgba(199,146,38,0.28)' }}>
                  <Avatar src={recipient.avatar_url} name={recipient.display_name || recipient.username} size={28} />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {t('recipient.buyingFor', { name: recipient.display_name || `@${recipient.username}` })}
                    </p>
                    <p className="text-[10px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('recipient.onlyOwnerWinsShort')}</p>
                  </div>
                </div>
              )}
              <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                <div className="px-4 py-3 flex items-center justify-between" style={{ background: 'var(--bg-input)' }}>
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('perTicketRow')}</span>
                  <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>${fmtUsd(quote.per_ticket_usd)} · {fmtCoin(quote.per_ticket_native)} {quote.native_symbol}</span>
                </div>
                <div className="px-4 py-3 flex items-center justify-between" style={{ borderTop: '1px solid var(--border)' }}>
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('quantityRow')}</span>
                  <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>× {tickets.length}</span>
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between" style={{ borderTop: '1px solid var(--border)', background: 'rgba(199,146,38,0.06)' }}>
                  <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{t('total')}</span>
                  <span className="text-right">
                    <span className="block text-lg font-extrabold" style={{ color: 'var(--accent)' }}>{fmtCoin(quote.total_native)} {quote.native_symbol}</span>
                    <span className="block text-[11px]" style={{ color: 'var(--text-secondary)' }}>≈ ${fmtUsd(quote.total_usd)}</span>
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-center" style={{ color: 'var(--text-secondary)' }}>{t('rateNote')}</p>
              <p className="text-[11px] text-center" style={{ color: 'var(--text-secondary)' }}>💡 {t('feeNote', { symbol: quote.native_symbol })}</p>
              <div className="flex gap-2">
                <button onClick={() => setStep('numbers')} className="px-4 py-3 rounded-xl text-sm font-medium" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('back')}</button>
                <button onClick={pay} disabled={busy} className="flex-1 py-3 rounded-xl text-sm font-bold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1 }}>
                  {busy ? t('paying') : t('payNow', { amount: fmtCoin(quote.total_native), symbol: quote.native_symbol })}
                </button>
              </div>
            </div>
          )}

          {/* STEP: processing (reserved → confirming on-chain → active) */}
          {step === 'processing' && (
            <div className="py-8 text-center space-y-4">
              <div className="mx-auto w-14 h-14 rounded-full border-4 animate-spin" style={{ borderColor: 'var(--border)', borderTopColor: 'var(--accent)' }} />
              <div>
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('processingTitle')}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('processingHint')}</p>
              </div>
              {confirm?.hash && (
                <a href={explorerTxUrl(confirm.hash, networkFromDbValue(confirm.network ?? lottery.network))} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)' }}>
                  🔗 {t('viewOnChain')} · <span className="font-mono">{confirm.hash.slice(0, 8)}…</span>
                </a>
              )}
            </div>
          )}

          {/* STEP: error */}
          {step === 'error' && (
            <div className="py-6 text-center space-y-4">
              <div className="text-4xl">⚠️</div>
              <div>
                <p className="text-sm font-semibold" style={{ color: 'var(--error)' }}>{t('errorTitle')}</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{error}</p>
              </div>
              <button onClick={close} className="w-full py-3 rounded-xl text-sm font-bold" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>{t('close')}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
