'use server'

import { gateAction } from './gate'

/**
 * MY CLOVER — admin comment-moderation Server Actions.
 *
 * Thin wrappers over the capability gate (registry.ts / gate.ts): for the caller's `comments.moderate`
 * state — allow → run now, approval → queue for a senior admin, block → denied. Signatures are
 * unchanged so the comments-page UI keeps working. Validation now lives in the executors (registry.ts)
 * so it runs at execute time, never on a stale queued payload.
 */

export type ActionResult = { ok: true; pending?: boolean } | { ok: false; error: string }

export interface SaveModerationInput {
  blockLinks: boolean
  blockedDomains: string[]
  blockedWords: string[]
}

export async function adminSetCommentDeleted(commentId: string, deleted: boolean): Promise<ActionResult> {
  return gateAction('comment.set_deleted', { commentId, deleted })
}

export async function adminBulkSetCommentsDeleted(ids: string[], deleted: boolean): Promise<ActionResult> {
  return gateAction('comment.bulk_set_deleted', { ids, deleted })
}

export async function adminBanUserComments(userId: string, untilISO: string, reason?: string): Promise<ActionResult> {
  return gateAction('comment.ban_user', { userId, untilISO, reason })
}

export async function adminLiftCommentBan(userId: string): Promise<ActionResult> {
  return gateAction('comment.lift_ban', { userId })
}

export async function adminSaveCommentModeration(input: SaveModerationInput): Promise<ActionResult> {
  return gateAction('comment.save_moderation', { input })
}
