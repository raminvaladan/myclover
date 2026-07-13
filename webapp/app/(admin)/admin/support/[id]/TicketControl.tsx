'use client'
/* eslint-disable @next/next/no-img-element -- attachment previews load through the signed-URL redirect route; next/image can't optimize a redirecting endpoint */

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  adminSupportReply, adminSupportSetStatus, adminSupportAssign,
  adminSupportSetPriority, adminSupportSetCategory, adminSupportAddNote,
  type ActionResult,
} from '@/lib/admin/support-actions'
import type { AdminTicketDetail } from '@/lib/admin/support'
import { formatBytes } from '@/lib/support'
import { fmtDateTime } from '../../ui'

const STATUS_LABEL: Record<string, string> = {
  open: 'Open', in_progress: 'In progress', waiting_user: 'Awaiting user', resolved: 'Resolved', closed: 'Closed',
}
const STATUSES = ['open', 'in_progress', 'waiting_user', 'resolved', 'closed']
const PRIORITIES = ['low', 'normal', 'high', 'urgent']

type Att = { id: string; fileName: string; mimeType: string; sizeBytes: number; kind: string }

function Attachments({ items }: { items: Att[] }) {
  if (!items.length) return null
  return (
    <div className="sup-adm-atts">
      {items.map((a) => a.kind === 'image' ? (
        <a key={a.id} href={`/api/support/attachments/${a.id}`} target="_blank" rel="noreferrer" className="sup-adm-att-img">
          <img src={`/api/support/attachments/${a.id}`} alt={a.fileName} loading="lazy" />
        </a>
      ) : (
        <a key={a.id} href={`/api/support/attachments/${a.id}?download=1`} target="_blank" rel="noreferrer" className="sup-adm-att-file">
          <span>{a.kind === 'video' ? '🎬' : '📄'}</span>
          <span className="sup-adm-att-name">{a.fileName}</span>
          <span className="sup-adm-att-size">{formatBytes(a.sizeBytes)}</span>
        </a>
      ))}
    </div>
  )
}

