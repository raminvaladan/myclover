'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { adminBanUserComments } from '@/lib/admin/comment-actions'

/** Convert a Date to a `YYYY-MM-DDTHH:mm` string in the browser's local zone. */
function toLocalInput(d: Date): string {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

const PRESETS: { label: string; ms: number }[] = [
  { label: '1 hour', ms: 3_600_000 },
  { label: '24 hours', ms: 86_400_000 },
  { label: '7 days', ms: 7 * 86_400_000 },
  { label: '30 days', ms: 30 * 86_400_000 },
]

export default function BanCommentModal({
  user, onClose,
}: {
  user: { id: string; name: string }
  onClose: () => void
}) {
  const router = useRouter()
  const [until, setUntil] = useState('')
  const [reason, setReason] = useState('')
  const [active, setActive] = useState<number | null>(null)
  const [pending, start] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const pickPreset = (ms: number) => {
    setActive(ms)
    setUntil(toLocalInput(new Date(Date.now() + ms)))
  }

  const submit = () => {
    setErr(null); setOk(null)
    if (!until) { setErr('Choose how long the mute should last'); return }
    start(async () => {
      // datetime-local has no zone → parsed as local; send absolute ISO
      const iso = new Date(until).toISOString()
      const r = await adminBanUserComments(user.id, iso, reason)
      if (!r.ok) { setErr(r.error); return }
      if (r.pending) { setOk('Submitted for approval — a senior admin will review it.'); return }
      onClose(); router.refresh()
    })
  }

  return (
    <div className="adm-modal-overlay" onClick={onClose}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <button className="adm-modal-x" onClick={onClose} aria-label="Close">×</button>
        <div className="adm-modal-h">
          <h3>Mute from commenting</h3>
          <p>{user.name} won’t be able to post comments or replies until the time below.</p>
        </div>

        {err && <div className="adm-err adm-mb">{err}</div>}
        {ok && <div className="adm-ok adm-mb">{ok}</div>}

        <div className="adm-field">
          <span>Duration</span>
          <div className="adm-banchips">
            {PRESETS.map((p) => (
              <button
                key={p.ms}
                type="button"
                className={`adm-chip ${active === p.ms ? 'active' : ''}`}
                onClick={() => pickPreset(p.ms)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <label className="adm-field">
          <span>Muted until (you can fine-tune)</span>
          <input
            type="datetime-local"
            className="adm-input"
            value={until}
            min={toLocalInput(new Date())}
            onChange={(e) => { setUntil(e.target.value); setActive(null) }}
          />
        </label>

        <label className="adm-field">
          <span>Reason (optional — shown to admins only)</span>
          <input
            className="adm-input"
            value={reason}
            maxLength={200}
            placeholder="e.g. repeated spam links"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>

        <div className="adm-modal-foot">
          {ok ? (
            <button type="button" className="adm-btn primary" onClick={onClose}>Done</button>
          ) : (
            <>
              <button type="button" className="adm-btn ghost" onClick={onClose} disabled={pending}>Cancel</button>
              <button type="button" className="adm-btn danger" onClick={submit} disabled={pending}>
                {pending ? 'Muting…' : 'Mute user'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
