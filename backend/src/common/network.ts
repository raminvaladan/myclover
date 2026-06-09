import { SupabaseClient } from '@supabase/supabase-js'

/**
 * MY CLOVER — server-side reader for the platform's active TRON network (backend).
 *
 * Single source of truth = `platform_settings.current_network` ('nile' | 'mainnet'),
 * the SAME flag the webapp reads via lib/admin/network.ts and the DB reads via
 * public.active_network_dbvalue(). This maps it to the value stamped on
 * `transactions.network` / `wallets.network` so money rows are labelled with the
 * network they actually settled on.
 *
 * A short process-local TTL keeps hot money paths (draws, payouts, sweeps) off the DB
 * on every call. The reader NEVER throws: a missing/unreadable flag falls back to the
 * testnet value, so a transient glitch can never mislabel a row as mainnet.
 */

export type NetworkDbValue = 'tron_nile' | 'tron_mainnet'

const TTL_MS = 10_000
let cached: { value: NetworkDbValue; at: number } | null = null

export async function getActiveNetworkDbValue(
  supabase: SupabaseClient,
  fresh = false,
): Promise<NetworkDbValue> {
  if (!fresh && cached && Date.now() - cached.at < TTL_MS) return cached.value

  let value: NetworkDbValue = 'tron_nile'
  try {
    const { data } = await supabase
      .from('platform_settings')
      .select('value')
      .eq('key', 'current_network')
      .single()
    const v = (data as { value?: unknown } | null)?.value
    if (v === 'mainnet' || v === 'tron_mainnet') value = 'tron_mainnet'
  } catch {
    /* keep the testnet default — never mislabel a row as mainnet on a glitch */
  }

  cached = { value, at: Date.now() }
  return value
}
