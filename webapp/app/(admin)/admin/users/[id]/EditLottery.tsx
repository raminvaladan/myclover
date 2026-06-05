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

  const save = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await adminUpdateLottery(lotteryId, creatorId, {
        title: t,
        ticketPriceUsdt: parseFloat(price),
        endsAt: ends ? ends : null,
      })
      if (!r.ok) { setErr(r.error); return }
      setOpen(false); router.refresh()
    } catch (e: any) {
      setErr(e?.message || 'Failed')
    } finally { setBusy(false) }
  }

  return (
    <>
      <button className="adm-rowbtn" onClick={() => setOpen(true)}>Edit</button>
      {open && (
        <div className="adm-modal-overlay" onMouseDown={() => !busy && setOpen(false)}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="adm-modal-h"><h3>Edit lottery</h3><p>Adjust the title, ticket price, or draw time.</p></div>
            <label className="adm-field"><span>Title</span>
              <input className="adm-input" value={t} onChange={(e) => setT(e.target.value)} maxLength={120} /></label>
            <label className="adm-field"><span>Ticket price (USDT)</span>
              <input className="adm-input" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
            <label className="adm-field"><span>Draw / end time (leave empty for none)</span>
              <input className="adm-input" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} /></label>
            {err && <div className="adm-err">{err}</div>}
            <div className="adm-modal-foot">
              <button className="adm-btn ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <button className="adm-btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
            <button className="adm-modal-x" onClick={() => !busy && setOpen(false)} aria-label="Close">×</button>
          </div>
        </div>
      )}
    </>
  )
}
