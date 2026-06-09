'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { toNetworkCode, type NetworkCode } from '@/lib/network'

/**
 * MY CLOVER — admin action to flip the platform's active TRON network.
 *
 * Writes `platform_settings.current_network` (service-role) and logs to audit_logs.
 * Switching to MAINNET means real funds, so it requires the admin to type "MAINNET".
 * The webapp's display + stats follow this flag immediately; the Go wallet service
 * picks up the new network on its next restart (see /admin/network for the runbook).
 */

export type ActionResult = { ok: true; network: NetworkCode } | { ok: false; error: string }

export async function setActiveNetwork(code: NetworkCode, confirm = ''): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (code !== 'nile' && code !== 'mainnet') return { ok: false, error: 'Invalid network' }
  if (code === 'mainnet' && confirm.trim().toUpperCase() !== 'MAINNET') {
    return { ok: false, error: 'Type MAINNET to confirm switching to real funds.' }
  }

  const db = createAdminClient()
  const { data: prev } = await db
    .from('platform_settings').select('value').eq('key', 'current_network').single()
  const from = toNetworkCode(prev?.value)

  if (from === code) return { ok: true, network: code } // already there — no-op

  const { error } = await db.from('platform_settings').upsert(
    { key: 'current_network', value: code, updated_at: new Date().toISOString(), updated_by: admin.id },
    { onConflict: 'key' },
  )
  if (error) return { ok: false, error: error.message }

  // audit_logs.resource_id is uuid → pass null for this non-entity target; details go in metadata
  try {
    await db.from('audit_logs').insert({
      user_id: admin.id,
      action: 'system.network_switch',
      resource: 'system',
      resource_id: null,
      metadata: { from, to: code },
    })
  } catch { /* never let audit failure break the switch */ }

  revalidatePath('/admin/network')
  revalidatePath('/admin')
  return { ok: true, network: code }
}
