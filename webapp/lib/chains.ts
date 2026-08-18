/**
 * MY CLOVER — multi-chain registry (client-safe, no secrets).
 *
 * Reads the DB `public.chains` / `public.tokens` registries (public-read RLS + anon grant),
 * so the SAME rows drive the creator picker, the deposit picker and the admin network page.
 * This is the multi-chain counterpart to the TRON-only `lib/network.ts` (which stays the
 * source of truth for the single ACTIVE TRON network + its receipts). Nothing here is
 * hardcoded per chain — activation is a `chains.is_active` flag flip in the DB.
 *
 * KEY VOCABULARY: `chains.code` (e.g. 'tron_nile','bsc_mainnet') is the value stored on
 * wallets.network / lotteries.network / transactions.network. It is NOT the short
 * 'nile'/'mainnet' NetworkCode from lib/network.ts — don't conflate the two.
 */

export type ChainFamily = 'tron' | 'evm' | 'solana'
export type AddressFormat = 'tron' | 'evm' | 'solana'

/**
 * The active network's NATIVE settlement coin symbol, for platform-wide UI that isn't tied to one
 * lottery (filter bar, Pro page, wallet deposit hint, marketing). The platform runs ONE active
 * network at a time — TRON today, so its native coin is TRX. When a non-TRON network is activated
 * this becomes the active chain's `native_symbol`; keep it a single source so those call sites don't
 * hardcode 'TRX'. Lottery-SPECIFIC displays use that lottery's own `native_symbol` instead.
 */
export const PLATFORM_NATIVE_SYMBOL = 'TRX'

/**
 * Native coin a treasury sweep leaves behind so the transfer can pay its own on-chain burn (and a
 * fresh cold address's one-time account-creation cost). Display-only — the backend enforces the real
 * value from `ChainGas.For(network).NativePerTransferSmallest`; keep the two in step.
 */
export const PLATFORM_NATIVE_SWEEP_HEADROOM = 5

export interface Chain {
  code: string
  family: ChainFamily
  display_name: string
  is_testnet: boolean
  native_symbol: string
  native_decimals: number
  address_format: AddressFormat
  is_active: boolean
  sort_order: number
  explorer_base: string | null
}

export interface Token {
  chain_code: string
  symbol: string
  contract_address: string | null
  decimals: number
  is_native: boolean
  is_active: boolean
}

/** The columns a client picker needs — keep in sync with the Supabase select() strings. */
export const CHAIN_COLUMNS =
  'code,family,display_name,is_testnet,native_symbol,native_decimals,address_format,is_active,sort_order,explorer_base'
export const TOKEN_COLUMNS = 'chain_code,symbol,contract_address,decimals,is_native,is_active'

// ── Address-format validation (money-critical: a wrong-network paste loses funds) ──────────

/** base58 alphabet (Bitcoin/TRON/Solana) — no 0 O I l. */
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/

/** Validate a deposit/withdraw address against a chain's address_format. */
export function isValidAddress(format: AddressFormat, addr: string): boolean {
  const a = (addr || '').trim()
  if (!a) return false
  switch (format) {
    // TRON base58check, always starts 'T', 34 chars.
    case 'tron':
      return a.length === 34 && a.startsWith('T') && BASE58.test(a)
    // EVM hex, '0x' + 40 hex chars.
    case 'evm':
      return /^0x[0-9a-fA-F]{40}$/.test(a)
    // Solana base58 pubkey, 32–44 chars (no checksum prefix).
    case 'solana':
      return a.length >= 32 && a.length <= 44 && BASE58.test(a)
    default:
      return false
  }
}

/** A short, non-translated technical example of a chain's address shape (for UI hints). */
export function addressFormatExample(format: AddressFormat): string {
  switch (format) {
    case 'tron':
      return 'T… (34 chars)'
    case 'evm':
      return '0x… (42 chars)'
    case 'solana':
      return '… (base58, 32–44)'
    default:
      return ''
  }
}

// ── Explorer URLs (generalized off chains.explorer_base + address_format) ──────────────────

