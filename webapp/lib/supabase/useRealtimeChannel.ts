'use client'

import { useCallback, useEffect, useRef } from 'react'
import { createClient, authedRealtime } from './client'

export interface PgPayload<T = Record<string, unknown>> {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE'
  new: T
  old: Partial<T>
}

export interface PgBinding<T = Record<string, unknown>> {
  event: 'INSERT' | 'UPDATE' | 'DELETE' | '*'
  table: string
  schema?: string
  filter?: string
  handler: (payload: PgPayload<T>) => void
}

// `RealtimeChannel.on()` is overloaded per event type and the generic fights a runtime-built
// filter, so the binding call is made through this minimal shape instead.
interface OnlyOn {
  on: (type: 'postgres_changes', filter: Record<string, unknown>, cb: (p: PgPayload) => void) => unknown
}

// Channel topics are reused by realtime-js: `client.channel(name)` hands back an EXISTING channel
// when one with that topic is still registered. Binding to an already-joined channel adds callbacks
// the server was never told about, so they never fire. A per-attempt suffix makes that impossible.
let channelSeq = 0

/**
 * A postgres_changes subscription that survives what a bare `.subscribe()` does not: a dropped
 * socket, a rejected/expired JWT, a laptop that slept. `.subscribe()` with no status callback fails
 * silently — the channel parks in CHANNEL_ERROR and that surface is dead until a full page reload,
 * which is precisely what "I have to refresh to see it" looks like from the outside.
 *
 * `onResync` runs after every RE-subscribe (never the first one). Realtime has no replay: whatever
 * changed while the channel was down is gone, so the caller must refetch its state there.
 */
export function useRealtimeChannel<T = Record<string, unknown>>(
  name: string,
  enabled: boolean,
  bindings: PgBinding<T>[],
  onResync?: () => void,
) {
  // Handlers are rebuilt on every render; holding them in a ref means the channel is created once
  // per mount instead of being torn down and re-joined whenever the parent re-renders. Written in an
  // effect rather than during render, and declared FIRST so it lands before the subscribe effect.
  const bindingsRef = useRef(bindings)
  const resyncRef = useRef(onResync)
  useEffect(() => { bindingsRef.current = bindings; resyncRef.current = onResync })

  useEffect(() => {
    if (!enabled) return
    const supabase = createClient()
    let ch: ReturnType<typeof supabase.channel> | null = null
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | null = null
    let generation = 0
    let attempts = 0
    let everSubscribed = false

    const connect = async () => {
      const gen = ++generation
      // setAuth before EVERY join, not just the first: a re-join after a token refresh has to carry
      // the new JWT, or the channel comes back as anon and RLS hides every row it should see.
      await authedRealtime(supabase)
      if (cancelled || gen !== generation) return

      const chan = supabase.channel(`${name}-${++channelSeq}`)
      bindingsRef.current.forEach((b, i) => {
        ;(chan as unknown as OnlyOn).on(
          'postgres_changes',
          { event: b.event, schema: b.schema ?? 'public', table: b.table, ...(b.filter ? { filter: b.filter } : {}) },
          p => bindingsRef.current[i]?.handler(p as PgPayload<T>),
        )
      })
      ch = chan

      chan.subscribe((status, err) => {
        if (cancelled || gen !== generation) return
        if (status === 'SUBSCRIBED') {
          attempts = 0
          if (everSubscribed) resyncRef.current?.()
          everSubscribed = true
          return
        }
        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return
        if (retry) return
        // Realtime kills the channel the moment the JWT expires ("InvalidJWTToken: Token has
        // expired"). Simply re-reading the session is not enough to recover: getSession() only
        // refreshes once the *client's* clock says the token is stale, so on a machine whose clock
        // runs behind the server the token is dead for minutes before the client will admit it.
        // Force the refresh when the server tells us the token is the problem.
        const jwtProblem = /jwt|token/i.test(String(err ?? ''))
        const delay = Math.min(30_000, 1_000 * 2 ** attempts++)
        retry = setTimeout(async () => {
          retry = null
          if (cancelled || gen !== generation) return
          if (jwtProblem) { try { await supabase.auth.refreshSession() } catch { } }
          if (cancelled || gen !== generation) return
          generation++ // orphan the dead channel's callbacks before touching it
          const dead = ch
          ch = null
          // Await the removal: removeChannel() is async, and rebuilding before it settles is what
          // hands back the half-torn-down channel described above.
          if (dead) { try { await supabase.removeChannel(dead) } catch { } }
          if (!cancelled) connect()
        }, delay)
      })
    }

    connect()

    return () => {
      cancelled = true
      generation++
      if (retry) clearTimeout(retry)
      if (ch) supabase.removeChannel(ch)
    }
  }, [name, enabled])
}

/**
 * Refetch when the user comes back. A backgrounded tab gets its timers throttled and its socket
 * dropped by proxies well before the app notices, so returning to a sleeping tab is the other way
 * a surface ends up stale with no error anywhere.
 */
export function useResyncOnVisible(enabled: boolean, resync: () => void, minGapMs = 5_000) {
  const resyncRef = useRef(resync)
  useEffect(() => { resyncRef.current = resync })
  const lastRef = useRef(0)

  const fire = useCallback(() => {
    const now = Date.now()
    if (now - lastRef.current < minGapMs) return
    lastRef.current = now
    resyncRef.current()
  }, [minGapMs])

  useEffect(() => {
    if (!enabled) return
    const onVisible = () => { if (document.visibilityState === 'visible') fire() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', fire)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', fire)
      window.removeEventListener('focus', onVisible)
    }
  }, [enabled, fire])
}
