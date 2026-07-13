'use server'

import { gateAction } from './gate'

/**
 * MY CLOVER — admin support Server Actions (thin wrappers over the capability gate).
 *
 * Support capabilities are non-approvable (allow/block only) except `support.categories`, so most
 * of these run immediately for an allowed admin. Validation + the real work live in the executors
 * (registry.ts) so they run at execute time, never on a stale queued payload.
 */

export type ActionResult = { ok: true; pending?: boolean } | { ok: false; error: string }

export async function adminSupportReply(ticketId: string, body: string, status?: string): Promise<ActionResult> {
  return gateAction('support.reply', { ticketId, body, status })
}

export async function adminSupportSetStatus(ticketId: string, status: string): Promise<ActionResult> {
  return gateAction('support.set_status', { ticketId, status })
}

export async function adminSupportAssign(ticketId: string, assigneeId: string | null): Promise<ActionResult> {
  return gateAction('support.assign', { ticketId, assigneeId })
}

export async function adminSupportSetPriority(ticketId: string, priority: string): Promise<ActionResult> {
  return gateAction('support.set_priority', { ticketId, priority })
}

export async function adminSupportSetCategory(ticketId: string, categoryId: string | null): Promise<ActionResult> {
  return gateAction('support.set_category', { ticketId, categoryId })
}

export async function adminSupportAddNote(ticketId: string, body: string): Promise<ActionResult> {
  return gateAction('support.add_note', { ticketId, body })
}

export interface SaveCategoryInput {
  id?: string
  slug?: string
  name: string
  description?: string
  icon?: string
  sortOrder?: number
  isActive?: boolean
}
export async function adminSupportSaveCategory(input: SaveCategoryInput): Promise<ActionResult> {
  return gateAction('support.save_category', input)
}
