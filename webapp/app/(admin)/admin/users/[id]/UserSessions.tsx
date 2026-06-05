'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminTerminateSession, adminTerminateAllSessions } from '@/lib/admin/actions'
import type { SessionInfo } from '@/lib/admin/sessions'
import { num, fmtDateTime, ago } from '../../ui'

function flag(cc: string | null): string {
  if (!cc || cc.length !== 2) return ''
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)))
}

const deviceIcon: Record<SessionInfo['device'], string> = {
  Desktop: '🖥', Mobile: '📱', Tablet: '📲', Server: '🖧', Unknown: '❔',
}

export default function UserSessions({ userId, sessions }: { userId: string; sessions: SessionInfo[] }) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const kill = async (sessionId: string) => {
    if (!confirm('Terminate this session? The device will be signed out on its next refresh.')) return
    setBusyId(sessionId); setErr(null)
    try {
      const r = await adminTerminateSession(userId, sessionId)
      if (!r.ok) setErr(r.error); else router.refresh()
    } finally { setBusyId(null) }
  }

  const killAll = async () => {
    if (!confirm('Terminate ALL sessions for this user? They will be signed out everywhere.')) return
    setBusyId('all'); setErr(null)
    try {
      const r = await adminTerminateAllSessions(userId)
      if (!r.ok) setErr(r.error); else router.refresh()
    } finally { setBusyId(null) }
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Sessions &amp; devices</h3>
        {sessions.length > 0 && (
          <button className="adm-rowbtn danger" disabled={!!busyId} onClick={killAll}>
            {busyId === 'all' ? 'Working…' : 'Terminate all'}
          </button>
        )}
      </div>

      {err && <div className="adm-err" style={{ marginBottom: '.7rem' }}>{err}</div>}

      {sessions.length === 0 ? (
        <div className="adm-empty">No active sessions</div>
      ) : (
        <table className="adm-table">
          <thead>
            <tr><th>Device</th><th>Location</th><th>IP</th><th>Last active</th><th></th></tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id} style={s.expired ? { opacity: 0.55 } : undefined}>
                <td>
                  <div className="adm-dev">
                    <span className="adm-dev-ic">{deviceIcon[s.device]}</span>
                    <span>
                      <span className="adm-dev-main">{s.browser}{s.isServer ? '' : ` · ${s.os}`}</span>
                      <span className="adm-ucell-sub">{s.device}{s.expired ? ' · expired' : ''}</span>
                    </span>
                  </div>
                </td>
                <td>{s.countryCode && <span style={{ marginRight: 5 }}>{flag(s.countryCode)}</span>}{s.location}</td>
                <td className="mono muted">{s.ip || '—'}</td>
                <td className="muted" title={fmtDateTime(s.lastActiveAt)}>{ago(s.lastActiveAt)}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className="adm-rowbtn danger" disabled={!!busyId} onClick={() => kill(s.id)}>
                    {busyId === s.id ? '…' : 'Terminate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="adm-hint-line">{num(sessions.length)} session(s). Location is an approximate IP lookup; server-side (SSR) sessions show the platform, not a device.</p>
    </div>
  )
}
