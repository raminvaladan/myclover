import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { chainBrand } from '@/lib/chains'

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

/**
 * One entry per chain BRAND (TRON, BNB, Base, Arbitrum, Polygon, Ethereum, Solana) with its two
 * environment rows (testnet + mainnet). This is what the redesigned /admin/network command center
 * renders — a single card per network with an on/off toggle and a testnet⇄mainnet switch, instead of
 * one card per raw row. `isCore` marks TRON: the platform's bound settlement network (always active;
 * its environment is the money-critical current_network flip, not a plain is_active toggle).
 */
export interface BrandNetwork {
  brand: string
  family: ChainFamily
  label: string
  nativeSymbol: string
  addressFormat: string
  isCore: boolean
  testnet: AdminChain | null
  mainnet: AdminChain | null
}

export async function getBrandRegistry(): Promise<BrandNetwork[]> {
  const groups = await getChainRegistry()
  const all = groups.flatMap(g => g.chains)

  const byBrand = new Map<string, AdminChain[]>()
  for (const c of all) {
    const brand = chainBrand(c.code)
    const arr = byBrand.get(brand) ?? []
    arr.push(c)
    byBrand.set(brand, arr)
  }

  const brands: (BrandNetwork & { _sort: number })[] = []
  for (const [brand, rows] of byBrand) {
    const testnet = rows.find(r => r.is_testnet) ?? null
    const mainnet = rows.find(r => !r.is_testnet) ?? null
    const rep = mainnet ?? testnet
    if (!rep) continue
    brands.push({
      brand,
      family: rep.family,
      // The mainnet row carries the clean brand name ("Base", "TRON", "BNB Smart Chain", …).
      label: (mainnet ?? testnet)!.display_name,
      nativeSymbol: rep.native_symbol,
      addressFormat: rep.address_format,
      isCore: rep.family === 'tron',
      testnet,
      mainnet,
      _sort: Math.min(...rows.map(r => r.sort_order)),
    })
  }
  return brands.sort((a, b) => a._sort - b._sort).map(({ _sort, ...b }) => b)
}
