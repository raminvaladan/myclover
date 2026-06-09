'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { adminSetCommentDeleted, adminBulkSetCommentsDeleted } from '@/lib/admin/comment-actions'
import type { CommentRow } from '@/lib/admin/comments'
import { ago } from '../ui'
import BanCommentModal from './BanCommentModal'

const FLAG_LABEL: Record<string, string> = { link: 'link', domain: 'blocked site', word: 'blocked word' }

/** Render the body with the offending fragment highlighted (first match, ci). */
function Body({ body, match }: { body: string; match: string | null }) {
  if (!match) return <>{body}</>
  const idx = body.toLowerCase().indexOf(match.toLowerCase())
  if (idx === -1) return <>{body}</>
  return (
    <>
      {body.slice(0, idx)}
      <mark className="adm-cmt-hl">{body.slice(idx, idx + match.length)}</mark>
      {body.slice(idx + match.length)}
    </>
  )
}

export default function CommentsTable({ rows }: { rows: CommentRow[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [banUser, setBanUser] = useState<{ id: string; name: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const PENDING_TEXT = 'Submitted for approval — a senior admin will review it.'

  const toggleOne = (c: CommentRow) => {
    setBusy(c.id); setErr(null); setOk(null)
    start(async () => {
      const r = await adminSetCommentDeleted(c.id, !c.deleted)
      setBusy(null)
      if (!r.ok) setErr(r.error)
      else if (r.pending) setOk(PENDING_TEXT)
      else router.refresh()
    })
  }

  const bulk = (deleted: boolean) => {
    const ids = Array.from(sel)
    if (!ids.length) return
    setErr(null); setOk(null)
    start(async () => {
      const r = await adminBulkSetCommentsDeleted(ids, deleted)
      if (!r.ok) setErr(r.error)
      else if (r.pending) { setSel(new Set()); setOk(PENDING_TEXT) }
      else { setSel(new Set()); router.refresh() }
    })
  }

  const toggleSel = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const allChecked = rows.length > 0 && rows.every((r) => sel.has(r.id))
  const toggleAll = () => setSel(allChecked ? new Set() : new Set(rows.map((r) => r.id)))

  return (
    <>
      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}

      {sel.size > 0 && (
        <div className="adm-bulkbar">
          <span><b>{sel.size}</b> selected</span>
          <div className="adm-bulkbar-btns">
            <button type="button" className="adm-rowbtn danger" disabled={pending} onClick={() => bulk(true)}>Delete selected</button>
            <button type="button" className="adm-rowbtn" disabled={pending} onClick={() => bulk(false)}>Restore selected</button>
            <button type="button" className="adm-clear" onClick={() => setSel(new Set())}>Clear</button>
          </div>
        </div>
      )}

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {rows.length === 0 ? (
          <div className="adm-empty">No comments match these filters 🍃</div>
        ) : (
          <table className="adm-table adm-cmttable">
            <thead>
              <tr>
                <th style={{ width: 28 }}>
                  <input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label="Select all" />
                </th>
                <th>User</th>
                <th>Comment</th>
                <th>Lottery</th>
                <th>When</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={c.deleted ? 'deleted' : ''}>
                  <td>
                    <input type="checkbox" checked={sel.has(c.id)} onChange={() => toggleSel(c.id)} aria-label="Select" />
                  </td>
                  <td>
                    <Link href={`/admin/users/${c.user.id}`} className="adm-ucell">
                      {c.user.avatarUrl
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img className="adm-uav" src={c.user.avatarUrl} alt="" />
                        : <div className="adm-uav fallback">{(c.user.name || '?').charAt(0).toUpperCase()}</div>}
                      <span className="adm-ucell-txt">
                        <span className="adm-ucell-name">{c.user.name}</span>
                        {c.user.username && <span className="adm-ucell-sub">@{c.user.username}</span>}
                      </span>
                    </Link>
                  </td>
                  <td>
                    <div className="adm-cmt-body">
                      {c.isReply && <span className="adm-cmt-tag">reply</span>}
                      <Body body={c.body} match={c.flag?.match ?? null} />
                    </div>
                    {c.flag && (
                      <span className="adm-flag block" title="Matches a current filter rule">
                        ⚑ {FLAG_LABEL[c.flag.kind] || c.flag.kind}
                      </span>
                    )}
                  </td>
                  <td>
                    {c.lottery
                      ? <Link href={`/admin/lotteries/${c.lottery.id}`} className="adm-tlink adm-cmt-lot">{c.lottery.title}</Link>
                      : <span className="muted">—</span>}
                  </td>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{ago(c.createdAt)}</td>
                  <td>
                    <div className="adm-rowacts">
                      <button
                        className={`adm-rowbtn ${c.deleted ? '' : 'danger'}`}
                        disabled={pending && busy === c.id}
                        onClick={() => toggleOne(c)}
                      >
                        {busy === c.id ? '…' : c.deleted ? 'Restore' : 'Delete'}
                      </button>
                      <button
                        className="adm-rowbtn"
                        onClick={() => setBanUser({ id: c.user.id, name: c.user.name })}
                      >
                        Mute
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {banUser && <BanCommentModal user={banUser} onClose={() => setBanUser(null)} />}
    </>
  )
}
