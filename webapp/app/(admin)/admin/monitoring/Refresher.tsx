'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Tiny client island for the System Health header: a live indicator that quietly
 * re-runs the server component on an interval, plus manual refresh + pause toggle.
 * Everything else on the page stays server-rendered.
 */
export default function Refresher({ generatedAt, intervalMs = 20000 }: { generatedAt: string; intervalMs?: number }) {
  const router = useRouter()
  const [live, setLive] = useState(true)
  const [, startTransition] = useTransition()
  const [tick, setTick] = useState(0)

  // Auto-refresh while "live".
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => startTransition(() => router.refresh()), intervalMs)
    return () => clearInterval(id)
  }, [live, intervalMs, router])

  // Re-render the "x ago" label every second.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  void tick
  const secs = Math.max(0, Math.round((Date.now() - new Date(generatedAt).getTime()) / 1000))
  const agoText = secs < 5 ? 'just now' : secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`

  return (
    <div className="mon-refresh">
      <span className={`mon-live ${live ? 'on' : ''}`} />
      <span className="mon-refresh-t">Updated {agoText}</span>
      <button type="button" className="mon-refresh-btn" onClick={() => startTransition(() => router.refresh())} title="Refresh now" aria-label="Refresh now">↻</button>
      <button type="button" className={`mon-refresh-toggle ${live ? 'on' : ''}`} onClick={() => setLive((v) => !v)} title={live ? 'Pause auto-refresh' : 'Resume auto-refresh'}>
        {live ? 'Live' : 'Paused'}
      </button>
    </div>
  )
}
