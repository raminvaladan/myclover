'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin/guard'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient as createServerClient } from '@/lib/supabase/server'

/**
 * MY CLOVER — admin finance write actions (Phase 2).
 *
 * On-chain operations (generate wallet / set-active / sweep / gas top-up) are
 * delegated to the NestJS admin-finance endpoints with the admin's JWT (which keeps
 * signing inside the Go wallet service). Settings are written straight to
 * `platform_settings` with the service-role client. Every action is gated by
 * requireAdmin() and logged to `audit_logs` (resource = 'finance').
 */

export type ActionResult = { ok: true; data?: any } | { ok: false; error: string }

const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

async function audit(adminId: string, action: string, targetId: string, metadata: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_logs').insert({
      user_id: adminId, action, resource: 'finance', resource_id: targetId, metadata,
    })
  } catch { /* never let audit failure break the action */ }
}

function refresh() {
  revalidatePath('/admin/finance')
  revalidatePath('/admin/finance/settings')
}

async function callFinance(path: string, body: object): Promise<ActionResult> {
  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return { ok: false, error: 'Not signed in' }
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000'
  try {
    const res = await fetch(`${base}/api/v1/admin/finance/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data.message || data.error || `Engine error ${res.status}` }
    return { ok: true, data }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Backend unreachable' }
  }
}

/* ───────────────── on-chain (delegated to NestJS) ───────────────── */

export async function adminGenerateWallet(role: 'platform_fee' | 'gas', label?: string): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (role !== 'platform_fee' && role !== 'gas') return { ok: false, error: 'Invalid role' }
  const r = await callFinance('wallets/generate', { role, label })
  if (r.ok) { await audit(admin.id, 'finance.wallet_generate', r.data?.walletId || role, { role, address: r.data?.address }); refresh() }
  return r
}

export async function adminSetActiveWallet(id: string, role: 'platform_fee' | 'gas'): Promise<ActionResult> {
  const admin = await requireAdmin()
  const r = await callFinance('wallets/set-active', { id, role })
  if (r.ok) { await audit(admin.id, 'finance.wallet_set_active', id, { role }); refresh() }
  return r
}

export async function adminDeleteWallet(id: string, role: 'platform_fee' | 'gas'): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (role !== 'platform_fee' && role !== 'gas') return { ok: false, error: 'Invalid role' }
  const r = await callFinance('wallets/delete', { id, role })
  if (r.ok) { await audit(admin.id, 'finance.wallet_delete', id, { role }); refresh() }
  return r
}

export async function adminSweepNow(amountUsdt?: number): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (amountUsdt != null && (!Number.isFinite(amountUsdt) || amountUsdt <= 0)) return { ok: false, error: 'Invalid amount' }
  const r = await callFinance('sweep', amountUsdt != null ? { amountUsdt } : {})
  if (r.ok) { await audit(admin.id, 'finance.sweep', r.data?.tx_hash || 'sweep', { amount: r.data?.amount_usdt, to: r.data?.to }); refresh() }
  return r
}

export async function adminGasTopup(toAddress: string, amountTrx: number): Promise<ActionResult> {
  const admin = await requireAdmin()
  if (!TRON_ADDR.test((toAddress || '').trim())) return { ok: false, error: 'Invalid TRON address' }
  if (!Number.isFinite(amountTrx) || amountTrx < 1) return { ok: false, error: 'Amount must be at least 1 TRX' }
  const r = await callFinance('gas-topup', { toAddress: toAddress.trim(), amountTrx })
  if (r.ok) { await audit(admin.id, 'finance.gas_topup', r.data?.tx_hash || 'gas_topup', { amountTrx, to: toAddress }); refresh() }
  return r
}

/* ───────────────── settings (direct DB) ───────────────── */

export interface SaveSettingsInput {
  coldWalletAddress?: string | null
  sweepThresholdUsdt?: number
  sweepReserveUsdt?: number
  gasLowThresholdTrx?: number
  trxUsdRate?: number
  autoSweepEnabled?: boolean
  autoAlertEnabled?: boolean
}

export async function adminSaveSettings(input: SaveSettingsInput): Promise<ActionResult> {
  const admin = await requireAdmin()
  const db = createAdminClient()

  const updates: { key: string; value: string | number | boolean }[] = []

  if (input.coldWalletAddress !== undefined) {
    const addr = (input.coldWalletAddress || '').trim()
    if (addr && !TRON_ADDR.test(addr)) return { ok: false, error: 'Invalid TRON address' }
    // store '' to clear (jsonb stays NOT NULL; getSettings treats empty as unset)
    updates.push({ key: 'cold_wallet_address', value: addr })
  }

  const numFields: [keyof SaveSettingsInput, string, number, number][] = [
    ['sweepThresholdUsdt', 'sweep_threshold_usdt', 0, 1e12],
    ['sweepReserveUsdt', 'sweep_reserve_usdt', 0, 1e12],
    ['gasLowThresholdTrx', 'gas_low_threshold_trx', 0, 1e9],
    ['trxUsdRate', 'trx_usd_rate', 0, 1e6],
  ]
  for (const [k, key, min, max] of numFields) {
    const v = input[k]
    if (v === undefined) continue
    const n = Number(v)
    if (!Number.isFinite(n) || n < min || n > max) return { ok: false, error: `Invalid value for ${key.replace(/_/g, ' ')}` }
    updates.push({ key, value: n })
  }

  const boolFields: [keyof SaveSettingsInput, string][] = [
    ['autoSweepEnabled', 'auto_sweep_enabled'],
    ['autoAlertEnabled', 'auto_alert_enabled'],
  ]
  for (const [k, key] of boolFields) {
    const v = input[k]
    if (v === undefined) continue
    updates.push({ key, value: !!v })
  }

  if (updates.length === 0) return { ok: false, error: 'Nothing to update' }

  for (const u of updates) {
    const { error } = await db.from('platform_settings').upsert(
      { key: u.key, value: u.value, updated_at: new Date().toISOString(), updated_by: admin.id },
      { onConflict: 'key' },
    )
    if (error) return { ok: false, error: error.message }
  }
  await audit(admin.id, 'finance.settings_update', 'platform_settings', { keys: updates.map((u) => u.key) })
  refresh()
  return { ok: true }
}
