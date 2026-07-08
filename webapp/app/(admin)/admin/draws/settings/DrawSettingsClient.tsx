'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { adminSaveDrawSettings, type ActionResult } from '@/lib/admin/draw-actions'

// Local prop shape (do not import from the server-only data layer into a client component).
interface Settings {
  pointsBoostMax: number
  pointsHalfBoost: number
  userWeightCapPercent: number
  countdownSeconds: number
  updatedAt: string | null
}

const fmtCountdown = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '—'
  const m = Math.floor(s / 60)
  return m >= 1 ? `${m}m ${s % 60}s` : `${s}s`
}

export default function DrawSettingsClient({ settings }: { settings: Settings }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const [boost, setBoost] = useState(String(settings.pointsBoostMax))
  const [half, setHalf] = useState(String(settings.pointsHalfBoost))
  const [cap, setCap] = useState(String(settings.userWeightCapPercent))
  const [countdown, setCountdown] = useState(String(settings.countdownSeconds))

  const run = (fn: () => Promise<ActionResult>) => {
    setMsg(null); setBusy(true)
    start(async () => {
      try {
        const r = await fn()
        setBusy(false)
        if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
        if (r.pending) { setMsg({ kind: 'ok', text: 'Submitted for approval — a senior admin will review it.' }); return }
        setMsg({ kind: 'ok', text: 'Draw settings saved — they apply to the next lottery that seals.' })
        router.refresh()
      } catch (e) {
        setBusy(false); setMsg({ kind: 'err', text: (e as Error)?.message || 'Action failed — please try again.' })
      }
    })
  }

  const save = () => run(() => adminSaveDrawSettings({
    pointsBoostMax: Number(boost),
    pointsHalfBoost: Number(half),
    userWeightCapPercent: Number(cap),
    countdownSeconds: Number(countdown),
  }))

  return (
    <>
      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '1rem' }}>{msg.text}</div>}

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Fairness knobs</h3>
          {settings.updatedAt && <span>updated {new Date(settings.updatedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>}
        </div>

        <div className="adm-balgrid">
          <label className="adm-field">
            <span>Points boost — max multiplier (×)</span>
            <input className="adm-input" type="number" min={1} max={100} step="0.1" value={boost} onChange={(e) => setBoost(e.target.value)} />
          </label>
          <label className="adm-field">
            <span>Half-boost point (points for ½ the boost)</span>
            <input className="adm-input" type="number" min={1} step="1" value={half} onChange={(e) => setHalf(e.target.value)} />
          </label>
          <label className="adm-field">
            <span>Anti-whale cap — max % of the line per user</span>
            <input className="adm-input" type="number" min={0} max={100} step="1" value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
          <label className="adm-field">
            <span>Countdown after seal (seconds) — {fmtCountdown(Number(countdown))}</span>
            <input className="adm-input" type="number" min={0} max={86400} step="1" value={countdown} onChange={(e) => setCountdown(e.target.value)} />
          </label>
        </div>

        <button type="button" className="adm-btn primary" disabled={pending || busy} onClick={save}>
          {busy ? 'Saving…' : 'Save draw settings'}
        </button>
      </div>

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>What these do</h3></div>
        <ul className="adm-statusline" style={{ margin: 0, paddingLeft: '1.1rem', lineHeight: 1.9 }}>
          <li><b>Points boost</b> — a saturating curve gives a ticket up to this multiplier on its weight from the buyer’s points. 0 pts → 1×, ∞ → the max; it never drops below 1× (points only ever help).</li>
          <li><b>Half-boost point</b> — the points at which half the boost is reached. Higher ⇒ points matter less per point.</li>
          <li><b>Anti-whale cap</b> — no single user may hold more than this share of the weighted line (water-filling; auto-relaxes when too few distinct users). 0 disables the cap.</li>
          <li><b>Countdown</b> — the live pre-draw countdown shown after a lottery seals, before the reveal fires.</li>
        </ul>
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          Each draw <b>snapshots</b> these values when it seals, so changing them here never alters an already-sealed or past draw’s outcome or its public verification.
        </p>
      </div>
    </>
  )
}
