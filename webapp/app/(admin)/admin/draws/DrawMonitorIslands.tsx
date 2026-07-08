'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Small client islands for the draw control room. The monitor pages stay server-rendered; these only add
 * a live-updating header (quiet auto-refresh + manual + pause) and a ticking countdown for sealed draws.
 */

export function Refresher({ intervalMs = 15000 }: { intervalMs?: number }) {
  const router = useRouter()
  const [live, setLive] = useState(true)
  const [, startTransition] = useTransition()

  useEffect(() => {
    if (!live) return
    const id = setInterval(() => startTransition(() => router.refresh()), intervalMs)
    return () => clearInterval(id)
  }, [live, intervalMs, router])

  return (
    <div className="mon-refresh">
      <span className={`mon-live ${live ? 'on' : ''}`} />
      <button type="button" className="mon-refresh-btn" onClick={() => startTransition(() => router.refresh())} title="Refresh now" aria-label="Refresh now">↻</button>
      <button type="button" className={`mon-refresh-toggle ${live ? 'on' : ''}`} onClick={() => setLive((v) => !v)} title={live ? 'Pause auto-refresh' : 'Resume auto-refresh'}>
        {live ? 'Live' : 'Paused'}
      </button>
    </div>
  )
}

/** Live "draws in 4m 32s" / "due" countdown to a target time. Ticks every second, client-only. */
export function Countdown({ target }: { target: string | null }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  if (!target) return <span className="muted">—</span>
  const ms = new Date(target).getTime() - Date.now()
  if (isNaN(ms)) return <span className="muted">—</span>
  if (ms <= 0) return <span style={{ color: 'var(--gold)', fontWeight: 600 }}>due — revealing…</span>

  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const label = m >= 1 ? `${m}m ${s % 60}s` : `${s}s`
  return <span style={{ fontWeight: 600 }} className="mono">in {label}</span>
}
