'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminBroadcast } from '@/lib/admin/actions'
import type { AudienceCounts, Audience } from '@/lib/admin/broadcast'

const OPTIONS: { key: Audience; label: string }[] = [
  { key: 'all', label: 'All users' },
  { key: 'active', label: 'Active' },
  { key: 'creators', label: 'Creators' },
  { key: 'pro', label: 'Pro members' },
]

export default function BroadcastForm({ counts }: { counts: AudienceCounts }) {
  const router = useRouter()
  const [audience, setAudience] = useState<Audience>('all')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const target = counts[audience]

  const send = async () => {
    setErr(null); setOk(null)
    if (!title.trim() || !body.trim()) { setErr('Title and message are both required'); return }
    if (!confirm(`Send this announcement to ${target} ${OPTIONS.find((o) => o.key === audience)?.label.toLowerCase()}?`)) return
    setBusy(true)
    try {
      const r = await adminBroadcast(title, body, audience)
      if (!r.ok) { setErr(r.error); return }
      setTitle(''); setBody('')
      if (r.pending) { setOk('📨 Submitted for approval — a senior admin will review it before it sends.'); return }
      setOk(`📢 Sent to ${r.count} user(s).`)
      router.refresh()
    } catch (e: any) {
      setErr(e?.message || 'Failed to send')
    } finally { setBusy(false) }
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h"><h3>Compose announcement</h3><span>delivered to the notification feed</span></div>

      <div className="adm-field">
        <span>Audience</span>
        <div className="adm-chips">
          {OPTIONS.map((o) => (
            <button
              key={o.key}
              type="button"
              className={`adm-chip ${audience === o.key ? 'active' : ''}`}
              onClick={() => setAudience(o.key)}
            >
              {o.label}<span className="adm-chip-n">{counts[o.key]}</span>
            </button>
          ))}
        </div>
      </div>

      <label className="adm-field"><span>Title</span>
        <input className="adm-input" value={title} maxLength={120} placeholder="e.g. Scheduled maintenance tonight"
          onChange={(e) => setTitle(e.target.value)} /></label>

      <label className="adm-field"><span>Message</span>
        <textarea className="adm-input adm-textarea" rows={4} value={body} maxLength={1000}
          placeholder="Write the announcement everyone should see…" onChange={(e) => setBody(e.target.value)} />
        <span className="adm-charcount">{body.length}/1000</span>
      </label>

      {err && <div className="adm-err">{err}</div>}
      {ok && <div className="adm-ok">{ok}</div>}

      <div className="adm-modal-foot">
        <button className="adm-btn primary" disabled={busy} onClick={send}>
          {busy ? 'Sending…' : `Send to ${target} user${target === 1 ? '' : 's'}`}
        </button>
      </div>
    </div>
  )
}
