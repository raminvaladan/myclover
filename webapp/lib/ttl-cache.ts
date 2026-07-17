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
//
// ── Finding #24: the L1 Map was unbounded, and callers let a stranger pick the key ──
// Nothing ever removed an entry. An expired entry was skipped on read but stayed in the
// Map forever, so the Map's size tracked the number of DISTINCT KEYS EVER SEEN — and the
// keys are attacker-supplied: /api/lottery-wallet?address=<anything> minted one per
// request, on an endpoint that needs no login. That is an unauthenticated OOM of the web
// tier, and every miss also amplified into ~2 upstream calls onto the key-holding signer —
// the one process that must stay responsive during a draw.
//
// Two things had to change, and only together:
//
//   1. HERE: the Map is bounded (maxEntries, LRU). This is the memory fix, and it is the
//      shared root — /api/balance keys on `address|network|token` where a caller invents
//      `token`, and /api/trx-transactions keys on any address it is handed. Fixing the
//      routes one at a time would have left the next one to reintroduce it.
//      ⚠️ Note precisely what this does and does not do for those two: it bounds their
//      MEMORY, not their amplification. Both still honour `?refresh=1` on an unvalidated
//      address, so a caller who skips the cache still buys an upstream call — see the
//      note in /api/lottery-wallet's GET for why that bypass is the interesting half.
//      They are authenticated and now rate-limited at the proxy, so the cost is bounded
//      and they are recorded as follow-ups rather than fixed blind here.
//
//   2. AT THE CALLER: the key space itself is narrowed to values that can legitimately
//      occur (see /api/lottery-wallet, which now serves only real lottery wallets). This
//      is the half that actually protects the signer, and the bound cannot substitute for
//      it: eviction under a flood pushes the real entries out, so the cache stops being a
//      cache at exactly the moment it is under attack, and every genuine viewer goes
//      upstream again.
//
// LRU rather than FIFO is a real improvement — a key being polled is touched on every hit,
// so it outlives one-shot keys — but do not overstate it: with maxEntries = N, a hot key
// still dies the moment N distinct junk keys arrive between two of its touches, which is
// exactly what a flood does. LRU buys resilience against churn, not against an attacker.
// What protects /api/lottery-wallet is that junk never enters this map at all.

import { getRedis } from './redis'

type Entry<T> = { at: number; value: T }

/**
 * @param maxEntries Hard ceiling on live L1 entries. The default suits the key spaces here
 *   (one entry per lottery wallet / per user address, plus a handful of singletons); a
 *   cache with one fixed key ignores it entirely. It is a memory bound, not a tuning knob:
 *   raising it to "hold everything" is how #24 comes back.
 */
export function createTtlCache<T>(ttlMs: number, namespace?: string, maxEntries = 500) {
  const store = new Map<string, Entry<T>>()
  const inflight = new Map<string, Promise<T>>()
  const l2Key = (key: string) => `cache:${namespace}:${key}`

  /**
   * Insert (or refresh) an entry and enforce the bound. A Map iterates in insertion order,
   * so delete-then-set moves a key to the young end and `keys().next()` is always the
   * oldest — that is the whole LRU, with no extra structure to keep in sync.
   */
  function remember(key: string, value: T, at: number): void {
    store.delete(key)
    store.set(key, { at, value })
    while (store.size > maxEntries) {
      const oldest = store.keys().next()
      if (oldest.done) break
      store.delete(oldest.value)
    }
  }

  /** A live entry, or undefined. Touches recency on a hit — this is what protects hot keys. */
  function peek(key: string): T | undefined {
    const hit = store.get(key)
    if (!hit) return undefined
    if (Date.now() - hit.at >= ttlMs) {
      store.delete(key) // expired: drop it now rather than let it hold a slot until evicted
      return undefined
    }
    store.delete(key)
    store.set(key, hit)
    return hit.value
  }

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
      remember(key, value, Date.now() - (ttlMs - remaining))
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
        const hit = peek(key)
        if (hit !== undefined) return hit
        const shared = await readL2(key)
        if (shared !== undefined) return shared
      }
      // join any in-flight load for this key — it always fetches current data, so even
      // a fresh request can safely await it instead of firing a duplicate upstream call.
      // (This map needs no bound of its own: every entry is removed in the `finally`
      // below, so its size is bounded by concurrent requests, not by keys ever seen.)
      const pending = inflight.get(key)
      if (pending) return pending

      const p = (async () => {
        try {
          const value = await loader()
          remember(key, value, Date.now())
          writeL2(key, value)
          return value
        } finally {
          inflight.delete(key)
        }
      })()
      inflight.set(key, p)
      return p
    },

    /** Live L1 entry count — for tests asserting the bound actually holds. */
    size: () => store.size,
  }
}
