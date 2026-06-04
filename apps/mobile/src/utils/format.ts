/** On-chain integer base: 1 USDT (TRC-20) = 1,000,000 sun. */
export const SUN = 1_000_000

export const toUsdt = (sun: number): number => (sun ? sun / SUN : 0)
export const toSun = (usdt: number): number => Math.round(usdt * SUN)

/** Thousand-separated USDT string (Hermes-safe, no Intl dependency). */
export function fmtUsdt(sun: number, fractionDigits = 2): string {
  const v = toUsdt(sun)
  const [int, frac = ''] = v.toFixed(fractionDigits).split('.')
  const withSep = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fractionDigits > 0 ? `${withSep}.${frac}` : withSep
}

/** Thousand-separated decimal for a plain number (e.g. an on-chain USDT float). */
export function fmtNum(n: number, fractionDigits = 2): string {
  const [int, frac = ''] = (n ?? 0).toFixed(fractionDigits).split('.')
  const withSep = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fractionDigits > 0 ? `${withSep}.${frac}` : withSep
}

export const pad = (n: number): string => String(n).padStart(2, '0')

export interface TimeParts {
  d: number
  h: number
  m: number
  s: number
  ended: boolean
}

export function countdown(targetMs: number, nowMs: number): TimeParts {
  const diff = targetMs - nowMs
  if (diff <= 0) return { d: 0, h: 0, m: 0, s: 0, ended: true }
  return {
    d: Math.floor(diff / 86_400_000),
    h: Math.floor((diff % 86_400_000) / 3_600_000),
    m: Math.floor((diff % 3_600_000) / 60_000),
    s: Math.floor((diff % 60_000) / 1000),
    ended: false,
  }
}

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime()
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000))
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d ago`
  const w = Math.floor(d / 7)
  if (w < 5) return `${w}w ago`
  const mo = Math.floor(d / 30)
  if (mo < 12) return `${mo}mo ago`
  return `${Math.floor(d / 365)}y ago`
}

export function shortAddress(addr?: string | null, lead = 6, tail = 4): string {
  if (!addr) return ''
  if (addr.length <= lead + tail + 1) return addr
  return `${addr.slice(0, lead)}…${addr.slice(-tail)}`
}

export function initials(name?: string | null): string {
  if (!name) return '?'
  const parts = name.trim().split(/[\s_]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}
