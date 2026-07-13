'use client'
/* eslint-disable @next/next/no-img-element -- attachment previews load through the signed-URL redirect route; next/image can't optimize a redirecting endpoint */

import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, isAllowedAttachment, formatBytes,
  type SupportStatus, type SupportPriority,
} from '@/lib/support'
import PageLoader from '@/components/PageLoader'

interface Ticket {
  id: string; ticket_number: number; subject: string; status: SupportStatus
  priority: SupportPriority; created_at: string
  category: { slug: string; name_i18n: Record<string, string> } | null
}
interface Message { id: string; author_role: 'user' | 'admin'; body: string; created_at: string }
interface Attachment { id: string; message_id: string | null; file_name: string; mime_type: string; size_bytes: number; kind: string }
type ThreadResult = { ticket: Ticket; messages: Message[]; attach: Attachment[] } | 'missing' | null

export default function TicketThreadPage() {
  const t = useTranslations('support')
  const locale = useLocale()
  const router = useRouter()
  const { id } = useParams<{ id: string }>()
  const fileRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  const [ticket, setTicket] = useState<Ticket | null | 'missing'>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [attach, setAttach] = useState<Attachment[]>([])
  const [reply, setReply] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const fetchThread = useCallback(async (): Promise<ThreadResult> => {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.replace('/login'); return null }
    const { data: tk } = await supabase
      .from('support_tickets')
      .select('id, ticket_number, subject, status, priority, created_at, category:support_categories(slug, name_i18n)')
      .eq('id', id).maybeSingle()
    if (!tk) return 'missing'
    const [{ data: msgs }, { data: atts }] = await Promise.all([
      supabase.from('support_messages').select('id, author_role, body, created_at').eq('ticket_id', id).order('created_at', { ascending: true }),
      supabase.from('support_attachments').select('id, message_id, file_name, mime_type, size_bytes, kind').eq('ticket_id', id).order('created_at', { ascending: true }),
    ])
    return {
      ticket: tk as unknown as Ticket,
      messages: (msgs as unknown as Message[]) || [],
      attach: (atts as unknown as Attachment[]) || [],
    }
  }, [id, router])

  const apply = useCallback((r: ThreadResult) => {
    if (r === null) return
    if (r === 'missing') { setTicket('missing'); return }
    setTicket(r.ticket); setMessages(r.messages); setAttach(r.attach)
  }, [])

  useEffect(() => { fetchThread().then(apply) }, [fetchThread, apply])

  // realtime: new public messages + status changes
  useEffect(() => {
    if (!id) return
    const supabase = createClient()
    const ch = supabase.channel(`support-ticket-${id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'support_messages', filter: `ticket_id=eq.${id}` }, () => { fetchThread().then(apply) })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'support_tickets', filter: `id=eq.${id}` },
        (p) => setTicket((prev) => (prev && prev !== 'missing' ? { ...prev, ...(p.new as Partial<Ticket>) } : prev)))
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [id, fetchThread, apply])

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages.length])

  const addFiles = (picked: FileList | null) => {
    if (!picked) return
    setError('')
    const next = [...files]
    for (const f of Array.from(picked)) {
      if (next.length >= MAX_ATTACHMENTS_PER_MESSAGE) break
      if (f.size > MAX_ATTACHMENT_BYTES) { setError(t('errors.fileTooBig')); continue }
      if (!isAllowedAttachment(f.type)) { setError(t('errors.fileType')); continue }
      next.push(f)
    }
    setFiles(next)
    if (fileRef.current) fileRef.current.value = ''
  }

  const send = async () => {
    if ((!reply.trim() && files.length === 0) || busy) return
    setBusy(true); setError('')
    try {
      const res = await fetch(`/api/support/tickets/${id}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: reply.trim() || '(attachment)' }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(res.status === 404 ? t('errors.notFound') : t('errors.generic'))
      for (const f of files) {
        const fd = new FormData()
        fd.append('ticket_id', id); fd.append('message_id', j.id); fd.append('file', f)
        await fetch('/api/support/attachments', { method: 'POST', body: fd })
      }
      setReply(''); setFiles([])
      await fetchThread().then(apply)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const fmt = (iso: string) => new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const attsFor = (mid: string) => attach.filter((a) => a.message_id === mid)

  if (ticket === null) return <div className="sup-root"><PageLoader /></div>
  if (ticket === 'missing') {
    return (
      <div className="sup-root"><div className="sup-wrap sup-missing">
        <p>{t('errors.notFound')}</p>
        <button className="sup-btn-primary" onClick={() => router.push('/support')}>{t('back')}</button>
      </div></div>
    )
  }

  const closedish = ticket.status === 'closed' || ticket.status === 'resolved'

  return (
    <div className="sup-root">
      <div className="sup-header">
        <button onClick={() => router.push('/support')} className="sup-back">← {t('back')}</button>
        <div className="sup-th-head">
          <div className="sup-th-title-row">
            <span className="sup-num">#{ticket.ticket_number}</span>
            <h1 className="sup-th-subject">{ticket.subject}</h1>
          </div>
          <span className={`sup-status ${ticket.status}`}>{t(`status_${ticket.status}`)}</span>
        </div>
      </div>

      <div className="sup-thread">
        {messages.map((m) => {
          const mine = m.author_role === 'user'
          const atts = attsFor(m.id)
          return (
            <div key={m.id} className={`sup-msg ${mine ? 'mine' : 'them'}`}>
              <div className="sup-msg-who">{mine ? t('you') : t('team')}</div>
              <div className="sup-bubble">
                {m.body && m.body !== '(attachment)' && <p className="sup-msg-body">{m.body}</p>}
                {atts.length > 0 && (
                  <div className="sup-atts">
                    {atts.map((a) => a.kind === 'image' ? (
                      <a key={a.id} href={`/api/support/attachments/${a.id}`} target="_blank" rel="noreferrer" className="sup-att-img">
                        <img src={`/api/support/attachments/${a.id}`} alt={a.file_name} loading="lazy" />
                      </a>
                    ) : (
                      <a key={a.id} href={`/api/support/attachments/${a.id}?download=1`} target="_blank" rel="noreferrer" className="sup-att-file">
                        <span className="sup-att-ico">{a.kind === 'video' ? '🎬' : '📄'}</span>
                        <span className="sup-att-name">{a.file_name}</span>
                        <span className="sup-att-size">{formatBytes(a.size_bytes)}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
              <div className="sup-msg-time">{fmt(m.created_at)}</div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      <div className="sup-composer">
        {error && <div className="sup-composer-err">{error}</div>}
        {closedish && <div className="sup-reopen-note">{t('closedNotice', { status: t(`status_${ticket.status}`) })}</div>}
        {files.length > 0 && (
          <div className="sup-composer-files">
            {files.map((f, i) => (
              <span className="sup-chip" key={i}>
                {f.name}
                <button onClick={() => setFiles(files.filter((_, idx) => idx !== i))} aria-label={t('remove')}>✕</button>
              </span>
            ))}
          </div>
        )}
        <div className="sup-composer-row">
          <input ref={fileRef} type="file" multiple hidden
            accept="image/*,video/mp4,video/quicktime,video/webm,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
            onChange={(e) => addFiles(e.target.files)} />
          <button className="sup-composer-attach" onClick={() => fileRef.current?.click()} disabled={busy || files.length >= MAX_ATTACHMENTS_PER_MESSAGE} aria-label={t('attachAdd')}>📎</button>
          <textarea className="sup-composer-input" value={reply} rows={1} placeholder={t('replyPlaceholder')}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
          <button className="sup-composer-send" onClick={send} disabled={busy || (!reply.trim() && files.length === 0)}>
            {busy ? t('sending') : t('send')}
          </button>
        </div>
      </div>

      <style>{`
        .sup-root { display: flex; flex-direction: column; min-height: 100vh; background: var(--bg-primary); }
        .sup-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border); }
        .sup-back { flex-shrink: 0; font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer; background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s; }
        .sup-back:hover { background: var(--accent-glow); color: var(--accent); }
        .sup-th-head { min-width: 0; flex: 1; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        .sup-th-title-row { min-width: 0; display: flex; align-items: center; gap: 8px; }
        .sup-num { font-size: 12px; font-weight: 800; color: var(--accent); flex-shrink: 0; }
        .sup-th-subject { font-size: 15px; font-weight: 700; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sup-status { flex-shrink: 0; font-size: 11.5px; font-weight: 700; }
        .sup-status.open { color: var(--accent); }
        .sup-status.in_progress { color: #9a6b1a; }
        .sup-status.waiting_user { color: #b06a1a; }
        .sup-status.resolved { color: var(--success); }
        .sup-status.closed { color: var(--text-secondary); }

        .sup-thread { flex: 1; max-width: 760px; width: 100%; margin: 0 auto; padding: 20px 16px; display: flex; flex-direction: column; gap: 16px; }
        .sup-msg { display: flex; flex-direction: column; gap: 4px; max-width: 82%; }
        .sup-msg.mine { align-self: flex-end; align-items: flex-end; }
        .sup-msg.them { align-self: flex-start; align-items: flex-start; }
        .sup-msg-who { font-size: 11px; font-weight: 700; color: var(--text-secondary); padding: 0 4px; }
        .sup-bubble { padding: 11px 14px; border-radius: 16px; border: 1px solid var(--border); }
        .sup-msg.mine .sup-bubble { background: linear-gradient(135deg, rgba(46,107,80,.12), rgba(46,107,80,.05)); border-color: rgba(46,107,80,.2); border-bottom-right-radius: 5px; }
        .sup-msg.them .sup-bubble { background: var(--bg-card); border-bottom-left-radius: 5px; }
        .sup-msg-body { font-size: 14px; line-height: 1.55; color: var(--text-primary); white-space: pre-wrap; word-break: break-word; }
        .sup-msg-time { font-size: 10.5px; color: var(--text-secondary); padding: 0 4px; }

        .sup-atts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
        .sup-att-img img { max-width: 220px; max-height: 220px; border-radius: 10px; border: 1px solid var(--border); display: block; object-fit: cover; }
        .sup-att-file { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; background: var(--bg-input); border: 1px solid var(--border); text-decoration: none; max-width: 260px; }
        .sup-att-file:hover { border-color: var(--accent-hover); }
        .sup-att-ico { font-size: 18px; flex-shrink: 0; }
        .sup-att-name { font-size: 12.5px; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sup-att-size { font-size: 10.5px; color: var(--text-secondary); flex-shrink: 0; }

        .sup-composer { position: sticky; bottom: 0; max-width: 760px; width: 100%; margin: 0 auto; padding: 12px 16px calc(16px + env(safe-area-inset-bottom)); background: rgba(246,244,237,.9); backdrop-filter: blur(14px); border-top: 1px solid var(--border); }
        .sup-composer-err { font-size: 12.5px; color: var(--error); margin-bottom: 8px; }
        .sup-reopen-note { font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; padding: 8px 12px; border-radius: 10px; background: rgba(199,146,38,.08); border: 1px solid rgba(199,146,38,.22); }
        .sup-composer-files { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
        .sup-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; padding: 4px 8px; border-radius: 20px; background: var(--accent-glow); color: var(--accent); }
        .sup-chip button { border: none; background: none; color: var(--accent); cursor: pointer; font-size: 11px; }
        .sup-composer-row { display: flex; align-items: flex-end; gap: 8px; }
        .sup-composer-attach { flex-shrink: 0; width: 42px; height: 42px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg-input); cursor: pointer; font-size: 17px; transition: border-color .15s; }
        .sup-composer-attach:hover:not(:disabled) { border-color: var(--accent-hover); }
        .sup-composer-attach:disabled { opacity: .5; cursor: not-allowed; }
        .sup-composer-input { flex: 1; resize: none; max-height: 140px; background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary); border-radius: 12px; padding: 11px 14px; outline: none; font-size: 14px; font-family: inherit; line-height: 1.5; transition: border-color .18s, box-shadow .18s; }
        .sup-composer-input:focus { border-color: var(--border-focus); box-shadow: 0 0 0 3px var(--accent-glow); }
        .sup-composer-send { flex-shrink: 0; height: 42px; padding: 0 18px; border-radius: 12px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 13.5px; font-weight: 700; cursor: pointer; transition: transform .14s, opacity .18s; }
        .sup-composer-send:hover:not(:disabled) { transform: translateY(-1px); }
        .sup-composer-send:disabled { opacity: .5; cursor: not-allowed; }

        .sup-missing { max-width: 680px; margin: 0 auto; padding: 60px 16px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 16px; color: var(--text-secondary); }
        .sup-btn-primary { padding: 12px 22px; border-radius: 14px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; }
      `}</style>
    </div>
  )
}
