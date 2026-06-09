import { getAdminContext } from './guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { stateOf } from './capabilities'
import { registryEntry, type GateResult } from './registry'

/**
 * MY CLOVER — capability gate for approvable admin actions (server-only).
 *
 * The public Server Actions call `gateAction(actionKey, payload)` instead of doing the work
 * directly. Based on the caller's state for the action's capability:
 *   block    → denied
 *   allow    → run the registry executor now (actor = the caller)
 *   approval → queue the raw payload in `admin_action_requests` and return { ok, pending } so the
 *              UI can say "submitted for approval"; a senior admin later approves and it executes.
 *
 * Only RAW inputs are queued — executors re-read/re-resolve any derived value (balances,
 * recipients) at run time (see registry.ts).
 */
export async function gateAction(actionKey: string, payload: unknown): Promise<GateResult> {
  const entry = registryEntry(actionKey)
  if (!entry) return { ok: false, error: 'Unknown action' }

  const { admin, access } = await getAdminContext()
  const state = stateOf(access, entry.capability)

  if (state === 'block') return { ok: false, error: 'You don’t have permission for this action.' }
  if (state === 'allow') return entry.execute(payload, admin.id)

  // approval — queue it
  const tgt = entry.target?.(payload)
  const db = createAdminClient()
  const { data, error } = await db
    .from('admin_action_requests')
    .insert({
      requester_id: admin.id,
      action_key: actionKey,
      capability: entry.capability,
      target_type: tgt?.type ?? null,
      target_id: tgt?.id ?? null,
      payload: payload as Record<string, unknown>,
    })
    .select('id')
    .single()
  if (error) return { ok: false, error: error.message }

  try {
    await db.from('audit_logs').insert({
      user_id: admin.id, action: 'request.create', resource: 'request', resource_id: data?.id ?? null,
      metadata: { action_key: actionKey, capability: entry.capability },
    })
  } catch { /* audit best-effort */ }

  return { ok: true, pending: true }
}
