'use server'

import { gateAction } from './gate'

/**
 * MY CLOVER — creator-application review Server Actions (Creator Access, Path 1).
 *
 * Thin wrappers over the capability gate (registry.ts / gate.ts): for the caller's `creators.review`
 * state — allow → run now, approval → queue for a senior admin, block → denied. The grant + notify
 * logic + all re-resolution live in the executors (registry.ts) so they run at execute time, never on
 * a stale queued payload. `userId` is the applicant (for the approval queue's target label only).
 */

export type ActionResult = { ok: true; pending?: boolean } | { ok: false; error: string }

export async function adminApproveApplication(applicationId: string, userId: string, note?: string): Promise<ActionResult> {
  return gateAction('creator.approve_application', { applicationId, userId, note })
}

export async function adminRejectApplication(applicationId: string, userId: string, reason?: string): Promise<ActionResult> {
  return gateAction('creator.reject_application', { applicationId, userId, reason })
}
