'use client'

/**
 * Live Glass Draw data layer. Bootstraps from GET /api/lottery/:id/draw, then keeps up with the paced
 * reveal over Supabase Realtime (INSERTs on public.lottery_draw_events, filtered to this lottery) —
 * mirroring the app's existing realtime idiom (Header notifications / admin alerts). A gentle poll is
 * kept as a fallback so the show still advances if a realtime frame is missed.
 *
 * Phase is derived from the EVENT timeline, not the DB status: the reveal persists (status→completed)
 * up front, but the show is emitted second-by-second afterwards, so only `show_complete` means "done".
 * The secret seeds are surfaced to the UI only once the show truly completes.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import {
  parsePlaceResult,
  parsePlaceStart,
  type DrawEventRow,
  type DrawStateResponse,
  type DrawViewModel,
  type RevealedPlace,
} from './types'

interface RawState {
  status: string
  drawScheduledAt: string | null
  winnerCount: number
  commitment: string | null
  participantsHash: string | null
  beacon: { network: string | null; block_height: number | null; block_hash: string | null }
  serverSeed: string | null
  masterSeed: string | null
  events: Map<number, DrawEventRow>
}

function mergeEvents(list: DrawEventRow[], base?: Map<number, DrawEventRow>): Map<number, DrawEventRow> {
  const m = base ? new Map(base) : new Map<number, DrawEventRow>()
  for (const e of list) if (e && typeof e.seq === 'number') m.set(e.seq, e)
  return m
}

export function useDrawState(
  lotteryId: string,
  opts?: { onComplete?: () => void },
): { vm: DrawViewModel | null; loading: boolean } {
  const [raw, setRaw] = useState<RawState | null>(null)
  const [loading, setLoading] = useState(true)
  const onComplete = opts?.onComplete
  const alive = useRef(true)
  const firedComplete = useRef(false)

  const apply = useCallback((data: DrawStateResponse) => {
    setRaw(prev => ({
      status: data.status,
      drawScheduledAt: data.draw_scheduled_at,
      winnerCount: data.winner_count ?? 0,
      commitment: data.commitment,
      participantsHash: data.participants_hash,
      beacon: data.beacon ?? { network: null, block_height: null, block_hash: null },
      serverSeed: data.server_seed,
      masterSeed: data.master_seed,
      events: mergeEvents(data.events ?? [], prev?.events),
    }))
  }, [])

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch(`/api/lottery/${lotteryId}/draw`, { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as DrawStateResponse
      if (alive.current) apply(data)
    } catch {
      /* transient — the poll / realtime will retry */
    }
  }, [lotteryId, apply])

  // bootstrap (loading starts true from useState; the poll/realtime keep it fresh afterwards)
  useEffect(() => {
    alive.current = true
    fetchState().finally(() => {
      if (alive.current) setLoading(false)
    })
    return () => {
      alive.current = false
    }
  }, [fetchState])

  // realtime — one paced event at a time
  useEffect(() => {
    const supabase = createClient()
    const ch = supabase
      .channel(`draw-${lotteryId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'lottery_draw_events', filter: `lottery_id=eq.${lotteryId}` },
        payload => {
          const row = payload.new as DrawEventRow
          setRaw(prev => (prev ? { ...prev, events: mergeEvents([row], prev.events) } : prev))
          // first event → refetch to pick up the resolved beacon hash; last event → refetch for the seeds
          if (row.type === 'show_start') void fetchState()
          if (row.type === 'show_complete') {
            setTimeout(() => void fetchState(), 1500)
            setTimeout(() => void fetchState(), 4000)
          }
        },
      )
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [lotteryId, fetchState])

  const vm = useMemo<DrawViewModel | null>(() => {
    if (!raw) return null
    const events = [...raw.events.values()].sort((a, b) => a.seq - b.seq)
    const hasStart = events.some(e => e.type === 'show_start')
    const hasComplete = events.some(e => e.type === 'show_complete')

    const starts = new Map<number, number>() // place → digitWidth
    for (const e of events) {
      if (e.type === 'place_start') {
        const p = parsePlaceStart(e.payload)
        starts.set(p.place, p.digitWidth)
      }
    }
    const results: RevealedPlace[] = events
      .filter(e => e.type === 'place_result')
      .map(e => parsePlaceResult(e.payload))
    const resultPlaces = new Set(results.map(r => r.place))

    // Phase from the event timeline (see file header — DB status flips to completed early).
    let phase: DrawViewModel['phase']
    if (hasComplete) phase = 'complete'
    else if (hasStart || raw.status === 'drawing') phase = 'live'
    else if (raw.status === 'completed') phase = 'complete'
    else phase = 'countdown'

    let spinning: DrawViewModel['spinning'] = null
    if (phase === 'live') {
      const open = [...starts.entries()].filter(([p]) => !resultPlaces.has(p)).sort((a, b) => b[0] - a[0])
      if (open.length) spinning = { place: open[0][0], digitWidth: open[0][1] }
    }

    const revealed = results.sort((a, b) => a.place - b.place)
    const complete = phase === 'complete'
    const hasShow =
      phase === 'countdown' ? !!raw.commitment : phase === 'live' ? true : events.length > 0 || !!raw.commitment

    return {
      hasShow,
      phase,
      drawScheduledAt: raw.drawScheduledAt,
      winnerCount: raw.winnerCount || revealed.length,
      spinning,
      revealed,
      fair: {
        commitment: raw.commitment,
        participantsHash: raw.participantsHash,
        beacon: raw.beacon,
        // withhold the seeds from the UI until the show is truly over
        serverSeed: complete ? raw.serverSeed : null,
        masterSeed: complete ? raw.masterSeed : null,
      },
    }
  }, [raw])

  // fallback poll while the show is still running (realtime is the primary path)
  useEffect(() => {
    if (!vm) return
    const done = vm.phase === 'complete' && (!!vm.fair.serverSeed || raw?.events.size === 0)
    if (done) return
    const id = setInterval(() => void fetchState(), 6000)
    return () => clearInterval(id)
  }, [vm, raw?.events.size, fetchState])

  // let the host page refresh (winners card, status) once, when the show completes
  useEffect(() => {
    if (vm?.phase === 'complete' && !firedComplete.current) {
      firedComplete.current = true
      onComplete?.()
    }
  }, [vm?.phase, onComplete])

  return { vm, loading }
}
