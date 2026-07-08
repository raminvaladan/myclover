'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminForceReveal, adminRetryPayouts, type ActionResult } from '@/lib/admin/draw-actions'

/**
 * Draw-lifecycle controls (Phase 6). Every action is capability-gated server-side (lotteries.lifecycle):
 * an approval-level admin's click is queued for a senior admin, so the button just reports "submitted for
 * approval". Buttons are shown only when they make sense for the current draw status.
 */
export default function DrawControls({ lotteryId, status, pendingClaims }: { lotteryId: string; status: string; pendingClaims: number }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const run = async (key: string, fn: () => Promise<ActionResult>, confirmText: string) => {
    if (!confirm(confirmText)) return
    setBusy(key); setMsg(null)
    try {
      const r = await fn()
      if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
      if (r.pending) { setMsg({ kind: 'ok', text: 'Submitted for approval — a senior admin will review it.' }); return }
      setMsg({ kind: 'ok', text: 'Done.' }); router.refresh()
    } catch (e: any) {
      setMsg({ kind: 'err', text: e?.message || 'Action failed — please try again.' })
    } finally { setBusy(null) }
  }

  const canReveal = status === 'sealed' || status === 'drawing'
  const canRetry = status === 'completed' && pendingClaims > 0
  if (!canReveal && !canRetry) return null

  return (
    <div className="adm-actbar">
      <span className="adm-actbar-l danger">Controls</span>

      {status === 'sealed' && (
        <button className="adm-actbtn" disabled={!!busy}
          onClick={() => run('reveal',
            () => adminForceReveal(lotteryId),
            'Reveal NOW, skipping the countdown? Winners are drawn (provably-fair, from the sealed line) and paid on-chain. This starts the live show immediately.')}>
          {busy === 'reveal' ? 'Revealing…' : '⚡ Force reveal now'}
        </button>
      )}

      {status === 'drawing' && (
        <button className="adm-actbtn" disabled={!!busy}
          onClick={() => run('reveal',
            () => adminForceReveal(lotteryId),
            'Recover this stuck draw? Re-runs the reveal + payouts. Safe & idempotent — already-paid winners are skipped.')}>
          {busy === 'reveal' ? 'Recovering…' : '🔧 Recover / re-run reveal'}
        </button>
      )}

      {canRetry && (
        <button className="adm-actbtn" disabled={!!busy}
          onClick={() => run('retry',
            () => adminRetryPayouts(lotteryId),
            `Retry ${pendingClaims} pending prize payout(s)? Pays each winner who now has a wallet on the lottery's chain. Double-pay-safe.`)}>
          {busy === 'retry' ? 'Paying…' : `💸 Retry ${pendingClaims} pending payout${pendingClaims === 1 ? '' : 's'}`}
        </button>
      )}

      {msg && <span className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginLeft: '.6rem' }}>{msg.text}</span>}
    </div>
  )
}
