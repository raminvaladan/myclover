import { getAudienceCounts, listBroadcasts } from '@/lib/admin/broadcast'
import { requireCapability } from '@/lib/admin/guard'
import { num, fmtDateTime } from '../ui'
import BroadcastForm from './BroadcastForm'

export const dynamic = 'force-dynamic'

export default async function AdminBroadcastPage() {
  await requireCapability('broadcast.send')
  const [counts, recent] = await Promise.all([getAudienceCounts(), listBroadcasts()])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Broadcast</h1>
          <p>Send an announcement to everyone&apos;s notification feed at once.</p>
        </div>
      </header>

      <BroadcastForm counts={counts} />

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Recent broadcasts</h3><span>{num(recent.length)}</span></div>
        {recent.length === 0 ? (
          <div className="adm-empty">No announcements sent yet 📢</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Announcement</th><th>Audience</th><th style={{ textAlign: 'right' }}>Sent</th><th style={{ textAlign: 'right' }}>Read</th><th>When</th></tr>
            </thead>
            <tbody>
              {recent.map((b) => (
                <tr key={b.id}>
                  <td>
                    <div className="adm-ucell-name">{b.title}</div>
                    <div className="adm-ucell-sub" style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.body}</div>
                  </td>
                  <td className="muted">{b.audience}</td>
                  <td className="num">{num(b.recipients)}</td>
                  <td className="num">{num(b.read)} <span className="muted">({b.recipients ? Math.round((b.read / b.recipients) * 100) : 0}%)</span></td>
                  <td className="muted">{fmtDateTime(b.sentAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
