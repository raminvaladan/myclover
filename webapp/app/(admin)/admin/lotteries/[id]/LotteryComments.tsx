'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminSetCommentDeleted } from '@/lib/admin/actions'
import { num, ago } from '../../ui'

interface Comment { id: string; user: string; body: string; deleted: boolean; createdAt: string }

export default function LotteryComments({ lotteryId, comments }: { lotteryId: string; comments: Comment[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const toggle = async (c: Comment) => {
    setBusy(c.id); setErr(null); setOk(null)
    try {
      const r = await adminSetCommentDeleted(c.id, lotteryId, !c.deleted)
      if (!r.ok) setErr(r.error)
      else if (r.pending) setOk('Submitted for approval — a senior admin will review it.')
      else router.refresh()
    } finally { setBusy(null) }
  }

  return (
    <div className="adm-panel">
      <div className="adm-panel-h"><h3>Comments</h3><span>{num(comments.length)}</span></div>
      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}
      {comments.length === 0 ? <div className="adm-empty">No comments</div> : (
        <table className="adm-table">
          <thead><tr><th>User</th><th>Comment</th><th>When</th><th></th></tr></thead>
          <tbody>
            {comments.map((c) => (
              <tr key={c.id} style={c.deleted ? { opacity: 0.5 } : undefined}>
                <td className="muted">{c.user}</td>
                <td>{c.deleted ? <i className="muted">(deleted)</i> : c.body}</td>
                <td className="muted">{ago(c.createdAt)}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className={`adm-rowbtn ${c.deleted ? '' : 'danger'}`} disabled={busy === c.id} onClick={() => toggle(c)}>
                    {busy === c.id ? '…' : c.deleted ? 'Restore' : 'Delete'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
