/**
 * MY CLOVER — TRON network registry (client-safe, no secrets).
 *
 * The platform runs on ONE network at a time, chosen by the admin on /admin/network
 * and stored in `platform_settings.current_network`. This module is the single place
 * that maps a network to its node URL, USDT TRC-20 contract, explorer, and labels —
 * mirroring the Go wallet service's constants so the two never drift.
 *
 * Per-row links (a historical transaction's explorer URL) should follow that row's own
 * `network` value via networkFromDbValue(), so old testnet links keep working after a
 * switch to mainnet. The *active* network (display defaults, on-chain reads) is read
 * server-side via lib/admin/network.ts.
 */

export type NetworkCode = 'nile' | 'mainnet'

export interface NetworkConfig {
  code: NetworkCode
  /** value stored on wallets.network / transactions.network */
  dbValue: 'tron_nile' | 'tron_mainnet'
  label: string
  short: string
  isTestnet: boolean
  /** explorer prefix incl. the SPA hash, e.g. https://nile.tronscan.org/# */
  explorerBase: string
  /** TronGrid full-node base URL */
  rpcUrl: string
  /** USDT TRC-20 contract on this network */
  usdtContract: string
}

export const NETWORKS: Record<NetworkCode, NetworkConfig> = {
  nile: {
    code: 'nile',
    dbValue: 'tron_nile',
    label: 'TRON Nile — testnet',
    short: 'Nile testnet',
    isTestnet: true,
    explorerBase: 'https://nile.tronscan.org/#',
    rpcUrl: 'https://nile.trongrid.io',
    usdtContract: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
  },
  mainnet: {
    code: 'mainnet',
    dbValue: 'tron_mainnet',
    label: 'TRON Mainnet — live funds',
    short: 'Mainnet',
    isTestnet: false,
    explorerBase: 'https://tronscan.org/#',
    rpcUrl: 'https://api.trongrid.io',
    usdtContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  },
}

export const DEFAULT_NETWORK: NetworkCode = 'nile'


/** Normalize any stored value ('nile'/'mainnet' or 'tron_nile'/'tron_mainnet') to a code. */
export function toNetworkCode(v: unknown): NetworkCode {
  return v === 'mainnet' || v === 'tron_mainnet' ? 'mainnet' : 'nile'
}

/** Resolve a row's stored network value to a code, falling back to the platform default. */
export function networkFromDbValue(v?: string | null): NetworkCode {
  if (v === 'tron_mainnet' || v === 'mainnet') return 'mainnet'
  if (v === 'tron_nile' || v === 'nile') return 'nile'
  return DEFAULT_NETWORK
}

export function explorerTxUrl(hash: string, code: NetworkCode): string {
  return `${NETWORKS[code].explorerBase}/transaction/${hash}`
}

export function explorerAddressUrl(address: string, code: NetworkCode): string {
  return `${NETWORKS[code].explorerBase}/address/${address}`
}

/** Block explorer URL — powers the Live Glass Draw beacon link (the TRON block whose
 *  hash seeds a provably-fair draw). Tronscan is a hash-router SPA: …/#/block/<num>. */
export function explorerBlockUrl(height: number | string, code: NetworkCode): string {
  return `${NETWORKS[code].explorerBase}/block/${height}`
}
