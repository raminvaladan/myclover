'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminMessageUser, adminGetMessages, type AdminMessage } from '@/lib/admin/actions'
import { ago } from '../../ui'

interface Conversation {
  id: string
  withName: string
  withId: string
  lastMessage: string | null
  lastMessageAt: string | null
}

export default function UserMessages({ userId, conversations }: { userId: string; conversations: Conversation[] }) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const [openId, setOpenId] = useState<string | null>(null)
  const [thread, setThread] = useState<AdminMessage[]>([])
  const [loading, setLoading] = useState(false)

  const send = async () => {
    const body = text.trim()
    if (!body) return
    setSending(true); setErr(null); setOk(null)
    try {
      const r = await adminMessageUser(userId, body)
      if (!r.ok) { setErr(r.error); return }
      setText('')
      if (r.pending) { setOk('Submitted for approval — a senior admin will review it.'); return }
      router.refresh()
    } finally { setSending(false) }
  }

  const toggle = async (cid: string) => {
    if (openId === cid) { setOpenId(null); return }
    setOpenId(cid); setThread([]); setLoading(true)
    try {
      const r = await adminGetMessages(cid)
      if (r.ok) setThread(r.messages)
    } finally { setLoading(false) }
  }

  return (
    <div className="adm-panel">
      <div className="adm-panel-h"><h3>Messages</h3><span>{conversations.length} conversations</span></div>

      {/* composer — message this user directly */}
      <div className="adm-composer">
        <textarea
          className="adm-input adm-textarea"
          rows={2}
          placeholder="Message this user as MY CLOVER…"
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="adm-btn primary" disabled={sending || !text.trim()} onClick={send}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {err && <div className="adm-err" style={{ marginBottom: '.7rem' }}>{err}</div>}
      {ok && <div className="adm-ok" style={{ marginBottom: '.7rem' }}>{ok}</div>}

      {conversations.length === 0 ? (
        <div className="adm-empty">No conversations yet</div>
      ) : (
        <div className="adm-convlist">
          {conversations.map((c) => (
            <div key={c.id} className="adm-conv">
              <button className="adm-conv-row" onClick={() => toggle(c.id)}>
                <span className="adm-conv-with">{c.withName}</span>
                <span className="adm-conv-last">{c.lastMessage || '—'}</span>
                <span className="adm-conv-when muted">{ago(c.lastMessageAt)}</span>
                <span className="adm-conv-chev">{openId === c.id ? '▾' : '▸'}</span>
              </button>
              {openId === c.id && (
                <div className="adm-thread">
                  {loading ? <div className="adm-empty">Loading…</div>
                    : thread.length === 0 ? <div className="adm-empty">No messages</div>
                    : thread.map((m) => (
                      <div key={m.id} className={`adm-msg ${m.mine ? 'mine' : ''}`}>
                        <div className="adm-msg-meta">{m.sender} · {ago(m.createdAt)}</div>
                        <div className={`adm-msg-bubble ${m.deleted ? 'deleted' : ''}`}>{m.body}</div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
