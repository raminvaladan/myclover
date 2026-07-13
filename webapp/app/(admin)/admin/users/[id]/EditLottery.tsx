'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminUpdateLottery } from '@/lib/admin/actions'
import { utcIsoToZonedInput, zonedInputToUtcIso, zoneLabel, detectTimeZone } from '@/lib/tz'

interface Props {
  lotteryId: string
  creatorId: string
  title: string
  ticketPriceUsdt: number
  endsAt: string | null
  /** creator's canonical IANA zone (Model B); null → edit in the admin's own browser zone */
  timezone: string | null
}

export default function EditLottery({ lotteryId, creatorId, title, ticketPriceUsdt, endsAt, timezone }: Props) {
  const router = useRouter()
  // Edit the draw time in the CREATOR's canonical zone (so "20:00" stays their official 20:00), or
  // the admin's own zone when the lottery predates Model B. Either way the wall-clock round-trips
  // through a KNOWN zone — never the France server zone.
  const editZone = timezone || detectTimeZone()
  const [open, setOpen] = useState(false)
  const [t, setT] = useState(title)
  const [price, setPrice] = useState(String(ticketPriceUsdt))
  const [ends, setEnds] = useState(() => utcIsoToZonedInput(endsAt, editZone))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const save = async () => {
    setBusy(true); setErr(null); setOk(null)
    try {
      const r = await adminUpdateLottery(lotteryId, creatorId, {
        title: t,
        ticketPriceUsdt: parseFloat(price),
        // Convert the wall-clock back to a UTC instant using the same zone we pre-filled with.
        endsAt: ends ? zonedInputToUtcIso(ends, editZone) : null,
      })
      if (!r.ok) { setErr(r.error); return }
      if (r.pending) { setOk('Submitted for approval — a senior admin will review it.'); return }
      setOpen(false); router.refresh()
    } catch (e: any) {
      setErr(e?.message || 'Failed')
    } finally { setBusy(false) }
  }

  return (
    <>
      <button className="adm-rowbtn" onClick={() => { setErr(null); setOk(null); setOpen(true) }}>Edit</button>
      {open && (
        <div className="adm-modal-overlay" onMouseDown={() => !busy && setOpen(false)}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="adm-modal-h"><h3>Edit lottery</h3><p>Adjust the title, ticket price, or draw time.</p></div>
            <label className="adm-field"><span>Title</span>
              <input className="adm-input" value={t} onChange={(e) => setT(e.target.value)} maxLength={120} /></label>
            <label className="adm-field"><span>Ticket price (USD)</span>
              <input className="adm-input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
            <label className="adm-field">
              <span>Draw / end time — {editZone} ({zoneLabel(editZone, endsAt)}){timezone ? ", the creator's timezone" : ""} · leave empty for none</span>
              <input className="adm-input" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} /></label>
            {err && <div className="adm-err">{err}</div>}
            {ok && <div className="adm-ok">{ok}</div>}
            <div className="adm-modal-foot">
              <button className="adm-btn ghost" disabled={busy} onClick={() => setOpen(false)}>{ok ? 'Close' : 'Cancel'}</button>
              {!ok && <button className="adm-btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}
            </div>
            <button className="adm-modal-x" onClick={() => !busy && setOpen(false)} aria-label="Close">×</button>
          </div>
        </div>
      )}
    </>
  )
}
