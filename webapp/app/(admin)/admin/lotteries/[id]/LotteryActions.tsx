'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminUpdateLottery, adminSetLotteryPinned, adminSetLotteryHidden,
  adminDrawLottery, adminCancelLottery, type ActionResult,
} from '@/lib/admin/actions'
import { utcIsoToZonedInput, zonedInputToUtcIso, zoneLabel, detectTimeZone } from '@/lib/tz'

interface Props {
  lotteryId: string
  creatorId: string
  title: string
  description: string | null
  ticketPriceUsdt: number
  endsAt: string | null
  timezone: string | null
  pinned: boolean
  hidden: boolean
  status: string
}

export default function LotteryActions(props: Props) {
  const router = useRouter()
  // Draw time is edited in the creator's canonical zone (Model B), or the admin's own zone for
  // pre-Model-B lotteries — always a KNOWN zone, never the France server zone.
  const editZone = props.timezone || detectTimeZone()
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [edit, setEdit] = useState(false)

  const [title, setTitle] = useState(props.title)
  const [desc, setDesc] = useState(props.description || '')
  const [price, setPrice] = useState(String(props.ticketPriceUsdt))
  const [ends, setEnds] = useState(() => utcIsoToZonedInput(props.endsAt, editZone))

  const run = async (key: string, fn: () => Promise<ActionResult>, onOk?: () => void) => {
    setBusy(key); setErr(null); setOk(null)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error); return }
      // approval-level admin: queued, not applied — close any modal and surface the pending notice
      if (r.pending) { onOk?.(); setOk('Submitted for approval — a senior admin will review it.'); return }
      onOk?.(); router.refresh()
    } catch (e: any) { setErr(e?.message || 'Failed') } finally { setBusy(null) }
  }

  return (
    <>
      <div className="adm-actbar">
        <span className="adm-actbar-l">Manage</span>
        <button className="adm-actbtn" onClick={() => { setErr(null); setOk(null); setEdit(true) }}>Edit details</button>
        <button className="adm-actbtn" disabled={!!busy}
          onClick={() => run('pin', () => adminSetLotteryPinned(props.lotteryId, !props.pinned))}>
          {props.pinned ? '📌 Unpin from top' : '📌 Pin to top'}
        </button>
        <button className="adm-actbtn" disabled={!!busy}
          onClick={() => run('hide', () => adminSetLotteryHidden(props.lotteryId, !props.hidden))}>
          {props.hidden ? '👁 Unhide (show publicly)' : '🚫 Hide from public'}
        </button>
      </div>

      {(props.status === 'active' || props.status === 'drawing' || props.status === 'draft') && (
        <div className="adm-actbar">
          <span className="adm-actbar-l danger">Lifecycle</span>
          {(props.status === 'active' || props.status === 'drawing') && (
            <button className="adm-actbtn" disabled={!!busy}
              onClick={() => {
                if (!confirm('Run the draw NOW? Winners are picked (provably-fair) and paid on-chain. This cannot be undone.')) return
                run('draw', () => adminDrawLottery(props.lotteryId))
              }}>
              {busy === 'draw' ? 'Drawing…' : '🎲 Force draw now'}
            </button>
          )}
          {(props.status === 'draft' || props.status === 'active') && (
            <button className="adm-actbtn" disabled={!!busy}
              onClick={() => {
                if (!confirm('Cancel this lottery? (Only works if it has no participants.)')) return
                run('cancel', () => adminCancelLottery(props.lotteryId))
              }}>
              {busy === 'cancel' ? 'Cancelling…' : '✕ Cancel lottery'}
            </button>
          )}
        </div>
      )}
      {err && !edit && <div className="adm-err adm-mb">{err}</div>}
      {ok && !edit && <div className="adm-ok adm-mb">{ok}</div>}

      {edit && (
        <div className="adm-modal-overlay" onMouseDown={() => !busy && setEdit(false)}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="adm-modal-h"><h3>Edit lottery</h3><p>Title, description, ticket price and draw time.</p></div>
            <label className="adm-field"><span>Title</span>
              <input className="adm-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="adm-field"><span>Description</span>
              <textarea className="adm-input adm-textarea" rows={3} value={desc} maxLength={2000} onChange={(e) => setDesc(e.target.value)} /></label>
            <label className="adm-field"><span>Ticket price (USD)</span>
              <input className="adm-input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
            <label className="adm-field"><span>Draw / end time — {editZone} ({zoneLabel(editZone, props.endsAt)}){props.timezone ? ", the creator's timezone" : ""}</span>
              <input className="adm-input" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} /></label>
            {err && <div className="adm-err">{err}</div>}
            <div className="adm-modal-foot">
              <button className="adm-btn ghost" disabled={!!busy} onClick={() => setEdit(false)}>Cancel</button>
              <button className="adm-btn primary" disabled={!!busy}
                onClick={() => run('edit',
                  () => adminUpdateLottery(props.lotteryId, props.creatorId, {
                    title, description: desc, ticketPriceUsdt: parseFloat(price),
                    // Convert the wall-clock back to UTC using the creator's zone (see EditLottery) —
                    // a known zone, never the France server zone.
                    endsAt: ends ? zonedInputToUtcIso(ends, editZone) : null,
                  }),
                  () => setEdit(false))}>
                {busy === 'edit' ? 'Saving…' : 'Save'}
              </button>
            </div>
            <button className="adm-modal-x" onClick={() => !busy && setEdit(false)} aria-label="Close">×</button>
          </div>
        </div>
      )}
    </>
  )
}