export default function TicketControl({
  detail, categories, admins, me, caps,
}: {
  detail: AdminTicketDetail
  categories: { id: string; name: string }[]
  admins: { id: string; name: string }[]
  me: { id: string; name: string }
  caps: { reply: boolean; assign: boolean; notes: boolean }
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [note, setNote] = useState('')

  const run = (fn: () => Promise<ActionResult>, after?: () => void) => {
    setErr(null); setOk(null)
    start(async () => {
      const r = await fn()
      if (!r.ok) setErr(r.error)
      else if (r.pending) setOk('Submitted for approval — a senior admin will review it.')
      else { after?.(); router.refresh() }
    })
  }

  const sendReply = (status?: string) => {
    if (!reply.trim()) { setErr('Reply is empty'); return }
    run(() => adminSupportReply(detail.id, reply.trim(), status), () => setReply(''))
  }
  const addNote = () => {
    if (!note.trim()) return
    run(() => adminSupportAddNote(detail.id, note.trim()), () => setNote(''))
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <Link href="/admin/support" className="adm-tlink" style={{ fontSize: '.8rem' }}>← Back to queue</Link>
          <h1 style={{ marginTop: '.25rem' }}>
            <span className="muted" style={{ fontWeight: 700, marginRight: '.5rem' }}>#{detail.ticketNumber}</span>
            {detail.subject}
          </h1>
          <p>
            Opened {fmtDateTime(detail.createdAt)} · <span className={`adm-pill st-${detail.status}`}>{STATUS_LABEL[detail.status]}</span>
            {' '}<span className={`adm-prio ${detail.priority}`}>{detail.priority}</span>
          </p>
        </div>
      </header>

      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}

      <div className="sup-adm-grid">
        {/* ── main: conversation + reply + notes ── */}
        <div className="sup-adm-main">
          <div className="adm-panel">
            <div className="adm-panel-h"><h3>Conversation</h3></div>
            <div className="sup-adm-thread">
              {detail.messages.map((m) => (
                <div key={m.id} className={`sup-adm-msg ${m.authorRole === 'admin' ? 'team' : 'user'}`}>
                  <div className="sup-adm-msg-head">
                    <b>{m.authorRole === 'admin' ? (m.author?.name || 'Support') : (m.author?.name || 'User')}</b>
                    <span className="muted">{fmtDateTime(m.createdAt)}</span>
                  </div>
                  {m.body && m.body !== '(attachment)' && <p className="sup-adm-msg-body">{m.body}</p>}
                  <Attachments items={m.attachments} />
                </div>
              ))}
            </div>

            {caps.reply ? (
              <div className="sup-adm-reply">
                <textarea className="adm-input" rows={4} placeholder="Write a reply to the user…"
                  value={reply} onChange={(e) => setReply(e.target.value)} />
                <div className="sup-adm-reply-btns">
                  <button className="adm-btn primary" disabled={pending} onClick={() => sendReply()}>Send reply</button>
                  <button className="adm-btn ghost" disabled={pending} onClick={() => sendReply('resolved')}>Send &amp; resolve</button>
                </div>
              </div>
            ) : (
              <p className="muted" style={{ fontSize: '.8rem', marginTop: '.6rem' }}>You don’t have permission to reply.</p>
            )}
          </div>

          {/* internal notes — hidden from the user, visible to admins */}
          <div className="adm-panel sup-adm-notes">
            <div className="adm-panel-h"><h3>🔒 Internal notes <span className="muted">— only admins can see these</span></h3></div>
            {detail.notes.length === 0 ? (
              <p className="muted" style={{ fontSize: '.82rem' }}>No internal notes yet.</p>
            ) : (
              <div className="sup-adm-notelist">
                {detail.notes.map((n) => (
                  <div key={n.id} className="sup-adm-note">
                    <div className="sup-adm-msg-head">
                      <b>{n.author?.name || 'Admin'}</b><span className="muted">{fmtDateTime(n.createdAt)}</span>
                    </div>
                    <p className="sup-adm-msg-body">{n.body}</p>
                    <Attachments items={n.attachments} />
                  </div>
                ))}
              </div>
            )}
            {caps.notes && (
              <div className="sup-adm-reply">
                <textarea className="adm-input" rows={3} placeholder="Leave a note for other admins…"
                  value={note} onChange={(e) => setNote(e.target.value)} />
                <div className="sup-adm-reply-btns">
                  <button className="adm-btn ghost" disabled={pending} onClick={addNote}>Add note</button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── aside: triage controls ── */}
        <aside className="sup-adm-aside">
          <div className="adm-panel">
            <div className="adm-panel-h"><h3>Triage</h3></div>

            <div className="sup-adm-ctl">
              <label>Assigned to</label>
              {caps.assign ? (
                <>
                  <select className="adm-select" value={detail.assignee?.id || ''} disabled={pending}
                    onChange={(e) => run(() => adminSupportAssign(detail.id, e.target.value || null))}>
                    <option value="">Unassigned</option>
                    {admins.map((a) => <option key={a.id} value={a.id}>{a.name}{a.id === me.id ? ' (me)' : ''}</option>)}
                  </select>
                  {detail.assignee?.id !== me.id && (
                    <button className="adm-btn ghost sm" disabled={pending} style={{ marginTop: '.4rem' }}
                      onClick={() => run(() => adminSupportAssign(detail.id, me.id))}>Assign to me</button>
                  )}
                </>
              ) : (
                <div className="sup-adm-ro">{detail.assignee?.name || 'Unassigned'}</div>
              )}
            </div>

            <div className="sup-adm-ctl">
              <label>Status</label>
              {caps.reply ? (
                <select className="adm-select" value={detail.status} disabled={pending}
                  onChange={(e) => run(() => adminSupportSetStatus(detail.id, e.target.value))}>
                  {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                </select>
              ) : (
                <div className="sup-adm-ro">{STATUS_LABEL[detail.status]}</div>
              )}
            </div>

            <div className="sup-adm-ctl">
              <label>Priority <span className="muted">· user asked: {detail.userPriority}</span></label>
              {caps.assign ? (
                <select className="adm-select" value={detail.priority} disabled={pending}
                  onChange={(e) => run(() => adminSupportSetPriority(detail.id, e.target.value))}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              ) : (
                <div className="sup-adm-ro">{detail.priority}</div>
              )}
            </div>

            <div className="sup-adm-ctl">
              <label>Category</label>
              {caps.assign ? (
                <select className="adm-select" value={detail.categoryId || ''} disabled={pending}
                  onChange={(e) => run(() => adminSupportSetCategory(detail.id, e.target.value || null))}>
                  <option value="">Uncategorized</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : (
                <div className="sup-adm-ro">{detail.categoryName || 'Uncategorized'}</div>
              )}
            </div>
          </div>

          <div className="adm-panel">
            <div className="adm-panel-h"><h3>Reporter</h3></div>
            <div className="sup-adm-reporter">
              {detail.reporter.avatarUrl
                ? <img className="adm-uav" src={detail.reporter.avatarUrl} alt="" />
                : <div className="adm-uav fallback">{detail.reporter.name.charAt(0).toUpperCase()}</div>}
              <div>
                <div className="sup-adm-rep-name">{detail.reporter.name}</div>
                {detail.reporter.username && <div className="muted" style={{ fontSize: '.78rem' }}>@{detail.reporter.username}</div>}
              </div>
            </div>
            {detail.reporter.email && <div className="sup-adm-repline"><span className="muted">Email</span><span>{detail.reporter.email}</span></div>}
            <div className="sup-adm-repline"><span className="muted">First reply</span><span>{detail.firstResponseAt ? fmtDateTime(detail.firstResponseAt) : '—'}</span></div>
            <Link href={`/admin/users/${detail.reporter.id}`} className="adm-btn ghost sm" style={{ marginTop: '.7rem', display: 'inline-flex' }}>View profile</Link>
          </div>
        </aside>
      </div>

      <style>{`
        .sup-adm-grid { display:grid; grid-template-columns: 1fr 320px; gap:1.1rem; align-items:start }
        .sup-adm-main { display:flex; flex-direction:column; gap:1.1rem; min-width:0 }
        .sup-adm-aside { display:flex; flex-direction:column; gap:1.1rem }
        .sup-adm-thread { display:flex; flex-direction:column; gap:.9rem; max-height:56vh; overflow-y:auto; padding-right:.3rem }
        .sup-adm-msg { padding:.7rem .85rem; border-radius:12px; border:1px solid var(--bd); max-width:88% }
        .sup-adm-msg.user { align-self:flex-start; background:var(--card) }
        .sup-adm-msg.team { align-self:flex-end; background:rgba(46,107,80,.07); border-color:rgba(46,107,80,.2) }
        .sup-adm-msg-head { display:flex; align-items:center; justify-content:space-between; gap:.7rem; margin-bottom:.3rem; font-size:.76rem }
        .sup-adm-msg-head b { color:var(--txt); font-weight:700 }
        .sup-adm-msg-head .muted { font-size:.72rem }
        .sup-adm-msg-body { font-size:.86rem; line-height:1.55; color:var(--txt); white-space:pre-wrap; word-break:break-word }
        .sup-adm-atts { display:flex; flex-wrap:wrap; gap:.5rem; margin-top:.5rem }
        .sup-adm-att-img img { max-width:160px; max-height:160px; border-radius:9px; border:1px solid var(--bd); display:block; object-fit:cover }
        .sup-adm-att-file { display:flex; align-items:center; gap:.5rem; padding:.4rem .6rem; border-radius:9px; background:var(--iv2); border:1px solid var(--bd); text-decoration:none; max-width:230px }
        .sup-adm-att-name { font-size:.76rem; color:var(--txt); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
        .sup-adm-att-size { font-size:.68rem; color:var(--muted) }
        .sup-adm-reply { margin-top:.9rem; display:flex; flex-direction:column; gap:.55rem }
        .sup-adm-reply textarea { resize:vertical; font-family:inherit; line-height:1.5 }
        .sup-adm-reply-btns { display:flex; gap:.5rem; flex-wrap:wrap }
        .sup-adm-notes { background:rgba(199,146,38,.05); border-color:rgba(199,146,38,.28) }
        .sup-adm-notelist { display:flex; flex-direction:column; gap:.7rem; margin-bottom:.4rem }
        .sup-adm-note { padding:.6rem .8rem; border-radius:11px; background:rgba(199,146,38,.09); border:1px solid rgba(199,146,38,.24) }
        .sup-adm-ctl { display:flex; flex-direction:column; gap:.35rem; margin-bottom:.9rem }
        .sup-adm-ctl:last-child { margin-bottom:0 }
        .sup-adm-ctl > label { font-size:.74rem; font-weight:700; color:var(--muted) }
        .sup-adm-ctl .adm-select { text-transform:capitalize }
        .sup-adm-ro { font-size:.86rem; color:var(--txt); padding:.3rem 0 }
        .sup-adm-reporter { display:flex; align-items:center; gap:.6rem; margin-bottom:.7rem }
        .sup-adm-rep-name { font-weight:700; color:var(--txt); font-size:.9rem }
        .sup-adm-repline { display:flex; align-items:center; justify-content:space-between; gap:1rem; font-size:.8rem; padding:.3rem 0; border-top:1px solid var(--bd) }
        .sup-adm-repline span:last-child { color:var(--txt); word-break:break-all; text-align:right }
        @media (max-width: 900px) { .sup-adm-grid { grid-template-columns: 1fr } }
      `}</style>
    </>
  )
}
