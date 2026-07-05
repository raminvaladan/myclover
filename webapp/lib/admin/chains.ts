import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin-side registry reader (service-role → shows DORMANT chains too, unlike the
 * anon client-side reader in lib/chains.ts which the pickers filter to is_active=true). Feeds the
 * /admin/network grouped-by-chain command center.
 */

export type ChainFamily = 'tron' | 'evm' | 'solana'

export interface AdminToken { symbol: string; is_native: boolean; is_active: boolean; decimals: number }

export interface AdminChain {
  code: string
  family: ChainFamily
  display_name: string
  is_testnet: boolean
  native_symbol: string
  address_format: string
  is_active: boolean
  sort_order: number
  explorer_base: string | null
  tokens: AdminToken[]
}

export interface ChainFamilyGroup { family: ChainFamily; chains: AdminChain[] }

const FAMILY_ORDER: ChainFamily[] = ['tron', 'evm', 'solana']

/** All chains + their tokens, grouped by family (tron → evm → solana), each sorted by sort_order. */
export async function getChainRegistry(): Promise<ChainFamilyGroup[]> {
  const db = createAdminClient()
  const [{ data: chains }, { data: tokens }] = await Promise.all([
    db.from('chains')
      .select('code,family,display_name,is_testnet,native_symbol,address_format,is_active,sort_order,explorer_base')
      .order('sort_order'),
    db.from('tokens').select('chain_code,symbol,is_native,is_active,decimals'),
  ])

  const tokensByChain = new Map<string, AdminToken[]>()
  for (const t of tokens ?? []) {
    const arr = tokensByChain.get(t.chain_code) ?? []
    arr.push({ symbol: t.symbol, is_native: t.is_native, is_active: t.is_active, decimals: t.decimals })
    tokensByChain.set(t.chain_code, arr)
  }

  const rows: AdminChain[] = (chains ?? []).map(c => ({
    ...c,
    tokens: (tokensByChain.get(c.code) ?? []).sort((a, b) => Number(a.is_native) - Number(b.is_native) || a.symbol.localeCompare(b.symbol)),
  }))

  return FAMILY_ORDER
    .map(family => ({ family, chains: rows.filter(c => c.family === family) }))
    .filter(g => g.chains.length > 0)
}