/** Split an explorer_base that may carry a query (Solana devnet: '…/?cluster=devnet'). */
function splitBase(base: string): { path: string; query: string } {
  const i = base.indexOf('?')
  if (i === -1) return { path: base.replace(/\/$/, ''), query: '' }
  return { path: base.slice(0, i).replace(/\/$/, ''), query: base.slice(i) }
}

function explorerUrl(chain: Chain | null | undefined, kind: 'tx' | 'address', value: string): string {
  if (!chain?.explorer_base) return ''
  const { path, query } = splitBase(chain.explorer_base)
  switch (chain.address_format) {
    // Tronscan is a hash-router SPA: https://tronscan.org/#/transaction/<h>
    case 'tron':
      return `${path}/#/${kind === 'tx' ? 'transaction' : 'address'}/${value}`
    // Etherscan-family + Solana explorer both use /tx and /address.
    case 'evm':
    case 'solana':
      return `${path}/${kind}/${value}${query}`
    default:
      return ''
  }
}

export function explorerTxUrlFor(chain: Chain | null | undefined, hash: string): string {
  return explorerUrl(chain, 'tx', hash)
}

export function explorerAddressUrlFor(chain: Chain | null | undefined, address: string): string {
  return explorerUrl(chain, 'address', address)
}

// ── Chain "brand" (family-agnostic) ─────────────────────────────────────────────────────────

/**
 * A chain's BRAND = its code minus the trailing network segment (everything before the last '_').
 * base_sepolia→'base', base_mainnet→'base', bsc_testnet→'bsc', arbitrum_sepolia→'arbitrum',
 * tron_nile→'tron', solana_devnet→'solana'. This is what collapses the testnet/mainnet variants of
 * the SAME chain into one picker option — unlike `family`, which would WRONGLY merge the four EVM
 * chains (BSC/Base/Arbitrum/Polygon are all family='evm') into a single entry.
 */
export function chainBrand(code: string): string {
  const i = code.lastIndexOf('_')
  return i === -1 ? code : code.slice(0, i)
}

// ── Native settlement symbol per brand ────────────────────────────────────────────────────────

/**
 * Native coin symbol for a chain code, e.g. 'tron_mainnet' → 'TRX'. Brand-keyed, so testnet and
 * mainnet answer the same thing, and TRX is the fallback for an unmapped brand.
 *
 * Lived in `lib/seo/snapshots.ts` until marketplace P2 needed it in `lib/seo/jsonld.ts`, which is
 * deliberately kept free of `import 'server-only'` — a value import from snapshots would have
 * dragged the service-role client into a module the client bundle can reach. It belongs here anyway:
 * "which coin does this chain settle in" is a property of the chain registry, not of SEO, and it is
 * already keyed by this file's own `chainBrand`.
 */
const SYMBOL_BY_BRAND: Record<string, string> = {
  tron: 'TRX', bsc: 'BNB', base: 'ETH', arbitrum: 'ETH', ethereum: 'ETH', polygon: 'POL', solana: 'SOL',
}
export function nativeSymbolForNetwork(network?: string | null): string {
  if (!network) return PLATFORM_NATIVE_SYMBOL
  return SYMBOL_BY_BRAND[chainBrand(network)] ?? PLATFORM_NATIVE_SYMBOL
}

// ── Chain glyphs (brand-keyed PNG icons under /public/icons) ──────────────────────────────────

/**
 * Per-BRAND coin/chain icon. Keyed by `chainBrand(code)` so testnet/mainnet variants share one
 * asset AND the four EVM chains stay distinct (base≠arbitrum≠polygon≠bsc even though all are ETH/…).
 * Returns null for an unmapped brand so callers can fall back to a lettered circle.
 */
const BRAND_ICON: Record<string, string> = {
  tron: '/icons/tron.png',
  bsc: '/icons/bnb.png',
  base: '/icons/base.png',
  arbitrum: '/icons/arb.png',
  polygon: '/icons/pol.png',
  ethereum: '/icons/eth.png',
  solana: '/icons/sol.png',
}

