'use client'
/* eslint-disable @next/next/no-img-element -- attachment previews load through the signed-URL redirect route; next/image can't optimize a redirecting endpoint */

import '../support.css'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import {
  pickI18n, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, isAllowedAttachment, formatBytes,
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

function attIcon(a: Attachment): string {
  if (a.kind === 'video') return '🎬'
  const m = a.mime_type
  if (m.includes('pdf')) return '📄'
  if (m.includes('sheet') || m.includes('excel') || m.includes('csv')) return '📊'
  if (m.includes('word') || m.includes('document')) return '📝'
  return '📎'
}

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

  const resync = useCallback(() => { fetchThread().then(apply) }, [fetchThread, apply])

  // realtime: new public messages + status changes. Through useRealtimeChannel, which fixes two
  // things this subscription had wrong. It never called authedRealtime(), so the channel could join
  // as anon — and both tables are user-scoped under RLS, so an anon join sees nothing at all. And a
  // bare `.subscribe()` has no status callback, so realtime closing the channel when the JWT expires
  // (once an hour) was silent: the ticket stopped updating for the rest of the page load. Reads are
  // refetched on every reconnect and on tab focus, because a stream that was down has no replay.
  useRealtimeChannel<Partial<Ticket>>(`support-ticket-${id}`, !!id, [
    { event: 'INSERT', table: 'support_messages', filter: `ticket_id=eq.${id}`, handler: resync },
    {
      event: 'UPDATE', table: 'support_tickets', filter: `id=eq.${id}`,
      handler: p => setTicket(prev => (prev && prev !== 'missing' ? { ...prev, ...p.new } : prev)),
    },
  ], resync)

  useResyncOnVisible(!!id, resync)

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
  const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
  const attsFor = (mid: string) => attach.filter((a) => a.message_id === mid)

  if (ticket === null) return <div className="sup-shell"><PageLoader /></div>
  if (ticket === 'missing') {
    return (
      <div className="sup-shell"><div className="sup-col">
        <button onClick={() => router.push('/support')} className="sup-back" style={{ marginBottom: 16 }}>← {t('back')}</button>
        <div className="sup-missing">
          <p>{t('errors.notFound')}</p>
          <button className="sup-cta" onClick={() => router.push('/support')}>{t('back')}</button>
        </div>
      </div></div>
    )
  }

  const closedish = ticket.status === 'closed' || ticket.status === 'resolved'
  const days = messages.map((m) => fmtDay(m.created_at))

  return (
    <div className="sup-shell">
      <div className="sup-col">
        <div className="sup-thead">
          <button onClick={() => router.push('/support')} className="sup-back">← {t('back')}</button>
          <div className="sup-thead-body">
            <div className="sup-thead-title">
              <span className="sup-num">#{ticket.ticket_number}</span>
              <h1 className="sup-thead-subject">{ticket.subject}</h1>
            </div>
            <div className="sup-thead-meta">
              <span className={`sup-status ${ticket.status}`}><span className="sup-sdot" />{t(`status_${ticket.status}`)}</span>
              {ticket.category && <span className="sup-cat">{pickI18n(ticket.category.name_i18n, locale, ticket.category.slug)}</span>}
              <span className={`sup-prio ${ticket.priority}`}>{t(`priority_${ticket.priority}`)}</span>
              <span className="sup-time">{fmtDay(ticket.created_at)}</span>
            </div>
          </div>
        </div>

        <div className="sup-thread">
          {messages.map((m, i) => {
            const mine = m.author_role === 'user'
            const atts = attsFor(m.id)
            const imgs = atts.filter((a) => a.kind === 'image')
            const otherFiles = atts.filter((a) => a.kind !== 'image')
            const hasText = m.body && m.body !== '(attachment)'
            const day = days[i]
            const showDay = i === 0 || days[i] !== days[i - 1]
            return (
              <div key={m.id} style={{ display: 'contents' }}>
                {showDay && <div className="sup-day">{day}</div>}
                <div className={`sup-msg ${mine ? 'mine' : 'them'}`}>
                  {!mine && <div className="sup-avatar" aria-hidden="true">♣</div>}
                  <div className="sup-msg-col">
                    <div className="sup-msg-who">{mine ? t('you') : t('team')}</div>
                    {hasText && <div className="sup-bubble"><p className="sup-msg-body">{m.body}</p></div>}
                    {atts.length > 0 && (
                      <div className="sup-media">
                        {imgs.length > 0 && (
                          <div className={`sup-media-imgs ${imgs.length === 1 ? 'single' : ''}`}>
                            {imgs.map((a) => (
                              <a key={a.id} href={`/api/support/attachments/${a.id}`} target="_blank" rel="noreferrer" className="sup-img">
                                <img src={`/api/support/attachments/${a.id}`} alt={a.file_name} loading="lazy" />
                              </a>
                            ))}
                          </div>
                        )}
                        {otherFiles.map((a) => (
                          <a key={a.id} href={`/api/support/attachments/${a.id}?download=1`} target="_blank" rel="noreferrer" className="sup-filecard">
                            <span className="sup-filecard-ico" aria-hidden="true">{attIcon(a)}</span>
                            <span className="sup-filecard-meta">
                              <span className="sup-filecard-name">{a.file_name}</span>
                              <span className="sup-filecard-size">{formatBytes(a.size_bytes)}</span>
                            </span>
                            <span className="sup-filecard-dl" aria-hidden="true">↓</span>
                          </a>
                        ))}
                      </div>
                    )}
                    <div className="sup-msg-time">{fmt(m.created_at)}</div>
                  </div>
                </div>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="sup-composer">
        <div className="sup-composer-inner">
          {error && <div className="sup-composer-err">{error}</div>}
          {closedish && <div className="sup-composer-note">{t('closedNotice', { status: t(`status_${ticket.status}`) })}</div>}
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
            <button className="sup-attach" onClick={() => fileRef.current?.click()} disabled={busy || files.length >= MAX_ATTACHMENTS_PER_MESSAGE} aria-label={t('attachAdd')}>📎</button>
            <textarea className="sup-composer-input" value={reply} rows={1} placeholder={t('replyPlaceholder')}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
            <button className="sup-send" onClick={send} disabled={busy || (!reply.trim() && files.length === 0)}>
              <span className="sup-send-ico" aria-hidden="true">→</span>{busy ? t('sending') : t('send')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
