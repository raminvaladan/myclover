'use client'

import { useState } from 'react'
import type { ReceiptData } from './ReceiptModal'

type Asset = 'USDT' | 'TRX'
type Step = 'asset' | 'network' | 'details' | 'review'
const STEPS: Step[] = ['asset', 'network', 'details', 'review']
const STEP_LABEL: Record<Step, string> = { asset: 'Asset', network: 'Network', details: 'Details', review: 'Review' }
const MIN_TRX_FOR_FEE = 10
const EST_FEE_TRX: Record<Asset, number> = { USDT: 15, TRX: 1.5 } // shown as an estimate; real fee on the receipt

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

export default function WithdrawModal({
  onClose, walletAddress, usdtBalance, trxBalance, onResult,
}: {
  onClose: () => void
  walletAddress: string
  usdtBalance: number
  trxBalance: number
  onResult: (r: ReceiptData) => void
}) {
  const [step, setStep] = useState<Step>('asset')
  const [asset, setAsset] = useState<Asset>('USDT')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')

  const feeBuffer = asset === 'USDT' ? 0 : 2
  const spendable = Math.max(0, asset === 'USDT' ? usdtBalance : trxBalance - feeBuffer)
  const stepIndex = STEPS.indexOf(step)

  const next = () => { setErr(''); setStep(STEPS[Math.min(stepIndex + 1, STEPS.length - 1)]) }
  const back = () => { setErr(''); setStep(STEPS[Math.max(stepIndex - 1, 0)]) }

  const validateDetails = (): boolean => {
    const addr = to.trim()
    if (!addr.startsWith('T') || addr.length !== 34) { setErr('Enter a valid TRON address (starts with T, 34 chars).'); return false }
    if (addr === walletAddress) { setErr('You can’t withdraw to your own deposit address.'); return false }
    const a = Number(amount)
    if (!a || isNaN(a) || a < 1) { setErr(`Minimum withdrawal is 1 ${asset}.`); return false }
    if (a > spendable) { setErr(`Amount exceeds your available ${asset} (${fmt(spendable)}).`); return false }
    if (asset === 'USDT' && trxBalance < MIN_TRX_FOR_FEE) { setErr(`You need at least ${MIN_TRX_FOR_FEE} TRX for gas to send USDT.`); return false }
    return true
  }

  const submit = async () => {
    setSubmitting(true); setErr('')
    const a = Number(amount)
    const base: Omit<ReceiptData, 'status'> = {
      title: 'Withdrawal', asset, amount: a, direction: 'out',
      date: new Date().toISOString(),
      from: walletAddress, to: to.trim(),
    }
    try {
      const res = await fetch('/api/withdraw', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asset, network: 'tron', to_address: to.trim(), amount: a }),
      })
      const data = await res.json()
      if (!res.ok) onResult({ ...base, status: 'failed', reason: data.error || 'Withdrawal failed' })
      else onResult({ ...base, status: 'success', txHash: data.tx_hash, feeTrx: data.fee_trx ?? null, networkCode: data.network })
    } catch (e) {
      onResult({ ...base, status: 'failed', reason: (e as Error).message || 'Network error' })
    } finally {
      setSubmitting(false); onClose()
    }
  }

  const assetCard = (a: Asset, icon: string, bal: number) => {
    const on = asset === a
    return (
      <button onClick={() => setAsset(a)} className="flex items-center gap-3 p-4 rounded-2xl text-left transition-colors"
        style={{ background: on ? 'rgba(46,107,80,0.08)' : 'var(--bg-input)', border: `1.5px solid ${on ? 'var(--accent)' : 'var(--border)'}`, cursor: 'pointer' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={icon} alt="" width={32} height={32} style={{ display: 'block', flexShrink: 0 }} />
        <div className="flex-1 min-w-0">
          <p className="font-semibold">{a}</p>
          <p className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>{fmt(bal)} available</p>
        </div>
        <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0"
          style={{ border: `2px solid ${on ? 'var(--accent)' : 'var(--border)'}`, background: on ? 'var(--accent)' : 'transparent', color: '#fff', fontSize: 11 }}>{on ? '✓' : ''}</span>
      </button>
    )
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(16,30,22,0.55)', backdropFilter: 'blur(4px)' }} onClick={onClose}>
      <div className="w-full max-w-md rounded-3xl overflow-hidden relative" onClick={e => e.stopPropagation()}
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 30px 80px -30px rgba(0,0,0,0.6)', maxHeight: '92vh', overflowY: 'auto' }}>

        {/* header + stepper */}
        <div className="px-6 pt-5 pb-4" style={{ borderBottom: '1px solid var(--border)' }}>
          <div className="flex items-center justify-between mb-4">
            <p className="text-sm font-bold" style={{ letterSpacing: '0.04em' }}>Withdraw funds</p>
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

          {/* STEP 1 — asset */}
          {step === 'asset' && (
            <div className="space-y-3">
              <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Which asset do you want to withdraw?</p>
              {assetCard('USDT', '/icons/usdt.png', usdtBalance)}
              {assetCard('TRX', '/icons/tron.png', trxBalance)}
            </div>
          )}

          {/* STEP 2 — network */}
          {step === 'network' && (
            <div className="space-y-3">
              <p className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Select the destination network</p>
              <div className="flex items-center gap-3 p-4 rounded-2xl" style={{ background: 'rgba(46,107,80,0.08)', border: '1.5px solid var(--accent)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/icons/tron.png" alt="" width={32} height={32} style={{ display: 'block', flexShrink: 0 }} />
                <div className="flex-1">
                  <p className="font-semibold">TRON <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>· TRC-20</span></p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Fast & low fee</p>
                </div>
                <span className="w-5 h-5 rounded-full flex items-center justify-center" style={{ background: 'var(--accent)', color: '#fff', fontSize: 11 }}>✓</span>
              </div>
              <div className="flex items-center gap-3 p-4 rounded-2xl" style={{ background: 'var(--bg-input)', border: '1px dashed var(--border)', opacity: 0.7 }}>
                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>🌐</div>
                <div className="flex-1">
                  <p className="font-semibold text-sm" style={{ color: 'var(--text-secondary)' }}>More networks</p>
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Ethereum, BSC & more — coming soon</p>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded-md" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>Soon</span>
              </div>
            </div>
          )}

          {/* STEP 3 — details */}
          {step === 'details' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs mb-1.5" style={{ color: 'var(--text-secondary)' }}>Destination {asset} address (TRON)</label>
                <input value={to} onChange={e => setTo(e.target.value)} placeholder="T…" spellCheck={false}
                  className="w-full rounded-xl px-4 py-3 text-sm font-mono outline-none"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
              </div>
              <div>
                <label className="block text-xs mb-1.5" style={{ color: 'var(--text-secondary)' }}>Amount ({asset})</label>
                <div className="flex gap-2">
                  <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder={`min 1 ${asset}`} min="1" step="0.000001"
                    className="flex-1 rounded-xl px-4 py-3 text-sm outline-none"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
                  <button onClick={() => setAmount(spendable.toFixed(asset === 'USDT' ? 2 : 4))}
                    className="px-4 py-3 rounded-xl text-xs flex-shrink-0 font-medium"
                    style={{ background: 'rgba(46,107,80,0.08)', border: '1px solid rgba(46,107,80,0.2)', color: 'var(--accent)', cursor: 'pointer' }}>Max</button>
                </div>
                <p className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)' }}>Available: {fmt(spendable)} {asset}</p>
              </div>
              {asset === 'USDT' && trxBalance < MIN_TRX_FOR_FEE && (
                <div className="rounded-xl px-4 py-3 text-xs" style={{ background: 'rgba(199,146,38,0.08)', border: '1px solid rgba(199,146,38,0.25)', color: 'var(--gold)' }}>
                  ⚠ You need at least {MIN_TRX_FOR_FEE} TRX as gas to send USDT.
                </div>
              )}
            </div>
          )}

          {/* STEP 4 — review */}
          {step === 'review' && (
            <div className="space-y-4">
              <div className="rounded-2xl p-4" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <p className="text-[11px] mb-1" style={{ color: 'var(--text-secondary)' }}>You are sending</p>
                <div className="flex items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={asset === 'USDT' ? '/icons/usdt.png' : '/icons/tron.png'} alt="" width={22} height={22} style={{ display: 'block' }} />
                  <span className="text-2xl font-bold tabular-nums">{fmt(Number(amount))}</span>
                  <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{asset}</span>
                </div>
              </div>
              <div className="rounded-2xl px-4" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                {([
                  ['Network', 'TRON (Nile)'],
                  ['Est. network fee', `≈ ${EST_FEE_TRX[asset]} TRX (gas)`],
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
