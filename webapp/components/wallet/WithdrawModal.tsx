'use client'

import { useEffect, useState } from 'react'
import type { ReceiptData } from './ReceiptModal'
import { isValidAddress, type AddressFormat } from '@/lib/chains'

type Step = 'details' | 'review'
const STEPS: Step[] = ['details', 'review']
const STEP_LABEL: Record<Step, string> = { details: 'Details', review: 'Review' }
const FEE_MARGIN = 0.5 // headroom above the quoted fee for bandwidth spent between the quote and the send

/**
 * The ceiling, shown only when the chain cannot be asked.
 *
 * This used to be `EST_FEE = 1.5`, printed on every review as "≈ 1.5 TRX". It is never 1.5 — measured on
 * Nile across three real transfers, the fee is 0 (the sender has free bandwidth), 0.268 (bandwidth is
 * burned at 1000 sun/byte) or 1.1 (the recipient does not exist yet, and the chain charges 1 TRX to
 * create it). 1.5 was a safe over-estimate wearing an estimate's clothes: high enough never to
 * under-promise, and wrong every single time.
 *
 * The real number now comes from /api/withdraw/estimate-fee, which asks the chain. This survives as the
 * fallback for when that call fails, because the honest direction for a fee we could not look up is UP —
 * quoting 0 would be the reassuring lie.
 */
const FEE_CEILING = 1.5

type FeeEstimate = {
  fee_sun: number
  creates_account: boolean
  burns_bandwidth: boolean
}

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

