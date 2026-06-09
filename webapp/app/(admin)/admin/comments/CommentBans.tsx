'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { adminLiftCommentBan } from '@/lib/admin/comment-actions'
import { fmtDateTime } from '../ui'

interface Ban {
  userId: string
  name: string
  username: string | null
  avatarUrl: string | null
  until: string
  reason: string | null
}

export default function CommentBans({ bans }: { bans: Ban[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  if (bans.length === 0) return null

  const lift = (userId: string) => {
    setBusy(userId); setErr(null); setOk(null)
    start(async () => {
      const r = await adminLiftCommentBan(userId)
      setBusy(null)
      if (!r.ok) setErr(r.error)
      else if (r.pending) setOk('Submitted for approval — a senior admin will review it.')
      else router.refresh()
    })
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Active comment mutes</h3>
        <span>{bans.length}</span>
      </div>
      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}
      <div className="adm-banlist">
        {bans.map((b) => (
          <div className="adm-banrow" key={b.userId}>
            {b.avatarUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img className="adm-uav" src={b.avatarUrl} alt="" />
              : <div className="adm-uav fallback">{(b.name || '?').charAt(0).toUpperCase()}</div>}
            <div className="adm-banrow-main">
              <Link href={`/admin/users/${b.userId}`} className="adm-tlink">{b.name}</Link>
              <div className="adm-banrow-sub">
                until <b>{fmtDateTime(b.until)}</b>
                {b.reason ? <> · <span className="muted">{b.reason}</span></> : null}
              </div>
            </div>
            <button
              type="button" className="adm-rowbtn" disabled={pending && busy === b.userId}
              onClick={() => lift(b.userId)}
            >
              {busy === b.userId ? '…' : 'Lift mute'}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
