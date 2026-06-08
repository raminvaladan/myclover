// Tiny process-local TTL cache with single-flight dedup, keyed by string.
//
// Purpose: collapse repeated on-chain reads (wallet balances / activity) so many
// concurrent viewers and pollers don't each hit the Go wallet service + TronGrid.
// A lottery page open in 50 tabs becomes ~1 upstream call per TTL window, not 50.
//
// Freshness: pass `fresh = true` to bypass the TTL (e.g. right after a deposit or
// withdrawal is detected for the current user) so a balance is never shown stale when
// the user is actively waiting for it to change.
//
// Scope: process-local — each running Next instance keeps its own copy. That's ideal
// for a single self-hosted server; if the web tier is ever scaled to multiple
// instances, back this with a shared store (e.g. Redis) instead.

type Entry<T> = { at: number; value: T }

export function createTtlCache<T>(ttlMs: number) {
  const store = new Map<string, Entry<T>>()
  const inflight = new Map<string, Promise<T>>()

  return {
    async get(key: string, loader: () => Promise<T>, fresh = false): Promise<T> {
      if (!fresh) {
        const hit = store.get(key)
        if (hit && Date.now() - hit.at < ttlMs) return hit.value
      }
      // join any in-flight load for this key — it always fetches current data, so even
      // a fresh request can safely await it instead of firing a duplicate upstream call.
      const pending = inflight.get(key)
      if (pending) return pending

      const p = (async () => {
        try {
          const value = await loader()
          store.set(key, { at: Date.now(), value })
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
