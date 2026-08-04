'use server'

import { gateAction } from './gate'
import type { ActionResult } from './actions'
import type { TelegramPostPayload } from './registry'

/**
 * MY CLOVER — Server Action for publishing to the public Telegram channel.
 *
 * A thin wrapper, like every other approvable action: the validation and the API call live in the registry
 * executor (registry.ts) so they run at EXECUTE time rather than against a payload that has been sitting in
 * the approval queue. Only raw inputs are queued.
 *
 * `broadcast.telegram = approval` means an admin's draft is queued and a senior admin approves it before it
 * reaches the channel — which is the point of gating this separately from the in-app broadcast. Nothing
 * here posts on its own.
 */
export async function adminTelegramPost(post: TelegramPostPayload): Promise<ActionResult> {
  return gateAction('telegram.post', post)
}