/** The icon path for a chain code (e.g. 'base_sepolia' → '/icons/base.png'), or null if unmapped. */
export function chainIcon(code: string): string | null {
  return BRAND_ICON[chainBrand(code)] ?? null
}

// ── Brand collapsing (creator picker shows one entry per chain "brand") ──────────────────────

/**
 * One selectable option in the creator picker. The creator picks a chain BRAND (TRON, BSC, …);
 * the platform's active network within that family is what actually settles. testnet↔mainnet is
 * a platform-wide switch (see lib/network.ts / /admin/network), NOT a per-lottery creator choice.
 */
export interface ChainOption {
  /** the chains.code that will be sent as `network` (the servable one for the family). */
  code: string
  family: ChainFamily
  displayName: string
  nativeSymbol: string
  addressFormat: AddressFormat
  isTestnet: boolean
  /** true when a lottery can be created + minted on this chain RIGHT NOW. */
  selectable: boolean
}

/**
 * Is a chain servable *today* — i.e. can the Go wallet service mint on it right now?
 * TRON is single-network by construction (bound to exactly one of nile/mainnet =
 * active_network_dbvalue()); the other TRON network is is_active in the registry but NOT
 * mintable while the service is bound elsewhere. EVM/Solana become servable once Ramin flips
 * is_active AND sets the RPC env AND restarts Go (the .NET is_active flag is the first gate;
 * Go's registry is the final one). So: active + (non-TRON, or the active TRON network).
 */
export function isServable(chain: Chain, activeNetworkDbValue: string | null | undefined): boolean {
  if (!chain.is_active) return false
  if (chain.family === 'tron') return chain.code === activeNetworkDbValue
  return true
}

/**
 * Collapse the raw chain rows into one creator option per BRAND — the servable chain if the brand
 * has one, else the brand's mainnet row shown as "coming soon". Grouping by brand (not family) keeps
 * the two TRON rows (nile/mainnet) as ONE "TRON" option AND, critically, keeps the four EVM chains
 * (BSC/Base/Arbitrum/Polygon) as FOUR distinct options instead of collapsing them into one "EVM".
 * Sorted selectable-first, then by the representative chain's sort_order.
 */
export function creatorChainOptions(
  chains: Chain[],
  activeNetworkDbValue: string | null | undefined,
): ChainOption[] {
  const byBrand = new Map<string, Chain[]>()
  for (const c of [...chains].sort((a, b) => a.sort_order - b.sort_order)) {
    const brand = chainBrand(c.code)
    const arr = byBrand.get(brand) ?? []
    arr.push(c)
    byBrand.set(brand, arr)
  }

  const options: (ChainOption & { _sort: number })[] = []
  for (const rows of byBrand.values()) {
    const servable = rows.find(c => isServable(c, activeNetworkDbValue))
    // Representative for display: the servable chain, else the brand's mainnet (non-testnet)
    // row, else the first row. Collapses e.g. base_sepolia + base_mainnet into ONE "Base".
    const rep = servable ?? rows.find(c => !c.is_testnet) ?? rows[0]
    if (!rep) continue
    options.push({
      code: rep.code,
      family: rep.family,
      displayName: rep.display_name,
      nativeSymbol: rep.native_symbol,
      addressFormat: rep.address_format,
      isTestnet: rep.is_testnet,
      selectable: !!servable,
      _sort: rep.sort_order,
    })
  }
  return options
    .sort((a, b) => (a.selectable !== b.selectable ? (a.selectable ? -1 : 1) : a._sort - b._sort))
    .map(({ _sort, ...o }) => o)
}

/** The chain's NATIVE settlement coin (native-coin-only) as a single-element list — every lottery settles
 * in its chain's own native coin (TRX/BNB/ETH/POL/SOL), so there is no token to choose. */
export function settlementTokens(tokens: Token[], chainCode: string): Token[] {
  return tokens.filter(t => t.chain_code === chainCode && t.is_active && t.is_native)
}
