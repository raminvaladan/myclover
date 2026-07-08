'use server'

import { gateAction } from './gate'
import type { DrawSettingsInput } from './registry'

/**
 * MY CLOVER — admin Live Glass Draw control actions (Phase 6).
 *
 * Thin wrappers over the capability gate (registry.ts / gate.ts): the caller's capability state decides
 * allow → run now, approval → queue for a senior admin, block → denied. The real work lives in the
 * registry executors (on-chain reveal/retry via the .NET engine; the draw-settings blob written to
 * platform_settings) so it runs at execute time with `actorId = the requester`.
 */

export type ActionResult = { ok: true; data?: any; pending?: boolean } | { ok: false; error: string }
// NOTE: do NOT `export type { DrawSettingsInput }` here — re-exporting an imported type from a 'use server'
// module makes SWC emit a runtime reference in the server-reference manifest → a ReferenceError at module
// eval. It is imported below purely as an (erased) annotation; nothing imports it from this file.

/** Force the reveal now (bypass the countdown) or recover a stuck `drawing`. On-chain → lotteries.lifecycle. */
export async function adminForceReveal(lotteryId: string): Promise<ActionResult> {
  return gateAction('draw.force_reveal', { lotteryId })
}

/** Retry a completed draw's pending prize claims. On-chain → lotteries.lifecycle. */
export async function adminRetryPayouts(lotteryId: string): Promise<ActionResult> {
  return gateAction('draw.retry_payouts', { lotteryId })
}

/** Retune the provably-fair draw knobs (points boost / half-boost / whale cap / countdown). */
export async function adminSaveDrawSettings(input: DrawSettingsInput): Promise<ActionResult> {
  return gateAction('draw.save_settings', { input })
}