// Native-coin-only withdrawal: the user sends the chain's native coin, which pays its own gas from the same
// balance — no second asset, no separate gas step. Kept a small buffer aside for the on-chain fee.
export default function WithdrawModal({
  onClose, walletAddress, nativeBalance, nativeSymbol, networkLabel, addressFormat, icon, onResult,
}: {
  onClose: () => void
  walletAddress: string
  nativeBalance: number
  nativeSymbol: string
  networkLabel: string
  addressFormat: AddressFormat
  icon: string
  onResult: (r: ReceiptData) => void
}) {
  const [step, setStep] = useState<Step>('details')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')
  const [fee, setFee] = useState<FeeEstimate | null>(null)
  const [feeLoading, setFeeLoading] = useState(false)

  // Reserve the REAL fee for the entered destination (0 / ~0.27 / ~1.1 TRX) plus a small margin, so the
  // user can withdraw almost their whole balance instead of a flat 2 TRX being stranded. Until a valid
  // address is entered (fee unknown) fall back to the ceiling. Kept in lockstep with the backend reserve
  // in app/api/withdraw — if the UI let you enter more than the claim allows, the claim would reject it.
  const feeReserve = fee ? fee.fee_sun / 1e6 + FEE_MARGIN : FEE_CEILING
  const spendable = Math.max(0, nativeBalance - feeReserve)
  const stepIndex = STEPS.indexOf(step)

  // Asked once, when the review step opens — not on every keystroke. Each call costs an upstream round
  // trip on the key-holding wallet service, and the answer only depends on the recipient.
  const loadFee = async (recipient: string) => {
    setFeeLoading(true); setFee(null)
    try {
      const res = await fetch(`/api/withdraw/estimate-fee?to=${encodeURIComponent(recipient)}`)
      setFee(res.ok ? await res.json() : null)
    } catch {
      setFee(null) // the ceiling is shown instead; see FEE_CEILING
    } finally {
      setFeeLoading(false)
    }
  }

  // Quote the fee as soon as a valid destination is entered (debounced — each call hits the signer), so
  // "Available" and Max reflect the real reserve, not a flat guess. This drives spendable above.
  useEffect(() => {
    const addr = to.trim()
    if (!isValidAddress(addressFormat, addr) || addr === walletAddress) { setFee(null); return }
    const id = setTimeout(() => { void loadFee(addr) }, 500)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, addressFormat, walletAddress])

  const next = () => {
    setErr('')
    setStep(STEPS[Math.min(stepIndex + 1, STEPS.length - 1)])
  }
  const back = () => { setErr(''); setStep(STEPS[Math.max(stepIndex - 1, 0)]) }

  // Exact when we could ask, an explicit ceiling when we could not. Never a number we made up.
  const feeLabel = feeLoading
    ? 'Checking…'
    : fee
      ? (fee.fee_sun === 0 ? `Free (covered by your bandwidth)` : `${fmt(fee.fee_sun / 1e6)} ${nativeSymbol}`)
      : `up to ~${FEE_CEILING} ${nativeSymbol}`

  const validateDetails = (): boolean => {
    const addr = to.trim()
    if (!isValidAddress(addressFormat, addr)) { setErr(`Enter a valid ${networkLabel} address.`); return false }
    if (addr === walletAddress) { setErr('You can’t withdraw to your own deposit address.'); return false }
    const a = Number(amount)
    if (!a || isNaN(a) || a < 1) { setErr(`Minimum withdrawal is 1 ${nativeSymbol}.`); return false }
    if (a > spendable) { setErr(`Amount exceeds your available ${nativeSymbol} (${fmt(spendable)}).`); return false }
    return true
  }

  const submit = async () => {
    setSubmitting(true); setErr('')
    const a = Number(amount)
    const base: Omit<ReceiptData, 'status'> = {
      title: 'Withdrawal', asset: nativeSymbol, amount: a, direction: 'out',
      date: new Date().toISOString(),
      from: walletAddress, to: to.trim(),
    }
    try {
      const res = await fetch('/api/withdraw', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_address: to.trim(), amount: a }),
      })
      const data = await res.json()
      if (!res.ok) onResult({ ...base, status: 'failed', reason: data.error || 'Withdrawal failed' })
      // 202 = the coin may or may not have left: the wallet service lost the broadcast reply, or never
      // answered. Calling that 'failed' would tell the user nothing moved when it may well have, and
      // invite them to withdraw again. It is held and a human is already looking at it.
      else if (res.status === 202) onResult({ ...base, status: 'pending', reason: data.error || null, txHash: data.tx_hash ?? undefined, networkCode: data.network })
      // 200 + pending = the normal happy path: the broadcast succeeded and the transfer is confirming
      // on-chain (~a minute). It is NOT settled yet, so the receipt shows Pending with a friendly note,
      // the hash and the explorer link — never a premature "Successful". The transactions list flips to
      // Completed (or Failed) once the wallet service's reconciler resolves it against the chain.
      else if (data.pending) onResult({ ...base, status: 'pending', reason: data.note || null, txHash: data.tx_hash, feeTrx: data.fee_trx ?? null, networkCode: data.network })
      else onResult({ ...base, status: 'success', txHash: data.tx_hash, feeTrx: data.fee_trx ?? null, networkCode: data.network })
    } catch (e) {
      onResult({ ...base, status: 'failed', reason: (e as Error).message || 'Network error' })
    } finally {
      setSubmitting(false); onClose()
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(16,30,22,0.55)', backdropFilter: 'blur(4px)' }} onClick={onClose}>
      <div className="w-full max-w-md rounded-3xl overflow-hidden relative" onClick={e => e.stopPropagation()}
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 30px 80px -30px rgba(0,0,0,0.6)', maxHeight: '92vh', overflowY: 'auto' }}>

        {/* header + stepper */}
        <div className="px-6 pt-5 pb-4" style={{ borderBottom: '1px solid var(--border)' }}>
          <div className="flex items-center justify-between mb-4">
            <p className="text-sm font-bold" style={{ letterSpacing: '0.04em' }}>Withdraw {nativeSymbol}</p>
            <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-full flex items-center justify-center"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', cursor: 'pointer' }}>×</button>
          </div>
          <div className="flex items-center gap-1.5">
            {STEPS.map((s, i) => (
              <div key={s} className="flex-1 flex items-center gap-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0"
                    style={{ background: i <= stepIndex ? 'var(--accent)' : 'var(--bg-input)', color: i <= stepIndex ? '#fff' : 'var(--text-secondary)', border: `1px solid ${i <= stepIndex ? 'var(--accent)' : 'var(--border)'}` }}>
                    {i < stepIndex ? '✓' : i + 1}
                  </span>
                  <span className="text-[11px] font-medium hidden sm:inline" style={{ color: i === stepIndex ? 'var(--text-primary)' : 'var(--text-secondary)' }}>{STEP_LABEL[s]}</span>
                </div>
                {i < STEPS.length - 1 && <div className="flex-1 h-px" style={{ background: i < stepIndex ? 'var(--accent)' : 'var(--border)' }} />}
              </div>
            ))}
          </div>
        </div>

        <div className="p-6">
          {err && <div className="rounded-xl px-4 py-3 text-xs mb-4" style={{ background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.22)', color: 'var(--error)' }}>⚠️ {err}</div>}

          {/* network banner (fixed — single active network) */}
          <div className="flex items-center gap-3 p-3 rounded-2xl mb-4" style={{ background: 'rgba(46,107,80,0.08)', border: '1.5px solid var(--accent)' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={icon} alt="" width={28} height={28} style={{ display: 'block', flexShrink: 0 }} />
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm">{networkLabel} <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>· {nativeSymbol}</span></p>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Fast & low fee</p>
            </div>
          </div>

          {/* STEP 1 — details */}
          {step === 'details' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs mb-1.5" style={{ color: 'var(--text-secondary)' }}>Destination {nativeSymbol} address</label>
                <input value={to} onChange={e => setTo(e.target.value)} placeholder="Paste address…" spellCheck={false}
                  className="w-full rounded-xl px-4 py-3 text-sm font-mono outline-none"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
              </div>
              <div>
                <label className="block text-xs mb-1.5" style={{ color: 'var(--text-secondary)' }}>Amount ({nativeSymbol})</label>
                <div className="flex gap-2">
                  <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder={`min 1 ${nativeSymbol}`} min="1" step="0.000001"
                    className="flex-1 rounded-xl px-4 py-3 text-sm outline-none"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
                  <button onClick={() => setAmount(spendable.toFixed(4))}
                    className="px-4 py-3 rounded-xl text-xs flex-shrink-0 font-medium"
                    style={{ background: 'rgba(46,107,80,0.08)', border: '1px solid rgba(46,107,80,0.2)', color: 'var(--accent)', cursor: 'pointer' }}>Max</button>
                </div>
                <p className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)' }}>Available: {fmt(spendable)} {nativeSymbol} <span style={{ opacity: 0.7 }}>(~{fmt(feeReserve)} {nativeSymbol} kept for the network fee)</span></p>
              </div>
            </div>
          )}

          {/* STEP 2 — review */}
          {step === 'review' && (
            <div className="space-y-4">
              <div className="rounded-2xl p-4" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <p className="text-[11px] mb-1" style={{ color: 'var(--text-secondary)' }}>You are sending</p>
                <div className="flex items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={icon} alt="" width={22} height={22} style={{ display: 'block' }} />
                  <span className="text-2xl font-bold tabular-nums">{fmt(Number(amount))}</span>
                  <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{nativeSymbol}</span>
                </div>
              </div>
              <div className="rounded-2xl px-4" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                {([
                  ['Network', networkLabel],
                  ['Network fee', feeLabel],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between py-2.5" style={{ borderBottom: '1px solid var(--border)' }}>
                    <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{k}</span>
                    <span className="text-xs font-medium">{v}</span>
                  </div>
                ))}
                <div className="py-2.5">
                  <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Destination address — double-check this</p>
                  <p className="text-xs font-mono break-all" style={{ color: 'var(--text-primary)' }}>{to.trim()}</p>
                </div>
              </div>
              {/* The one fee worth a sentence: most of it is not ours and not avoidable, and a user who
                  sees 1.1 instead of 0.268 deserves to know it is the chain charging to bring a brand-new
                  address into existence — a one-off, not a rate. */}
              {fee?.creates_account && (
                <div className="flex items-start gap-2 rounded-xl px-3 py-2.5" style={{ background: 'rgba(46,107,80,0.06)', border: '1px solid rgba(46,107,80,0.18)' }}>
                  <span className="text-sm leading-none mt-0.5">ℹ️</span>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    This address has never been used on {networkLabel}, so the network charges a one-time fee to create it. Later transfers to it cost less.
                  </p>
                </div>
              )}
              <div className="flex items-start gap-2 rounded-xl px-3 py-2.5" style={{ background: 'rgba(199,146,38,0.06)', border: '1px solid rgba(199,146,38,0.18)' }}>
                <span className="text-sm leading-none mt-0.5">🔒</span>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>On-chain transfers are <b style={{ color: 'var(--error)' }}>irreversible</b>. If the address is wrong, funds cannot be recovered.</p>
              </div>
            </div>
          )}
        </div>

        {/* footer nav */}
        <div className="px-6 pb-6 flex items-center gap-3">
          {stepIndex > 0 && (
            <button onClick={back} disabled={submitting} className="px-4 py-3 rounded-xl text-sm font-semibold flex-shrink-0"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: submitting ? 'not-allowed' : 'pointer' }}>← Back</button>
          )}
          {step !== 'review' ? (
            <button onClick={() => { if (step === 'details' && !validateDetails()) return; next() }}
              className="flex-1 py-3 rounded-xl text-sm font-bold"
              style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: 'pointer' }}>Continue</button>
          ) : (
            <button onClick={submit} disabled={submitting} className="flex-1 py-3 rounded-xl text-sm font-bold"
              style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.75 : 1 }}>
              {submitting ? '⏳ Sending…' : `Confirm & Send`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
