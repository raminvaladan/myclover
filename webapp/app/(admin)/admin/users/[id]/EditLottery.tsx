'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminUpdateLottery } from '@/lib/admin/actions'

interface Props {
  lotteryId: string
  creatorId: string
  title: string
  ticketPriceUsdt: number
  endsAt: string | null
}

/** ISO → value for <input type="datetime-local"> (local time, no seconds). */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function EditLottery({ lotteryId, creatorId, title, ticketPriceUsdt, endsAt }: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [t, setT] = useState(title)
  const [price, setPrice] = useState(String(ticketPriceUsdt))
  const [ends, setEnds] = useState(toLocalInput(endsAt))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const save = async () => {
    setBusy(true); setErr(null); setOk(null)
    try {
      const r = await adminUpdateLottery(lotteryId, creatorId, {
        title: t,
        ticketPriceUsdt: parseFloat(price),
        // Convert the naked datetime-local value to a UTC instant HERE, in the admin's own
        // browser — the same zone toLocalInput() used to pre-fill the field — so it round-trips
        // correctly. Never send the raw wall-clock: the server would reinterpret it in its own
        // timezone (the host is in France), shifting the draw time by the admin↔Paris offset.
        endsAt: ends ? new Date(ends).toISOString() : null,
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
            <label className="adm-field"><span>Draw / end time (leave empty for none)</span>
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
