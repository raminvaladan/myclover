'use server'

import { gateAction } from './gate'
import type { SaveSettingsInput, SweepRole } from './registry'

/**
 * MY CLOVER — admin finance write actions.
 *
 * Thin wrappers over the capability gate (registry.ts / gate.ts): the caller's `finance.settings`
 * state decides allow → run now, approval → queue for a senior admin to approve, block → denied.
 * The real work — on-chain calls to the .NET admin-finance endpoints (signing stays in the Go
 * wallet service) and `platform_settings` upserts — lives in the registry executors, so it runs at
 * execute time (never against a stale queued payload) and always with `actorId = the requester`.
 *
 * `adminSweepNow` is the only action that moves money out, and it takes no destination: the cold
 * address is read server-side from the role's saved settings. The old `adminWithdraw` — which let an
 * admin type any payout address and drain a treasury wallet to it in one request — has been removed
 * along with its backend endpoint.
 */

export type ActionResult = { ok: true; data?: any; pending?: boolean } | { ok: false; error: string }
// NOTE: do NOT `export type { SaveSettingsInput }` here. Re-exporting an imported TYPE from a
// 'use server' module makes SWC emit a runtime reference to it in the server-reference manifest →
// `ReferenceError: SaveSettingsInput is not defined` at module eval → every finance action 500s.
// The type is imported below purely as an (erased) annotation; nothing imports it from this file.

/* ───────────────── on-chain (delegated to NestJS) ───────────────── */

export async function adminGenerateWallet(role: 'platform_fee' | 'pro', label?: string): Promise<ActionResult> {
  return gateAction('finance.generate_wallet', { role, label })
}

export async function adminSetActiveWallet(id: string, role: 'platform_fee' | 'pro'): Promise<ActionResult> {
  return gateAction('finance.set_active_wallet', { id, role })
}

export async function adminDeleteWallet(id: string, role: 'platform_fee' | 'pro'): Promise<ActionResult> {
  return gateAction('finance.delete_wallet', { id, role })
}

export async function adminSweepNow(role: SweepRole, amountUsdt?: number): Promise<ActionResult> {
  return gateAction('finance.sweep', { role, amountUsdt })
}

/* ───────────────── settings (direct DB) ───────────────── */

export async function adminSaveSettings(input: SaveSettingsInput): Promise<ActionResult> {
  return gateAction('finance.save_settings', { input })
}
