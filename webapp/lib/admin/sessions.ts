import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin device/session inspection.
 *
 * SERVER-ONLY. Reads a user's login sessions from auth.sessions (via the
 * admin_list_sessions RPC, since the auth schema isn't exposed over REST),
 * parses the user-agent into browser/OS/device, and resolves the IP to an
 * approximate city/country. Geo uses a free best-effort lookup and degrades
 * gracefully (just the IP) — and is cached per-IP to avoid repeat calls.
 *
 * Note: because the app uses SSR, some sessions are refreshed/created
 * server-side and carry a synthetic UA ("node" / "Next.js Middleware"); those
 * are labelled as server sessions rather than a real device.
 */

const GEO_URL = process.env.IP_GEO_URL || 'http://ip-api.com/json' // {GEO_URL}/{ip}?fields=...
const GEO_TTL = 6 * 60 * 60 * 1000

export interface SessionInfo {
  id: string
  ip: string | null
  browser: string
  os: string
  device: 'Desktop' | 'Mobile' | 'Tablet' | 'Server' | 'Unknown'
  location: string
  countryCode: string | null
  isServer: boolean
  createdAt: string
  lastActiveAt: string | null
  expired: boolean
}

/* ── user-agent parsing (lightweight, no dependency) ── */
export function parseUserAgent(uaRaw: string | null): { browser: string; os: string; device: SessionInfo['device']; isServer: boolean } {
  const ua = uaRaw || ''
  if (!ua) return { browser: 'Unknown', os: 'Unknown', device: 'Unknown', isServer: false }

  // server-side / non-browser clients (SSR refresh, backend, http libs)
  if (/^node$|Next\.js|undici|axios|python-requests|Go-http|curl|PostgREST/i.test(ua))
    return { browser: 'Server (SSR/API)', os: '—', device: 'Server', isServer: true }
  // native app clients
  if (/okhttp|CFNetwork|Expo|Dart\/|Darwin/i.test(ua) && !/Mozilla/.test(ua))
    return { browser: 'MY CLOVER app', os: /Darwin|CFNetwork/i.test(ua) ? 'iOS' : 'Android', device: 'Mobile', isServer: false }

  // OS
  let os = 'Unknown'
  let m: RegExpMatchArray | null
  if (/Windows NT 10/.test(ua)) os = 'Windows 10/11'
  else if (/Windows NT/.test(ua)) os = 'Windows'
  else if (/iPhone|iPad|iPod/.test(ua)) { m = ua.match(/OS (\d+[_.]\d+)/); os = 'iOS' + (m ? ` ${m[1].replace(/_/g, '.')}` : '') }
  else if (/Android/.test(ua)) { m = ua.match(/Android (\d+(?:\.\d+)?)/); os = 'Android' + (m ? ` ${m[1]}` : '') }
  else if (/Mac OS X/.test(ua)) { m = ua.match(/Mac OS X (\d+[_.]\d+)/); os = 'macOS' + (m ? ` ${m[1].replace(/_/g, '.')}` : '') }
  else if (/CrOS/.test(ua)) os = 'ChromeOS'
  else if (/Linux/.test(ua)) os = 'Linux'

  // browser (order matters)
  let browser = 'Unknown'
  if (/Edg\//.test(ua)) browser = 'Edge'
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera'
  else if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet'
  else if (/Firefox\//.test(ua)) browser = 'Firefox'
  else if (/Chrome\//.test(ua)) browser = 'Chrome'
  else if (/Version\/.*Safari/.test(ua)) browser = 'Safari'

  // device
  let device: SessionInfo['device'] = 'Desktop'
  if (/iPad|Tablet/.test(ua)) device = 'Tablet'
  else if (/Mobi|Android|iPhone|iPod/.test(ua)) device = 'Mobile'
  if (browser === 'Unknown' && os === 'Unknown') device = 'Unknown'

  return { browser, os, device, isServer: false }
}

/* ── IP geolocation (cached, best-effort) ── */
const geoCache = new Map<string, { v: { location: string; countryCode: string | null }; exp: number }>()

function isPrivateIp(ip: string): boolean {
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe80:|fc00:|fd)/i.test(ip) || ip === 'localhost'
}

async function geoLookup(ip: string | null): Promise<{ location: string; countryCode: string | null }> {
  if (!ip) return { location: 'Unknown', countryCode: null }
  if (isPrivateIp(ip)) return { location: 'Local network', countryCode: null }
  const hit = geoCache.get(ip)
  if (hit && hit.exp > Date.now()) return hit.v

  let v = { location: 'Unknown', countryCode: null as string | null }
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 3000)
    const res = await fetch(`${GEO_URL}/${ip}?fields=status,country,countryCode,city,regionName`, { signal: ctrl.signal, cache: 'no-store' })
    clearTimeout(t)
    if (res.ok) {
      const d = await res.json()
      if (d.status === 'success' || d.success === true) {
        const loc = [d.city, d.regionName && d.city !== d.regionName ? d.regionName : null, d.country].filter(Boolean).join(', ')
        v = { location: loc || 'Unknown', countryCode: d.countryCode || d.country_code || null }
      }
    }
  } catch { /* keep Unknown */ }
  geoCache.set(ip, { v, exp: Date.now() + GEO_TTL })
  return v
}

export async function getUserSessions(userId: string): Promise<SessionInfo[]> {
  const { data, error } = await createAdminClient().rpc('admin_list_sessions', { p_user: userId })
  if (error || !data) return []
  const rows = data as { id: string; ip: string | null; user_agent: string | null; created_at: string; updated_at: string; refreshed_at: string | null; not_after: string | null }[]

  const ips = [...new Set(rows.map((r) => r.ip).filter(Boolean) as string[])]
  const geo = new Map<string, { location: string; countryCode: string | null }>()
  await Promise.all(ips.map(async (ip) => { geo.set(ip, await geoLookup(ip)) }))

  return rows.map((r) => {
    const ua = parseUserAgent(r.user_agent)
    const g = r.ip ? geo.get(r.ip) : null
    return {
      id: r.id,
      ip: r.ip,
      browser: ua.browser,
      os: ua.os,
      device: ua.device,
      isServer: ua.isServer,
      location: g?.location ?? 'Unknown',
      countryCode: g?.countryCode ?? null,
      createdAt: r.created_at,
      lastActiveAt: r.refreshed_at || r.updated_at || r.created_at,
      expired: r.not_after ? new Date(r.not_after) < new Date() : false,
    }
  })
}
