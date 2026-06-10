// Optional shared Redis client (scale-topology Phase 4).
//
// Used as the L2 layer behind lib/ttl-cache.ts so the clustered Next.js instances
// (ecosystem.config.js → clover-web ×N) share one cache instead of warming N copies.
//
// STRICTLY BEST-EFFORT: REDIS_URL unset → null (caches stay process-local, the
// pre-Phase-4 behaviour). A down/slow Redis must never break or slow a request —
// short timeouts, one retry, errors swallowed; callers always fall back to their
// loader. The client is a process-wide singleton (globalThis survives HMR in dev).

import Redis from 'ioredis'

declare global {
  // eslint-disable-next-line no-var
  var __cloverRedis: Redis | null | undefined
}

export function getRedis(): Redis | null {
  const url = process.env.REDIS_URL
  if (!url) return null
  if (globalThis.__cloverRedis !== undefined) return globalThis.__cloverRedis
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: 1, // fail fast — cache is an optimization, never a dependency
      connectTimeout: 2_000,
      commandTimeout: 1_000, // a slow Redis must never slow a request down
      retryStrategy: (times) => Math.min(30_000, 1_000 * 2 ** times), // quiet background reconnect
    })
    client.on('error', () => {
      /* swallow — Redis is best-effort; ttl-cache falls back to its loader */
    })
    globalThis.__cloverRedis = client
    return client
  } catch {
    globalThis.__cloverRedis = null
    return null
  }
}
