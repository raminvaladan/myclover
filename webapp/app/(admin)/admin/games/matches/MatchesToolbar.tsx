'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

/* ═══════════════════════ filters ═══════════════════════ */

const CHIPS: { key: string; label: string; countKey?: string }[] = [
  { key: 'live', label: 'In progress', countKey: 'live' },
  { key: 'disputed', label: 'Disputed', countKey: 'disputed' },
  { key: 'open', label: 'Waiting', countKey: 'open' },
  { key: 'recent', label: 'Ended' },
  { key: 'all', label: 'All', countKey: 'all' },
]

export function MatchesToolbar({
  filter, q, counts,
}: {
  filter: string
  q: string
  counts: Record<string, number>
}) {
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()

  const update = (key: string, value: string) => {
    const u = new URLSearchParams(sp.toString())
    if (!value || (key === 'filter' && value === 'live')) u.delete(key)
    else u.set(key, value)
    u.delete('page')
    router.push(`${pathname}${u.toString() ? `?${u}` : ''}`)
  }

  return (
    <div className="adm-toolbar">
      {CHIPS.map((c) => (
        <button key={c.key} className={`adm-chip ${filter === c.key ? 'active' : ''}`} onClick={() => update('filter', c.key)}>
          {c.label}
          {c.countKey && counts[c.countKey] != null && <span className="adm-chip-n">{counts[c.countKey]}</span>}
        </button>
      ))}
      <input
        className="adm-input"
        style={{ maxWidth: 340 }}
        defaultValue={q}
        placeholder="Paste a match id…"
        onKeyDown={(e) => { if (e.key === 'Enter') update('q', (e.target as HTMLInputElement).value.trim()) }}
      />
    </div>
  )
}

/* ═══════════════════════ presence ═══════════════════════ */

/**
 * Presence is the API process's own table of open sockets — see `MatchPresence` and
 * `AdminGamesController`. It is not in Postgres and it must not be: a row saying "both connected"
 * survives the restart that made it false.
 *
 * So it arrives here the only honest way — polled from the API, with `null` meaning *we have not been
 * told*, rendered differently from `false` (we asked, nobody is there). A dot that claims "offline"
 * because a fetch failed is exactly the kind of thing an operator would act on.
 */
type Snapshot = Record<string, string[]> | null

let snapshot: Snapshot = null
const listeners = new Set<() => void>()
const read = () => snapshot
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
function publish(next: Snapshot) { snapshot = next; for (const l of listeners) l() }

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
const POLL_MS = 10_000

export function PresenceProbe({ matchIds }: { matchIds: string[] }) {
  const key = matchIds.join(',')
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    if (!key) { publish({}); return }

    const poll = async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession()
        if (!session?.access_token) throw new Error('no session')
        const res = await fetch(`${API_BASE}/api/v1/admin/games/presence?ids=${encodeURIComponent(key)}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        if (!alive.current) return
        publish(await res.json())
        setError(null)
      } catch (e) {
        if (!alive.current) return
        // Leave the last known snapshot in place but say the reading is stale, rather than repainting
        // every seat as offline because one request lost a race with a deploy.
        setError((e as Error)?.message || 'unavailable')
      }
    }

    poll()
    const t = setInterval(poll, POLL_MS)
    return () => { alive.current = false; clearInterval(t) }
  }, [key])

  if (!error) return null
  return (
    <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
      Connection status is unavailable right now ({error}) — the rest of this page is read from the database and is current.
    </p>
  )
}

/** One seat's connection light. `null` (unknown) is a real, distinct state and is drawn as one. */
export function SeatDot({ matchId, userId, live }: { matchId: string; userId: string | null; live: boolean }) {
  const snap = useSyncExternalStore(subscribe, read, () => null)
  if (!userId || !live) return <span className="adm-dot idle" title="Not applicable — this seat is not in a running match" />
  const seats = snap?.[matchId]
  if (!snap || seats === undefined) return <span className="adm-dot unknown" title="Connection status not loaded yet" />
  const on = seats.includes(userId)
  return <span className={`adm-dot ${on ? 'on' : 'off'}`} title={on ? 'Connected' : 'Not connected — the clock still decides the game'} />
}
