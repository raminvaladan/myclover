// Tiny TTL cache with single-flight dedup, keyed by string.
//
// L1 — process-local Map (always on): collapses repeated reads so many concurrent
// viewers and pollers don't each hit Supabase / the Go wallet service / TronGrid.
// A lottery page open in 50 tabs becomes ~1 upstream call per TTL window, not 50.
//
// L2 — shared Redis (scale-topology Phase 4, OPT-IN per cache): pass a `namespace`
// and set REDIS_URL, and instances ALSO share entries via Redis under
// `cache:<namespace>:<key>` — so the clustered clover-web instances warm one cache,
// not N. Values must be JSON-serializable. L1 freshness is derived from the L2
// entry's remaining PTTL, so the END-TO-END staleness bound stays ttlMs even when
// an instance picks a value up from Redis late in its life. Redis is best-effort:
// unset/down → identical to the original process-local behaviour.
//
// Freshness: pass `fresh = true` to bypass both layers (e.g. right after a deposit or
// withdrawal is detected for the current user) so a balance is never shown stale when
// the user is actively waiting for it to change — the reloaded value repopulates both.

import { getRedis } from './redis'

type Entry<T> = { at: number; value: T }

export function createTtlCache<T>(ttlMs: number, namespace?: string) {
  const store = new Map<string, Entry<T>>()
  const inflight = new Map<string, Promise<T>>()
  const l2Key = (key: string) => `cache:${namespace}:${key}`

  /** Try the shared L2. Returns undefined on miss/no-redis/any error (best-effort). */
  async function readL2(key: string): Promise<T | undefined> {
    if (!namespace) return undefined
    const redis = getRedis()
    if (!redis) return undefined
    try {
      // One round-trip for value + remaining lifetime, so L1 can inherit the REAL age.
      const [[, raw], [, pttl]] = (await redis
        .pipeline()
        .get(l2Key(key))
        .pttl(l2Key(key))
        .exec()) as [[unknown, string | null], [unknown, number]]
      if (raw === null) return undefined
      const value = JSON.parse(raw) as T
      const remaining = typeof pttl === 'number' && pttl > 0 ? pttl : 0
      store.set(key, { at: Date.now() - (ttlMs - remaining), value })
      return value
    } catch {
      return undefined
    }
  }

  /** Publish to the shared L2, fire-and-forget (never blocks or fails the request). */
  function writeL2(key: string, value: T): void {
    if (!namespace) return
    const redis = getRedis()
    if (!redis) return
    try {
      redis.set(l2Key(key), JSON.stringify(value), 'PX', ttlMs).catch(() => {})
    } catch {
      /* best-effort */
    }
  }

  return {
    async get(key: string, loader: () => Promise<T>, fresh = false): Promise<T> {
      if (!fresh) {
        const hit = store.get(key)
        if (hit && Date.now() - hit.at < ttlMs) return hit.value
        const shared = await readL2(key)
        if (shared !== undefined) return shared
      }
      // join any in-flight load for this key — it always fetches current data, so even
      // a fresh request can safely await it instead of firing a duplicate upstream call.
      const pending = inflight.get(key)
      if (pending) return pending

      const p = (async () => {
        try {
          const value = await loader()
          store.set(key, { at: Date.now(), value })
          writeL2(key, value)
          return value
        } finally {
          inflight.delete(key)
        }
      })()
      inflight.set(key, p)
      return p
    },
  }
}
