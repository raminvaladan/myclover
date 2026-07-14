'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations, useLocale } from 'next-intl'

/**
 * MY CLOVER — the user's own active devices, shown inside the Security card.
 * Lists every login session (browser · OS, approximate location + flag, IP,
 * last-active) served by /api/account/sessions, badges the device the user is
 * on right now, and lets them end any other session. Styled to match the
 * premium account cards (ivory · forest green · gold).
 */

const GREEN = '#1C3F2A', GREEN_MID = '#2E6B50', GOLD = '#C79226'

interface DeviceSession {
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

// ── device glyphs (stroke, currentColor) ──────────────────────────────────────
const DEV: Record<DeviceSession['device'], string[]> = {
  Desktop: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8 21h8', 'M12 17v4'],
  Mobile: ['M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M12 18h.01'],
  Tablet: ['M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M12 18h.01'],
  Server: ['M4 3h16a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M4 15h16a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2z', 'M6.5 6.5h.01', 'M6.5 18.5h.01'],
  Unknown: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
}
function DevIcon({ device, size = 18 }: { device: DeviceSession['device']; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {DEV[device].map((d, i) => <path key={i} d={d} />)}
    </svg>
  )
}

function flag(cc: string | null): string {
  if (!cc || cc.length !== 2) return ''
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)))
}

function useTimeAgo(locale: string) {
  return useCallback((iso: string | null): string => {
    if (!iso) return '—'
    const diff = Date.now() - new Date(iso).getTime()
    let rtf: Intl.RelativeTimeFormat
    try { rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }) }
    catch { rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) }
    const mins = Math.round(diff / 60000)
    if (Math.abs(mins) < 1) return rtf.format(0, 'minute')
    if (Math.abs(mins) < 60) return rtf.format(-mins, 'minute')
    const hrs = Math.round(mins / 60)
    if (Math.abs(hrs) < 24) return rtf.format(-hrs, 'hour')
    const days = Math.round(hrs / 24)
    if (Math.abs(days) < 30) return rtf.format(-days, 'day')
    const months = Math.round(days / 30)
    return rtf.format(-months, 'month')
  }, [locale])
}

export default function SecurityDevices({ onToast }: { onToast?: (msg: string, ok: boolean) => void }) {
  const t = useTranslations('account')
  const locale = useLocale()
  const timeAgo = useTimeAgo(locale)

  const [sessions, setSessions] = useState<DeviceSession[] | null>(null)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/sessions', { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const data = await res.json()
      setSessions(data.sessions ?? [])
      setCurrentId(data.currentSessionId ?? null)
    } catch {
      setError(true)
      setSessions([])
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function terminate(id: string) {
    if (typeof window !== 'undefined' && !window.confirm(t('security.devices.confirmTerminate'))) return
    setBusyId(id)
    try {
      const res = await fetch(`/api/account/sessions?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!res.ok) throw new Error()
      setSessions((prev) => prev?.filter((s) => s.id !== id) ?? null)
      onToast?.(t('security.devices.terminatedToast'), true)
    } catch {
      onToast?.(t('security.devices.errTerminate'), false)
    } finally {
      setBusyId(null)
    }
  }

  // current device first, then most-recently-active
  const ordered = sessions
    ? [...sessions].sort((a, b) => {
        if (a.id === currentId) return -1
        if (b.id === currentId) return 1
        return new Date(b.lastActiveAt ?? 0).getTime() - new Date(a.lastActiveAt ?? 0).getTime()
      })
    : null

  return (
    <div className="mt-3 pt-3.5" style={{ borderTop: '1px dashed var(--border)' }}>
      <div className="flex items-center justify-between mb-2.5 px-0.5">
        <p className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
          {t('security.devices.title')}
        </p>
        {ordered && ordered.length > 0 && (
          <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            {t('security.devices.count', { count: ordered.length })}
          </span>
        )}
      </div>

      {ordered === null ? (
        <div className="rounded-xl px-3.5 py-4 text-center text-[13px]" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
          {t('security.devices.loading')}
        </div>
      ) : error ? (
        <div className="rounded-xl px-3.5 py-4 text-center text-[13px]" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
          {t('security.devices.errLoad')}
        </div>
      ) : ordered.length === 0 ? (
        <div className="rounded-xl px-3.5 py-4 text-center text-[13px]" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
          {t('security.devices.empty')}
        </div>
      ) : (
        <div className="space-y-2">
          {ordered.map((s) => {
            const isCurrent = s.id === currentId
            const main = s.isServer ? t('security.devices.serverSession') : `${s.browser}${s.os && s.os !== '—' ? ` · ${s.os}` : ''}`
            const loc = s.location && s.location !== 'Unknown' ? s.location : t('security.devices.unknownLocation')
            return (
              <div key={s.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5"
                style={{
                  background: isCurrent ? 'rgba(46,107,80,0.06)' : 'var(--bg-input)',
                  border: isCurrent ? '1px solid rgba(46,107,80,0.28)' : '1px solid var(--border)',
                  opacity: s.expired ? 0.6 : 1,
                }}>
                {/* device tile */}
                <div className="grid place-items-center rounded-xl flex-shrink-0"
                  style={{ width: 40, height: 40, background: isCurrent ? `linear-gradient(135deg,${GREEN},${GREEN_MID})` : 'var(--bg-card)', border: isCurrent ? 'none' : '1px solid var(--border)', color: isCurrent ? '#fff' : 'var(--accent)' }}>
                  <DevIcon device={s.device} />
                </div>

                {/* details */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{main}</span>
                    {isCurrent && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold"
                        style={{ background: 'rgba(46,107,80,0.14)', color: 'var(--success)', border: '1px solid rgba(46,107,80,0.3)' }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />
                        {t('security.devices.thisDevice')}
                      </span>
                    )}
                    {s.expired && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded" style={{ background: 'var(--bg-card)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>
                        {t('security.devices.expired')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                    {s.countryCode && <span aria-hidden style={{ fontSize: 13 }}>{flag(s.countryCode)}</span>}
                    <span className="truncate">{loc}</span>
                    {s.ip && <><span style={{ opacity: 0.4 }}>·</span><span className="font-mono">{s.ip}</span></>}
                  </div>
                  <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('security.devices.lastActive', { time: timeAgo(s.lastActiveAt) })}
                  </p>
                </div>

                {/* action */}
                {!isCurrent && (
                  <button onClick={() => terminate(s.id)} disabled={busyId === s.id}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg flex-shrink-0"
                    style={{ background: 'rgba(192,73,47,0.07)', border: '1px solid rgba(192,73,47,0.24)', color: 'var(--error)', cursor: busyId === s.id ? 'default' : 'pointer', opacity: busyId === s.id ? 0.6 : 1 }}>
                    {busyId === s.id ? t('security.devices.terminating') : t('security.devices.terminate')}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      <p className="text-[11px] mt-2 px-0.5" style={{ color: 'var(--text-secondary)' }}>
        {t('security.devices.hint')}
      </p>
    </div>
  )
}
