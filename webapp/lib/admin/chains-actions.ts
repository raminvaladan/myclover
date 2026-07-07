'use server'

import { revalidatePath } from 'next/cache'
import { getAdminContext } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { can } from './capabilities'
import { chainBrand } from '@/lib/chains'

/**
 * MY CLOVER — admin action to activate / deactivate a chain in the registry.
 *
 * Flips `chains.is_active` (service-role) and logs to audit_logs. Owner-only (reuses the
 * `system.network` capability, like the TRON network switch). NON-DESTRUCTIVE: toggling never
 * deletes wallets, transactions or stats — a deactivated chain simply stops being offered in the
 * creator/deposit pickers; its history stays intact. Activating a chain here only makes the
 * platform OFFER it — the rail stays dormant until the Go wallet service has its RPC env
 * (EVM_RPC_<CODE> / SOLANA_RPC_<CODE>) + funded gas/platform wallets and is restarted.
 */

export type ChainToggleResult = { ok: true } | { ok: false; error: string }

/** 'mainnet' flag → tron_mainnet, else tron_nile (the platform's single active TRON network). */
function activeTronDbValue(currentNetwork: unknown): string {
  return currentNetwork === 'mainnet' ? 'tron_mainnet' : 'tron_nile'
}

export async function setChainActive(code: string, active: boolean): Promise<ChainToggleResult> {
  const { admin, access } = await getAdminContext()
  if (!can(access, 'system.network')) return { ok: false, error: 'Only the platform owner can change chain availability.' }
  if (!code) return { ok: false, error: 'Missing chain code.' }

  const db = createAdminClient()

  // Guard: never deactivate the TRON network the platform is currently bound to — that would strip
  // active_network_dbvalue() of a valid target and break lottery creation / minting. Fail CLOSED:
  // if the active-network read errors (pooler blip, RLS hiccup) we must REFUSE the destructive
  // toggle rather than silently defaulting to tron_nile and letting a live mainnet chain be turned off.
  if (!active) {
    const { data: cur, error: curErr } = await db.from('platform_settings').select('value').eq('key', 'current_network').single()
    if (curErr) return { ok: false, error: 'Cannot verify the active network right now — please try again.' }
    if (code === activeTronDbValue(cur?.value)) {
      return { ok: false, error: 'Cannot deactivate the platform’s active network. Switch networks first.' }
    }
  }

  const { data: chain, error: readErr } = await db.from('chains').select('code,is_active').eq('code', code).maybeSingle()
  if (readErr) return { ok: false, error: readErr.message }
  if (!chain) return { ok: false, error: `Unknown chain '${code}'.` }
  if (chain.is_active === active) return { ok: true } // already in the desired state — no-op

  const { error } = await db.from('chains').update({ is_active: active }).eq('code', code)
  if (error) return { ok: false, error: error.message }

  try {
    await db.from('audit_logs').insert({
      user_id: admin.id,
      action: active ? 'system.chain_activate' : 'system.chain_deactivate',
      resource: 'system',
      resource_id: null,
      metadata: { chain: code, is_active: active },
    })
  } catch { /* never let audit failure break the toggle */ }

  revalidatePath('/admin/network')
  revalidatePath('/admin')
  return { ok: true }
}

/**
 * Per-BRAND availability + environment for the EVM/Solana rails (the redesigned /admin/network cards).
 * A brand runs on at most ONE environment at a time:
 *   • activate  → set `targetCode` (the chosen testnet/mainnet row) is_active=true and its `siblingCode`
 *                 (the other environment) is_active=false.
 *   • deactivate → both rows is_active=false.
 * Owner-only, non-destructive (never deletes wallets/tx/stats), and audited. TRON is intentionally NOT
 * routed here — its environment is the money-critical `current_network` bind (see setActiveNetwork); a
 * TRON code is rejected so this can never strip active_network_dbvalue() of its target.
 */
export async function setBrandChains(
  targetCode: string,
  siblingCode: string | null,
  active: boolean,
): Promise<ChainToggleResult> {
  const { admin, access } = await getAdminContext()
  if (!can(access, 'system.network')) return { ok: false, error: 'Only the platform owner can change network availability.' }
  if (!targetCode) return { ok: false, error: 'Missing network.' }
  if (chainBrand(targetCode) === 'tron' || (siblingCode && chainBrand(siblingCode) === 'tron')) {
    return { ok: false, error: 'Switch TRON from its own environment control.' }
  }

  const db = createAdminClient()

  // Target row → desired state. Sibling row (the other environment) → always OFF, so a brand is never
  // active on both testnet and mainnet at once (which would double-mint wallets on one brand).
  const { error: e1 } = await db.from('chains').update({ is_active: active }).eq('code', targetCode)
  if (e1) return { ok: false, error: e1.message }
  if (siblingCode) {
    const { error: e2 } = await db.from('chains').update({ is_active: false }).eq('code', siblingCode)
    if (e2) return { ok: false, error: e2.message }
  }

  try {
    await db.from('audit_logs').insert({
      user_id: admin.id,
      action: active ? 'system.chain_activate' : 'system.chain_deactivate',
      resource: 'system',
      resource_id: null,
      metadata: { chain: targetCode, sibling: siblingCode, is_active: active },
    })
  } catch { /* never let audit failure break the toggle */ }

  revalidatePath('/admin/network')
  revalidatePath('/admin')
  return { ok: true }
}
