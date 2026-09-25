'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminUpdateLottery, adminSetLotteryPinned, adminSetLotteryHidden,
  adminDrawLottery, adminCancelLottery, type ActionResult,
} from '@/lib/admin/actions'
import { utcIsoToZonedInput, zonedInputToUtcIso, zoneLabel, detectTimeZone } from '@/lib/tz'
import { coverThumb } from '@/lib/image-url'

interface Props {
  lotteryId: string
  creatorId: string
  title: string
  description: string | null
  ticketPriceUsdt: number
  endsAt: string | null
  timezone: string | null
  coverImage: string | null
  pinned: boolean
  hidden: boolean
  status: string
}

// Mirrors lib/lottery-cover.ts (server-only, so not importable here) — checked on pick so a bad file
// is refused before it is sent. The route re-checks; this is only the early, friendlier answer.
const COVER_MAX_BYTES = 5 * 1024 * 1024
const COVER_MIME = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']

/** POST the new cover to the admin route; answers in the same shape as the Server Actions. */
async function uploadCover(lotteryId: string, file: File): Promise<ActionResult> {
  const fd = new FormData()
  fd.set('lotteryId', lotteryId)
  fd.set('file', file)
  const res = await fetch('/api/admin/lottery-cover', { method: 'POST', body: fd })
  const body = await res.json().catch(() => null) as { error?: string } | null
  return res.ok ? { ok: true } : { ok: false, error: body?.error || `Cover upload failed (${res.status})` }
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

  // The new cover waits here until Save, like every other field of the modal. Its preview is an
  // object URL, released whenever the pick changes or the component goes away.
  const coverInput = useRef<HTMLInputElement>(null)
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const coverPreview = useMemo(() => (coverFile ? URL.createObjectURL(coverFile) : null), [coverFile])
  useEffect(() => () => { if (coverPreview) URL.revokeObjectURL(coverPreview) }, [coverPreview])
  const shownCover = coverPreview || coverThumb(props.coverImage, { size: 480 })

  const pickCover = (f: File | undefined) => {
    if (!f) return
    if (f.size > COVER_MAX_BYTES) { setErr('Image must be up to 5 MB'); return }
    if (!COVER_MIME.includes(f.type)) { setErr('Use PNG, JPG, WEBP or GIF'); return }
    setErr(null); setCoverFile(f)
  }

  // Only the cover changed ⇒ upload it and nothing else. Re-sending the untouched details would log
  // a no-op `lottery.edit`, and for an approval-level admin queue one for a senior admin to review.
  const detailsChanged = title !== props.title || desc !== (props.description || '')
    || price !== String(props.ticketPriceUsdt) || ends !== utcIsoToZonedInput(props.endsAt, editZone)

  const openEdit = () => { setErr(null); setOk(null); setCoverFile(null); setEdit(true) }
  const closeEdit = () => { setCoverFile(null); setEdit(false) }

  const run = async (key: string, fn: () => Promise<ActionResult>, onOk?: () => void) => {
    setBusy(key); setErr(null); setOk(null)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error); return }
      // approval-level admin: queued, not applied — close any modal and surface the pending notice
      if (r.pending) { onOk?.(); setOk('Submitted for approval — a senior admin will review it.'); return }
      onOk?.(); router.refresh()
    } catch (e) { setErr((e instanceof Error && e.message) || 'Failed') } finally { setBusy(null) }
  }

  return (
    <>
      <div className="adm-actbar">
        <span className="adm-actbar-l">Manage</span>
        <button className="adm-actbtn" onClick={openEdit}>Edit details &amp; cover</button>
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
        <div className="adm-modal-overlay" onMouseDown={() => !busy && closeEdit()}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="adm-modal-h"><h3>Edit lottery</h3><p>Cover image, title, description, ticket price and draw time.</p></div>
            <div className="adm-field">
              <span>Cover image</span>
              <div className="adm-cover-edit">
                <div className="adm-cover-thumb">
                  {shownCover
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={shownCover} alt={coverFile ? 'New cover (not saved yet)' : 'Current cover'} />
                    : <span>No cover</span>}
                </div>
                <div className="adm-cover-side">
                  <input ref={coverInput} type="file" accept={COVER_MIME.join(',')} hidden
                    onChange={(e) => { pickCover(e.target.files?.[0]); e.target.value = '' }} />
                  <button type="button" className="adm-btn ghost sm" disabled={!!busy} onClick={() => coverInput.current?.click()}>
                    {props.coverImage || coverFile ? 'Change image…' : 'Choose image…'}
                  </button>
                  {coverFile && (
                    <button type="button" className="adm-cover-undo" disabled={!!busy} onClick={() => setCoverFile(null)}>
                      Keep the current one
                    </button>
                  )}
                  <small>{coverFile
                    ? `${coverFile.name} — saved when you press Save`
                    : 'PNG, JPG, WEBP or GIF · up to 5 MB · 1600×838 (1.91:1) fits the cards best'}</small>
                </div>
              </div>
            </div>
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
              <button className="adm-btn ghost" disabled={!!busy} onClick={closeEdit}>Cancel</button>
              <button className="adm-btn primary" disabled={!!busy}
                onClick={() => run('edit', async () => {
                  // The cover goes first: it is the step likeliest to be refused (size, format,
                  // permission), and a refusal then leaves the details untouched as well.
                  if (coverFile) {
                    const up = await uploadCover(props.lotteryId, coverFile)
                    if (!up.ok) return up
                    setCoverFile(null)
                    if (!detailsChanged) return up
                  }
                  const details = () => adminUpdateLottery(props.lotteryId, props.creatorId, {
                    title, description: desc, ticketPriceUsdt: parseFloat(price),
                    // Convert the wall-clock back to UTC using the creator's zone (see EditLottery) —
                    // a known zone, never the France server zone.
                    endsAt: ends ? zonedInputToUtcIso(ends, editZone) : null,
                  })
                  if (!coverFile) return details()
                  // The cover is already live here, so a refusal OR a throw must say so — a bare error
                  // would read as "nothing was saved" and invite a second upload of the same image.
                  const r = await details().catch((e): ActionResult => ({ ok: false, error: (e instanceof Error && e.message) || 'Failed' }))
                  if (!r.ok) { router.refresh(); return { ok: false, error: `Cover saved, but the details were not: ${r.error}` } }
                  return r
                },
                () => setEdit(false))}>
                {busy === 'edit' ? 'Saving…' : 'Save'}
              </button>
            </div>
            <button className="adm-modal-x" onClick={() => !busy && closeEdit()} aria-label="Close">×</button>
          </div>
        </div>
      )}
    </>
  )
}
