'use client'

import { Suspense } from 'react'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import { messageApi } from '@/lib/api'
import ProBadge from '@/components/ui/ProBadge'
import PageLoader from '@/components/PageLoader'
import { proIdSet } from '@/lib/pro'

interface Conversation {
  id: string
  other_user: { id: string; username: string }
  last_message: string | null
  last_message_at: string | null
  unread_count: number
}

interface Message {
  id: string
  body: string
  sender_id: string
  is_read: boolean
  edited_at: string | null
  deleted_at: string | null
  created_at: string
  conversation_id?: string
}

function MessagesInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const t = useTranslations('messages')
  const locale = useLocale()
  const [myId, setMyId] = useState('')
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeConvId, setActiveConvId] = useState<string | null>(null)
  const [activeOther, setActiveOther] = useState<{ id: string; username: string } | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [loadingConvs, setLoadingConvs] = useState(true)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editBody, setEditBody] = useState('')
  const [proIds, setProIds] = useState<Set<string>>(new Set())
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const activeConvIdRef = useRef<string | null>(null)

  // همیشه ref رو sync نگه دار
  useEffect(() => { activeConvIdRef.current = activeConvId }, [activeConvId])

  // gold tick next to Pro members (inbox + active header)
  useEffect(() => {
    const ids = [...conversations.map(c => c.other_user?.id), activeOther?.id]
    if (ids.filter(Boolean).length === 0) return
    let alive = true
    proIdSet(ids).then(set => { if (alive && set.size) setProIds(prev => new Set([...prev, ...set])) })
    return () => { alive = false }
  }, [conversations, activeOther])

  // `silent` = refresh in place, no skeleton — a realtime-driven refresh must not flash the inbox
  // back to a loading state under the user.
  const loadConversations = useCallback(async (silent = false) => {
    if (!silent) setLoadingConvs(true)
    try {
      const res = await messageApi.getConversations()
      setConversations(res.data)
      return res.data as Conversation[]
    } catch { return [] } finally { if (!silent) setLoadingConvs(false) }
  }, [])

  const startOrOpenConversation = async (userId: string, myUserId?: string) => {
    try {
      const res = await messageApi.startConversation(userId)
      const conv = res.data
      const convsRes = await messageApi.getConversations()
      setConversations(convsRes.data)
      const full = convsRes.data.find((c: Conversation) => c.id === conv.id)
      const fallback = conv.participant1 === (myUserId || myId)
        ? { id: conv.participant2, username: '' }
        : { id: conv.participant1, username: '' }
      openConversation(conv.id, full?.other_user || fallback)
    } catch (e) { console.error(e) }
  }

  const openConversation = useCallback(async (convId: string, other: { id: string; username: string }) => {
    setActiveConvId(convId)
    activeConvIdRef.current = convId
    setActiveOther(other)
    setMessages([])
    setLoadingMsgs(true)
    try {
      const res = await messageApi.getMessages(convId)
      setMessages(res.data)
      setConversations(prev => prev.map(c => c.id === convId ? { ...c, unread_count: 0 } : c))
    } catch { } finally {
      setLoadingMsgs(false)
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    }
  }, [])

  // ── init ────────────────────────────────────────────────────────────────
  // Declared after the callbacks it calls, so neither is referenced before it exists.
  useEffect(() => {
    const init = async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.push('/login'); return }
      setMyId(user.id)
      await loadConversations()
      const userId = searchParams.get('userId')
      if (userId) startOrOpenConversation(userId, user.id)
    }
    init()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Realtime ────────────────────────────────────────────────────────────
  const knownConvIds = useRef<Set<string>>(new Set())
  useEffect(() => { knownConvIds.current = new Set(conversations.map(c => c.id)) }, [conversations])
  const lastConvFetch = useRef(0)

  // A conversation only counts as read while its thread is actually on screen — a background tab
  // isn't being read, and filing those messages as read is why the badge needed a reload to show.
  const isReading = useCallback((convId?: string) =>
    !!convId && activeConvIdRef.current === convId
    && (typeof document === 'undefined' || document.visibilityState === 'visible'), [])

  // Re-reading the open conversation is also what marks the other side's messages read server-side
  // (GET /messages/:id does it), so the stored unread count can't drift. Debounced: a burst = 1 call.
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const syncOpenConversation = useCallback((convId: string) => {
    if (readTimer.current) return
    readTimer.current = setTimeout(async () => {
      readTimer.current = null
      if (activeConvIdRef.current !== convId) return
      try {
        const res = await messageApi.getMessages(convId)
        setMessages(res.data)
        setConversations(prev => prev.map(c => c.id === convId ? { ...c, unread_count: 0 } : c))
      } catch { }
    }, 1200)
  }, [])
  useEffect(() => () => { if (readTimer.current) clearTimeout(readTimer.current) }, [])

  const onMessageInsert = useCallback((msg: Message) => {
    const convId = msg.conversation_id
    if (convId && convId === activeConvIdRef.current) {
      setMessages(prev => prev.find(m => m.id === msg.id) ? prev : [...prev, msg])
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    }
    if (msg.sender_id === myId) return
    // First message of a brand-new chat: .map() can't add a row the inbox doesn't have yet, so the
    // thread and its badge stayed invisible until a reload. Nothing to patch — refetch, coalesced so
    // a burst of opening messages doesn't fire one request each.
    if (!convId || !knownConvIds.current.has(convId)) {
      const now = Date.now()
      if (now - lastConvFetch.current > 1500) { lastConvFetch.current = now; loadConversations(true) }
      return
    }
    const reading = isReading(convId)
    setConversations(prev => prev.map(c =>
      c.id === convId
        ? {
            ...c,
            last_message: msg.body,
            last_message_at: msg.created_at,
            unread_count: reading ? c.unread_count : c.unread_count + 1,
          }
        : c
    ))
    if (reading) syncOpenConversation(convId)
  }, [myId, isReading, loadConversations, syncOpenConversation])

  const onMessageUpdate = useCallback((msg: Message) => {
    if (msg.conversation_id === activeConvIdRef.current) {
      setMessages(prev => prev.map(m => m.id === msg.id ? msg : m))
    }
    setConversations(prev => prev.map(c =>
      c.id === msg.conversation_id && c.last_message !== msg.body ? { ...c, last_message: msg.body } : c
    ))
  }, [])

  // Realtime has no replay: whatever happened while the channel was down is only recoverable here.
  const resync = useCallback(() => {
    lastConvFetch.current = Date.now()
    loadConversations(true)
    const convId = activeConvIdRef.current
    if (convId) messageApi.getMessages(convId).then(r => setMessages(r.data)).catch(() => { })
  }, [loadConversations])

  useRealtimeChannel<Message>('messages-realtime', !!myId, [
    { event: 'INSERT', table: 'messages', handler: p => onMessageInsert(p.new) },
    { event: 'UPDATE', table: 'messages', handler: p => onMessageUpdate(p.new) },
  ], resync)

  useResyncOnVisible(!!myId, resync)

  const handleSend = async () => {
    if (!input.trim() || !activeConvId || sending) return
    const body = input.trim()
    setInput('')
    setSending(true)
    try {
      // Render from the POST response instead of waiting for the realtime echo — the echo is the
      // second copy, and when the socket was degraded the sender saw nothing at all until a reload.
      const res = await messageApi.send(activeConvId, body)
      const sent = res.data as Message | null
      if (sent?.id) setMessages(prev => prev.find(m => m.id === sent.id) ? prev : [...prev, sent])
      setConversations(prev => prev.map(c =>
        c.id === activeConvId
          ? { ...c, last_message: body, last_message_at: sent?.created_at ?? new Date().toISOString() }
          : c
      ))
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    } catch { setInput(body) }
    finally { setSending(false); inputRef.current?.focus() }
  }

  // Edit/delete apply the row the API returns, for the same reason as send.
  const applyUpdated = (row: Message | null) => {
    if (row?.id) setMessages(prev => prev.map(m => m.id === row.id ? row : m))
  }

  const handleEdit = async (msgId: string) => {
    if (!editBody.trim()) return
    try {
      applyUpdated((await messageApi.edit(msgId, editBody)).data)
      setEditingId(null)
    } catch { }
  }

  const handleDelete = async (msgId: string) => {
    if (!confirm(t('confirmDelete'))) return
    try {
      applyUpdated((await messageApi.delete(msgId)).data)
    } catch { }
  }

  const intlLocale = locale === 'en' ? 'en-GB' : locale
  const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(intlLocale, { hour: '2-digit', minute: '2-digit' })
  const fmtDay = (iso: string) => {
    const d = new Date(iso), today = new Date()
    if (d.toDateString() === today.toDateString()) return t('today')
    const yest = new Date(today); yest.setDate(today.getDate() - 1)
    if (d.toDateString() === yest.toDateString()) return t('yesterday')
    return d.toLocaleDateString(intlLocale, { day: '2-digit', month: 'short' })
  }

  const groupedMessages = messages.reduce((acc, msg) => {
    const day = new Date(msg.created_at).toDateString()
    if (!acc[day]) acc[day] = []
    acc[day].push(msg)
    return acc
  }, {} as Record<string, Message[]>)

  const totalUnread = conversations.reduce((s, c) => s + c.unread_count, 0)

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column' }}>

      {/* ── Header ── */}
      <div style={{
        background: 'rgba(248,250,252,0.95)', backdropFilter: 'blur(12px)',
        borderBottom: '1px solid var(--border)', padding: '12px 16px',
        display: 'flex', alignItems: 'center', gap: 12,
        position: 'sticky', top: 0, zIndex: 30,
      }}>
        {activeConvId ? (
          <>
            <button onClick={() => { setActiveConvId(null); activeConvIdRef.current = null; setActiveOther(null); setMessages([]) }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 20, padding: 4 }}>←</button>
            <div style={{
              width: 36, height: 36, borderRadius: '50%',
              background: 'linear-gradient(135deg, var(--accent), #7c3aed)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 15, fontWeight: 700, color: '#fff', flexShrink: 0,
            }}>
              {activeOther?.username?.[0]?.toUpperCase() ?? '?'}
            </div>
            <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text-primary)' }}>
              @{activeOther?.username}
            </span>
            {activeOther && proIds.has(activeOther.id) && <ProBadge size={13} />}
          </>
        ) : (
          <>
            <button onClick={() => router.push('/dashboard')}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 20, padding: 4 }}>←</button>
            <span style={{ fontWeight: 700, fontSize: 16, color: 'var(--text-primary)' }}>{t('title')}</span>
            {totalUnread > 0 && (
              <span style={{ background: '#EF4444', color: '#fff', fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 99 }}>
                {totalUnread}
              </span>
            )}
          </>
        )}
      </div>

      {/* ── Content ── */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

        {/* ══ INBOX ══ */}
        {!activeConvId && (
          <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 80 }}>
            {loadingConvs ? (
              <PageLoader minHeight="50vh" size={96} />
            ) : conversations.length === 0 ? (
              <div style={{ padding: 60, textAlign: 'center' }}>
                <div style={{ fontSize: 52, marginBottom: 16 }}>💬</div>
                <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 17, marginBottom: 8 }}>{t('empty')}</div>
                <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{t('emptyHint')}</div>
              </div>
            ) : conversations.map(conv => (
              <div key={conv.id}
                onClick={() => openConversation(conv.id, conv.other_user)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 14,
                  padding: '14px 16px', borderBottom: '1px solid var(--border)',
                  cursor: 'pointer',
                  background: conv.unread_count > 0 ? 'rgba(46, 107, 80,0.03)' : 'transparent',
                }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-secondary)')}
                onMouseLeave={e => (e.currentTarget.style.background = conv.unread_count > 0 ? 'rgba(46, 107, 80,0.03)' : 'transparent')}
              >
                <div style={{
                  width: 48, height: 48, borderRadius: '50%', flexShrink: 0,
                  background: 'linear-gradient(135deg, var(--accent), #7c3aed)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 20, fontWeight: 700, color: '#fff',
                  boxShadow: '0 2px 8px rgba(139,92,246,0.25)',
                }}>
                  {conv.other_user?.username?.[0]?.toUpperCase() ?? '?'}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <span style={{ fontWeight: conv.unread_count > 0 ? 700 : 600, fontSize: 15, color: 'var(--text-primary)' }}>
                        @{conv.other_user?.username}
                      </span>
                      {conv.other_user && proIds.has(conv.other_user.id) && <ProBadge size={12} />}
                    </span>
                    {conv.last_message_at && (
                      <span style={{ fontSize: 11, color: 'var(--text-secondary)', flexShrink: 0 }}>
                        {fmtDay(conv.last_message_at)}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{
                      fontSize: 13,
                      color: conv.unread_count > 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
                      fontWeight: conv.unread_count > 0 ? 500 : 400,
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200,
                    }}>
                      {conv.last_message ?? t('startConversation')}
                    </span>
                    {conv.unread_count > 0 && (
                      <span style={{
                        background: 'var(--accent)', color: '#fff', fontSize: 11, fontWeight: 700,
                        minWidth: 20, height: 20, borderRadius: 99, flexShrink: 0, marginLeft: 8,
                        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px',
                      }}>
                        {conv.unread_count > 9 ? '9+' : conv.unread_count}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ══ CHAT VIEW ══ */}
        {activeConvId && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 12px 8px' }}>
              {loadingMsgs ? (
                <PageLoader minHeight="40vh" size={96} />
              ) : messages.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 40 }}>
                  <div style={{ fontSize: 36, marginBottom: 8 }}>👋</div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{t('sayHi', { username: activeOther?.username ?? '' })}</div>
                </div>
              ) : Object.entries(groupedMessages).map(([day, dayMsgs]) => (
                <div key={day}>
                  <div style={{ textAlign: 'center', margin: '12px 0' }}>
                    <span style={{
                      fontSize: 11, color: 'var(--text-secondary)',
                      background: 'var(--bg-secondary)', padding: '3px 12px',
                      borderRadius: 99, border: '1px solid var(--border)',
                    }}>
                      {fmtDay(dayMsgs[0].created_at)}
                    </span>
                  </div>
                  {dayMsgs.map((msg, i) => {
                    const isMe = msg.sender_id === myId
                    const isDeleted = !!msg.deleted_at
                    const showAvatar = !isMe && (i === 0 || dayMsgs[i - 1]?.sender_id !== msg.sender_id)
                    return (
                      <div key={msg.id} style={{
                        display: 'flex', flexDirection: isMe ? 'row-reverse' : 'row',
                        alignItems: 'flex-end', gap: 8, marginBottom: 4,
                      }}>
                        {!isMe && (
                          <div style={{
                            width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
                            background: showAvatar ? 'linear-gradient(135deg, var(--accent), #7c3aed)' : 'transparent',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: 12, fontWeight: 700, color: '#fff',
                          }}>
                            {showAvatar ? activeOther?.username?.[0]?.toUpperCase() : ''}
                          </div>
                        )}
                        <div style={{ maxWidth: '72%', display: 'flex', flexDirection: 'column', alignItems: isMe ? 'flex-end' : 'flex-start' }}>
                          <div
                            style={{
                              padding: '10px 14px',
                              borderRadius: isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px',
                              background: isMe ? 'linear-gradient(135deg, #2E6B50, #7c3aed)' : 'var(--bg-secondary)',
                              border: isMe ? 'none' : '1px solid var(--border)',
                              color: isMe ? '#fff' : 'var(--text-primary)',
                              fontSize: 14, lineHeight: 1.5, wordBreak: 'break-word',
                              opacity: isDeleted ? 0.55 : 1, fontStyle: isDeleted ? 'italic' : 'normal',
                            }}
                            onContextMenu={e => {
                              if (isMe && !isDeleted) {
                                e.preventDefault()
                                setEditingId(editingId === msg.id ? null : msg.id)
                                setEditBody(msg.body)
                              }
                            }}
                          >
                            {editingId === msg.id ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 180 }}>
                                <textarea
                                  value={editBody} onChange={e => setEditBody(e.target.value)}
                                  rows={2} autoFocus
                                  style={{ background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)', borderRadius: 8, padding: '6px 8px', color: '#fff', fontSize: 13, resize: 'none', outline: 'none' }}
                                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleEdit(msg.id) } if (e.key === 'Escape') setEditingId(null) }}
                                />
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button onClick={() => handleEdit(msg.id)} style={{ flex: 1, padding: '4px', borderRadius: 6, background: 'rgba(255,255,255,0.2)', border: 'none', color: '#fff', fontSize: 12, cursor: 'pointer' }}>{t('save')}</button>
                                  <button onClick={() => setEditingId(null)} style={{ padding: '4px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', fontSize: 12, cursor: 'pointer' }}>✕</button>
                                </div>
                              </div>
                            ) : msg.body}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexDirection: isMe ? 'row-reverse' : 'row' }}>
                            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{fmtTime(msg.created_at)}</span>
                            {msg.edited_at && !isDeleted && <span style={{ fontSize: 10, color: 'var(--text-secondary)', fontStyle: 'italic' }}>{t('edited')}</span>}
                            {isMe && !isDeleted && editingId !== msg.id && (
                              <div style={{ display: 'flex', gap: 4, opacity: 0, transition: 'opacity 0.15s' }} className="msg-actions">
                                <button onClick={() => { setEditingId(msg.id); setEditBody(msg.body) }}
                                  style={{ fontSize: 10, color: 'var(--text-secondary)', background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px' }}>✏️</button>
                                <button onClick={() => handleDelete(msg.id)}
                                  style={{ fontSize: 10, color: '#EF4444', background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px' }}>🗑</button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>

            {/* Input */}
            <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-primary)', display: 'flex', alignItems: 'flex-end', gap: 10 }}>
              <textarea
                ref={inputRef} value={input} onChange={e => setInput(e.target.value)}
                placeholder={t('inputPlaceholder')} rows={1}
                style={{
                  flex: 1, background: 'var(--bg-secondary)', border: '1px solid var(--border)',
                  borderRadius: 22, padding: '10px 16px', fontSize: 14, color: 'var(--text-primary)',
                  resize: 'none', outline: 'none', maxHeight: 120, lineHeight: 1.5,
                  fontFamily: 'inherit', overflowY: 'auto',
                }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() } }}
                onInput={e => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 120) + 'px' }}
              />
              <button onClick={handleSend} disabled={!input.trim() || sending} style={{
                width: 44, height: 44, borderRadius: '50%', border: 'none', flexShrink: 0,
                background: !input.trim() || sending ? 'var(--bg-secondary)' : 'linear-gradient(135deg, #2E6B50, #7c3aed)',
                cursor: !input.trim() || sending ? 'not-allowed' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s',
                boxShadow: !input.trim() || sending ? 'none' : '0 2px 12px rgba(46, 107, 80,0.35)',
              }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path d="M22 2L11 13" stroke={!input.trim() || sending ? 'var(--text-secondary)' : '#fff'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M22 2L15 22L11 13L2 9L22 2Z" stroke={!input.trim() || sending ? 'var(--text-secondary)' : '#fff'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>
      <style>{`div:hover .msg-actions { opacity: 1 !important; }`}</style>
    </div>
  )
}

function MessagesFallback() {
  return <PageLoader />
}

export default function MessagesPage() {
  return (
    <Suspense fallback={<MessagesFallback />}>
      <MessagesInner />
    </Suspense>
  )
}
