'use server'

import { gateAction } from './gate'

/**
 * MY CLOVER — Creator Access CONTROL-ROOM Server Actions (P6).
 *
 * Thin wrappers over the capability gate (registry.ts / gate.ts): the caller's `creators.config` state
 * decides allow → run now, approval → queue for a senior admin, block → denied. All validation + the
 * writes (creator_plans rows + the platform_settings policy blobs) live in the registry executors, so
 * they run at execute time with actorId = the original requester. Admin UI is English (no i18n).
 *
 * NOTE: the types below are LOCAL declarations (erased at compile). Do NOT `export type { X }` an
 * imported type from a 'use server' module — SWC emits a runtime reference → ReferenceError at eval.
 */

export type ActionResult = { ok: true; pending?: boolean } | { ok: false; error: string }

export interface PlanFields {
  name?: string
  monthlyCap?: number | null // null = unlimited
  priceUsdMonthly?: number
  yearlyDiscountPercent?: number
  sortOrder?: number
  isActive?: boolean
  isPurchasable?: boolean
}

export type CreatorConfigKey = 'creator_intake' | 'creator_invites' | 'creator_application' | 'creator_welcome_bonus'

/** Edit one plan row in the creator_plans catalog. */
export async function adminSaveCreatorPlan(code: string, fields: PlanFields): Promise<ActionResult> {
  return gateAction('creator.save_plan', { code, fields })
}

/** Update one policy blob (intake throttle / invite policy / application policy) in platform_settings. */
export async function adminSaveCreatorConfig(key: CreatorConfigKey, input: Record<string, unknown>): Promise<ActionResult> {
  return gateAction('creator.save_config', { key, input })
}

export interface MediaKitInput {
  /** Omit to leave unchanged. `''` restores the localized default caption. */
  captionTemplate?: string
  /** Omit to leave unchanged, `null` to remove the download, or the result of the upload route. */
  asset?: { url: string; name: string; size: number } | null
}

/**
 * Update the /become-creator media kit: the ready-to-post caption and the downloadable ZIP.
 * The ZIP bytes are uploaded first via POST /api/admin/creator-media-kit — this only publishes
 * the pointer, so an approval-gated admin's upload goes live when a senior admin approves.
 */
export async function adminSaveCreatorMediaKit(input: MediaKitInput): Promise<ActionResult> {
  return gateAction('creator.save_media_kit', input)
}
