/**
 * MY CLOVER — process-role switch (scale-topology Phase 1).
 *
 * One build, three run modes, selected by the APP_ROLE env var:
 *   'api'    → HTTP only. The PM2 ecosystem runs N of these in cluster mode sharing :3000;
 *              the queue worker + schedulers are DISABLED so N instances never poll
 *              pgmq or run health/treasury/draw ticks redundantly.
 *   'worker' → background drivers only (pgmq queue worker + lottery/alerts/treasury
 *              schedulers), bootstrapped WITHOUT an HTTP listener. Exactly 1 instance.
 *   'all'    → everything in one process — the pre-Phase-1 behaviour. This is the
 *              DEFAULT when APP_ROLE is unset, so `npm run start:dev` and plain
 *              `node dist/main` keep working unchanged for local development.
 *
 * Every background driver is already safe under at-least-once / multi-instance
 * execution (atomic draw claims, idempotent queue handlers, alert dedup), so a
 * mis-set role can cause redundant work but never corruption. An UNKNOWN value
 * still fails fast — a typo like APP_ROLE=worke silently falling back to 'all'
 * would start a second scheduler set, which is noisy and wasteful.
 */

export type AppRole = 'all' | 'api' | 'worker'

const VALID_ROLES: readonly AppRole[] = ['all', 'api', 'worker'] as const

let resolved: AppRole | null = null

/** Resolve APP_ROLE once per process. Unset/empty → 'all'; unknown values throw. */
export function appRole(): AppRole {
  if (resolved) return resolved
  const raw = (process.env.APP_ROLE ?? '').trim().toLowerCase()
  if (raw === '') {
    resolved = 'all'
  } else if ((VALID_ROLES as readonly string[]).includes(raw)) {
    resolved = raw as AppRole
  } else {
    throw new Error(
      `APP_ROLE="${raw}" is not a valid role — expected one of: ${VALID_ROLES.join(', ')}`,
    )
  }
  return resolved
}

/** True when this process runs the background drivers (queue worker + schedulers). */
export function runsBackgroundJobs(): boolean {
  return appRole() !== 'api'
}

/** True when this process serves HTTP (the public REST API). */
export function servesHttp(): boolean {
  return appRole() !== 'worker'
}
