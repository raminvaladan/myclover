'use server'

import { revalidatePath } from 'next/cache'
import { getAdminContext } from './guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { can } from './capabilities'
import { registryEntry, type GateResult } from './registry'

/**
 * MY CLOVER — approve / reject pending admin action requests (Phase 2).
 *
 * Reviewer gate: owner OR `access.approve = allow`. Guards: you can't approve your OWN request, and
 * `access.*` requests can never be approved here (privilege-escalation hole). Approval is atomic via
 * `claim_action_request` (pending→executing, stamping the reviewer) so two reviewers can't double-run
 * it; the executor then runs with `actor = the original requester` so audit + self-guards stay honest.
 */

export type DecisionResult = { ok: true } | { ok: false; error: string }

async function reviewer(): Promise<{ id: string } | { error: string }> {
  const { admin, access } = await getAdminContext()
  if (!can(access, 'access.approve')) return { error: 'You’re not allowed to review requests' }
  return { id: admin.id }
}

function refresh() {
  revalidatePath('/admin/approvals')
  revalidatePath('/admin')
}

async function notifyRequester(db: ReturnType<typeof createAdminClient>, userId: string, title: string, body: string, data: Record<string, unknown>) {
  try {
    await db.from('notifications').insert({ user_id: userId, type: 'admin_request_decision', title, body, data })
  } catch { /* notification best-effort */ }
}

export async function approveRequest(id: string): Promise<DecisionResult> {
  const who = await reviewer()
  if ('error' in who) return { ok: false, error: who.error }

  const db = createAdminClient()
  const { data: req } = await db.from('admin_action_requests').select('*').eq('id', id).single()
  if (!req) return { ok: false, error: 'Request not found' }
  if (req.status !== 'pending') return { ok: false, error: 'This request was already handled' }
  if (req.requester_id === who.id) return { ok: false, error: 'You can’t approve your own request' }
  if (String(req.capability).startsWith('access.')) return { ok: false, error: 'Access requests can’t be approved here' }

  // atomic claim — only the winning caller proceeds to execute (stamps reviewer + executing)
  const { data: claimed } = await db.rpc('claim_action_request', { p_id: id, p_reviewer: who.id })
  if (!claimed) return { ok: false, error: 'This request was already handled' }

  const entry = registryEntry(req.action_key)
  if (!entry) {
    await db.from('admin_action_requests').update({ status: 'failed', result: { error: 'Unknown action' } }).eq('id', id)
    return { ok: false, error: 'Unknown action in request' }
  }

  let result: GateResult
  try {
    result = await entry.execute(req.payload, req.requester_id) // actor = the requester, NOT the approver
  } catch (e: any) {
    result = { ok: false, error: e?.message || 'Execution failed' }
  }

  const status = result.ok ? 'executed' : 'failed'
  await db.from('admin_action_requests').update({ status, result }).eq('id', id)
  try {
    await db.from('audit_logs').insert({
      user_id: who.id, action: result.ok ? 'request.approve' : 'request.execute_failed',
      resource: 'request', resource_id: id, metadata: { action_key: req.action_key, ok: result.ok },
    })
  } catch { /* best-effort */ }

  const desc = entry.describe(req.payload)
  await notifyRequester(
    db, req.requester_id,
    result.ok ? 'Request approved' : 'Request failed',
    result.ok ? `Your request “${desc}” was approved and applied.` : `Your request “${desc}” was approved but failed to run.`,
    { request_id: id, action_key: req.action_key, status },
  )

  refresh()
  return result.ok ? { ok: true } : { ok: false, error: result.error || 'Execution failed' }
}

export async function rejectRequest(id: string, note?: string): Promise<DecisionResult> {
  const who = await reviewer()
  if ('error' in who) return { ok: false, error: who.error }

  const db = createAdminClient()
  const { data: req } = await db.from('admin_action_requests')
    .select('id, requester_id, action_key, status, payload').eq('id', id).single()
  if (!req) return { ok: false, error: 'Request not found' }
  if (req.status !== 'pending') return { ok: false, error: 'This request was already handled' }

  const { data: upd, error } = await db.from('admin_action_requests')
    .update({ status: 'rejected', reviewed_by: who.id, reviewed_at: new Date().toISOString(), decision_note: note?.trim() || null })
    .eq('id', id).eq('status', 'pending').select('id')
  if (error) return { ok: false, error: error.message }
  if (!upd || upd.length === 0) return { ok: false, error: 'This request was already handled' }

  try {
    await db.from('audit_logs').insert({
      user_id: who.id, action: 'request.reject', resource: 'request', resource_id: id, metadata: { note: note?.trim() || null },
    })
  } catch { /* best-effort */ }

  const entry = registryEntry(req.action_key)
  const desc = entry?.describe(req.payload) || 'admin action'
  await notifyRequester(
    db, req.requester_id, 'Request declined',
    `Your request “${desc}” was declined.${note?.trim() ? ' Note: ' + note.trim() : ''}`,
    { request_id: id, action_key: req.action_key, status: 'rejected' },
  )

  refresh()
  return { ok: true }
}
