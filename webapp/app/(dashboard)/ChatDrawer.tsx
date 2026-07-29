'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import { messageApi, followApi, blockApi } from '@/lib/api'
import LottieIcon from '@/components/LottieIcon'
import ProBadge from '@/components/ui/ProBadge'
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

interface SearchUser { id: string; username: string; role?: string }
interface BlockStatus { blocking: boolean; blocked_by: boolean }

export default function ChatDrawer({
  open,
  target,
  onClose,
  onUnread,
}: {
  open: boolean
  target?: { id: string; username: string; token: number } | null
  onClose: () => void
  onUnread: (count: number) => void
}) {
  const t = useTranslations('messages')
  const tc = useTranslations('common')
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
  // new-chat search
  const [searching, setSearching] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  const [searchResults, setSearchResults] = useState<SearchUser[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [proIds, setProIds] = useState<Set<string>>(new Set())
  // moderation: header menu, multi-select, block, action sheet, toast
  const [menuOpen, setMenuOpen] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmDel, setConfirmDel] = useState(false)
  const [blockStatus, setBlockStatus] = useState<BlockStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ msg: string; ok: boolean } | null>(null)
  // inbox: multi-select + delete chat
  const [convSelect, setConvSelect] = useState(false)
  const [selectedConvs, setSelectedConvs] = useState<Set<string>>(new Set())
  const [confirmConvDel, setConfirmConvDel] = useState(false)

  const bottomRef = useRef<HTMLDivElement>(null)

  const notify = useCallback((msg: string, ok = true) => {
    setNotice({ msg, ok }); window.setTimeout(() => setNotice(null), 2200)
  }, [])

  // gold tick next to Pro members in chat (inbox, active header, user search)
  useEffect(() => {
    const ids = [...conversations.map(c => c.other_user?.id), activeOther?.id, ...searchResults.map(u => u.id)]
    if (ids.filter(Boolean).length === 0) return
    let alive = true
    proIdSet(ids).then(set => { if (alive && set.size) setProIds(prev => new Set([...prev, ...set])) })
    return () => { alive = false }
  }, [conversations, activeOther, searchResults])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const activeConvIdRef = useRef<string | null>(null)
  useEffect(() => { activeConvIdRef.current = activeConvId }, [activeConvId])

  const totalUnread = conversations.reduce((s, c) => s + c.unread_count, 0)
  useEffect(() => { onUnread(totalUnread) }, [totalUnread, onUnread])

  // Hide the floating "Replay tour" FAB while the drawer is open — it shares the bottom-right
  // corner with the message input/send (z-index 9990) and was overlapping it.
  useEffect(() => {
    document.body.classList.toggle('db-chat-open', open)
    return () => document.body.classList.remove('db-chat-open')
  }, [open])

  // `silent` = refresh in place, no skeleton. Realtime-driven refreshes must not flash the inbox
  // back to a loading state under the user.
  const loadConversations = useCallback(async (silent = false) => {
    if (!silent) setLoadingConvs(true)
    try {
      const res = await messageApi.getConversations()
      setConversations(res.data)
    } catch { } finally { if (!silent) setLoadingConvs(false) }
  }, [])

  // init: who am I + conversations
  useEffect(() => {
    const init = async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      setMyId(user.id)
      loadConversations()
    }
    init()
  }, [loadConversations])

  const resetConvUi = () => {
    setMenuOpen(false); setSelectMode(false); setSelected(new Set())
    setConfirmDel(false); setEditingId(null); setBlockStatus(null)
  }

  const openConversation = useCallback(async (convId: string, other: { id: string; username: string }) => {
    setSearching(false)
    setMenuOpen(false); setSelectMode(false); setSelected(new Set()); setConfirmDel(false); setBlockStatus(null)
    setConvSelect(false); setSelectedConvs(new Set()); setConfirmConvDel(false)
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
    blockApi.status(other.id).then(r => setBlockStatus(r.data)).catch(() => { })
  }, [])

  const startChatWith = async (user: SearchUser) => {
    try {
      const res = await messageApi.startConversation(user.id)
      const conv = res.data
      await loadConversations()
      openConversation(conv.id, { id: user.id, username: user.username })
    } catch (e: any) {
      notify(e?.response?.data?.message || t('chat.errStartChat'), false)
    }
  }

  // jump straight into a conversation when opened from a profile "Message" button.
  // token guard keeps it from re-firing when the drawer is toggled by the header button.
  const handledTokenRef = useRef(0)
  useEffect(() => {
    if (!open || !target || !myId) return
    if (target.token === handledTokenRef.current) return
    handledTokenRef.current = target.token
    startChatWith({ id: target.id, username: target.username })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target, myId])

  // user search (debounced)
  useEffect(() => {
    if (!searching) return
    const q = searchQ.trim()
    if (q.length < 1) { setSearchResults([]); return }
    setSearchLoading(true)
    const timer = setTimeout(async () => {
      try {
        const res = await followApi.searchUsers(q)
        setSearchResults(res.data ?? [])
      } catch { setSearchResults([]) } finally { setSearchLoading(false) }
    }, 300)
    return () => clearTimeout(timer)
  }, [searchQ, searching])

  // ── realtime ────────────────────────────────────────────────────────────────
  // Mounted is not the same as on-screen: `onClose` leaves activeConvId set, and a background tab
  // isn't being read either. Unread accounting used to key off activeConvId alone, so every message
  // that landed with the drawer shut was filed as "already read" and the badge only turned up after
  // a reload — which is exactly how this was reported.
  const openRef = useRef(open)
  useEffect(() => { openRef.current = open }, [open])

  const knownConvIds = useRef<Set<string>>(new Set())
  useEffect(() => { knownConvIds.current = new Set(conversations.map(c => c.id)) }, [conversations])
  const lastConvFetch = useRef(0)

  const isReading = useCallback((convId?: string) =>
    openRef.current && !!convId && activeConvIdRef.current === convId
    && (typeof document === 'undefined' || document.visibilityState === 'visible'), [])

  // Re-reading the open conversation is also what marks the other side's messages read server-side
  // (GET /messages/:id does it), so this keeps the stored unread count honest — otherwise a chat you
  // watched live still came back with a badge on the next load. Debounced: a burst costs one call.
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
    // First message of a brand-new chat: the conversation isn't in the inbox yet, and patching a
    // list with .map() can't add a row — so the whole thread AND its badge stayed invisible until a
    // reload. Nothing local to patch, so go get it. Coalesced: knownConvIds only catches up once the
    // refetch lands, and a burst of opening messages would otherwise fire one request each.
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

  // Realtime has no replay, so anything that happened while the channel was down (or the tab asleep)
  // is only recoverable by refetching.
  const resync = useCallback(() => {
    lastConvFetch.current = Date.now()
    loadConversations(true)
    const convId = activeConvIdRef.current
    if (convId) messageApi.getMessages(convId).then(r => setMessages(r.data)).catch(() => { })
  }, [loadConversations])

  useRealtimeChannel<Message>('chatdrawer-realtime', !!myId, [
    { event: 'INSERT', table: 'messages', handler: p => onMessageInsert(p.new) },
    { event: 'UPDATE', table: 'messages', handler: p => onMessageUpdate(p.new) },
  ], resync)

  useResyncOnVisible(!!myId, resync)

  // focus message input when a conversation opens (no-op if blocked/select — input unmounted)
  useEffect(() => {
    if (open && activeConvId) setTimeout(() => inputRef.current?.focus(), 120)
  }, [open, activeConvId])

  // Reopening the drawer onto a conversation that received messages while it was shut: refetch, so
  // the thread is complete and the server drops its unread rows (GET /messages/:id marks read).
  // Only on the closed→open edge — picking a conversation already fetches it.
  const wasOpen = useRef(open)
  useEffect(() => {
    const reopened = open && !wasOpen.current
    wasOpen.current = open
    const convId = activeConvIdRef.current
    if (!reopened || !convId) return
    messageApi.getMessages(convId).then(r => {
      setMessages(r.data)
      setConversations(prev => prev.map(c => c.id === convId ? { ...c, unread_count: 0 } : c))
    }).catch(() => { })
  }, [open])

  // ESC closes menu → select mode → drawer (in that order)
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (menuOpen) setMenuOpen(false)
      else if (confirmDel) setConfirmDel(false)
      else if (confirmConvDel) setConfirmConvDel(false)
      else if (selectMode) { setSelectMode(false); setSelected(new Set()) }
      else if (convSelect) { setConvSelect(false); setSelectedConvs(new Set()) }
      else onClose()
    }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose, menuOpen, selectMode, confirmDel, convSelect, confirmConvDel])

  const handleSend = async () => {
    if (!input.trim() || !activeConvId || sending) return
    const body = input.trim()
    setInput('')
    setSending(true)
    try {
      // Render from the POST response rather than waiting for the realtime echo. The echo is the
      // nicety; the response is the fact — and when the socket was degraded the sender used to be
      // left staring at an empty thread, sure the message hadn't sent.
      const res = await messageApi.send(activeConvId, body)
      const sent = res.data as Message | null
      if (sent?.id) setMessages(prev => prev.find(m => m.id === sent.id) ? prev : [...prev, sent])
      setConversations(prev => prev.map(c =>
        c.id === activeConvId
          ? { ...c, last_message: body, last_message_at: sent?.created_at ?? new Date().toISOString() }
          : c
      ))
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    } catch (e: any) { setInput(body); notify(e?.response?.data?.message || t('chat.errSend'), false) }
    finally { setSending(false); inputRef.current?.focus() }
  }

  // Edit/delete apply the row the API returns for the same reason as send: the realtime UPDATE is
  // the second copy, not the only one.
  const applyUpdated = (row: Message | null) => {
    if (row?.id) setMessages(prev => prev.map(m => m.id === row.id ? row : m))
  }
  const handleEdit = async (msgId: string) => {
    if (!editBody.trim()) return
    try { applyUpdated((await messageApi.edit(msgId, editBody)).data); setEditingId(null) } catch { }
  }
  const handleDelete = async (msgId: string) => {
    if (!confirm(t('confirmDelete'))) return
    try { applyUpdated((await messageApi.delete(msgId)).data) } catch { }
  }

  // ── multi-select ────────────────────────────────────────────────────────────
  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id); else n.add(id)
      return n
    })
  }
  const enterSelect = () => { setMenuOpen(false); setEditingId(null); setSelected(new Set()); setSelectMode(true) }
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); setConfirmDel(false) }

  const selectedMsgs = messages.filter(m => selected.has(m.id))
  const allSelectedMine = selectedMsgs.length > 0 && selectedMsgs.every(m => m.sender_id === myId && !m.deleted_at)

  const handleBulkHide = async () => {
    const ids = [...selected]
    if (!ids.length) return
    setBusy(true)
    try {
      await messageApi.bulkHide(ids)
      setMessages(prev => prev.filter(m => !selected.has(m.id)))
      notify(t('chat.removedToast', { count: ids.length }))
    } catch { notify(t('chat.errDelete'), false) }
    finally { setBusy(false); setConfirmDel(false); exitSelect() }
  }

  const handleBulkUnsend = async () => {
    const ids = [...selected]
    if (!ids.length) return
    setBusy(true)
    try {
      await messageApi.bulkUnsend(ids)
      const now = new Date().toISOString()
      setMessages(prev => prev.map(m =>
        selected.has(m.id) ? { ...m, deleted_at: now, body: t('chat.deletedMessage') } : m
      ))
      notify(t('chat.unsentToast', { count: ids.length }))
    } catch { notify(t('chat.errUnsend'), false) }
    finally { setBusy(false); setConfirmDel(false); exitSelect() }
  }

  // ── block ───────────────────────────────────────────────────────────────────
  const handleBlock = async () => {
    if (!activeOther) return
    setMenuOpen(false); setBusy(true)
    try {
      await blockApi.block(activeOther.id)
      setBlockStatus(s => ({ blocking: true, blocked_by: s?.blocked_by ?? false }))
      notify(t('chat.blockedToast', { username: activeOther.username }))
    } catch { notify(t('chat.errBlock'), false) }
    finally { setBusy(false) }
  }
  const handleUnblock = async () => {
    if (!activeOther) return
    setMenuOpen(false); setBusy(true)
    try {
      await blockApi.unblock(activeOther.id)
      setBlockStatus(s => ({ blocking: false, blocked_by: s?.blocked_by ?? false }))
      notify(t('chat.unblockedToast', { username: activeOther.username }))
    } catch { notify(t('chat.errUnblock'), false) }
    finally { setBusy(false) }
  }

  const blocked = !!blockStatus && (blockStatus.blocking || blockStatus.blocked_by)

  // ── inbox: select & delete whole chats (per-user "delete chat") ─────────────
  const enterConvSelect = () => { setConvSelect(true); setSelectedConvs(new Set()) }
  const exitConvSelect = () => { setConvSelect(false); setSelectedConvs(new Set()); setConfirmConvDel(false) }
  const toggleConv = (id: string) => {
    setSelectedConvs(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }
  const handleClearConvs = async () => {
    const ids = [...selectedConvs]
    if (!ids.length) return
    setBusy(true)
    try {
      await messageApi.clearConversations(ids)
      setConversations(prev => prev.filter(c => !selectedConvs.has(c.id)))
      notify(t('chat.chatsDeletedToast', { count: ids.length }))
    } catch { notify(t('chat.errDelete'), false) }
    finally { setBusy(false); setConfirmConvDel(false); exitConvSelect() }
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

  const backToInbox = () => {
    setActiveConvId(null); activeConvIdRef.current = null; setActiveOther(null); setMessages([])
    resetConvUi()
  }

  return (
    <>
      <div className={`db-chat-overlay ${open ? 'show' : ''}`} onClick={onClose} />
      <aside className={`db-chat ${open ? 'open' : ''}`} aria-hidden={!open}>

        {/* ── Drawer header ── */}
        <div className="db-chat-head">
          {selectMode ? (
            <>
              <button className="db-chat-icbtn" onClick={exitSelect} aria-label={tc('cancel')}>✕</button>
              <span className="db-chat-name">{t('chat.selectedCount', { count: selected.size })}</span>
              <button className="db-chat-new" style={{ marginLeft: 'auto' }}
                onClick={() => setSelected(new Set(messages.map(m => m.id)))}>{t('chat.selectAll')}</button>
            </>
          ) : activeConvId ? (
            <>
              <button className="db-chat-icbtn" onClick={backToInbox} aria-label={tc('back')}>←</button>
              <div className="db-chat-av sm">{activeOther?.username?.[0]?.toUpperCase() ?? '?'}</div>
              <span className="db-chat-name">@{activeOther?.username}</span>
              {activeOther && proIds.has(activeOther.id) && <ProBadge size={13} />}
              <div className="db-chat-menuwrap">
                <button className="db-chat-icbtn" onClick={() => setMenuOpen(o => !o)} aria-label={t('chat.more')}>⋮</button>
                <button className="db-chat-icbtn" onClick={onClose} aria-label={tc('close')}>✕</button>
                {menuOpen && (
                  <>
                    <div className="db-chat-menu-ov" onClick={() => setMenuOpen(false)} />
                    <div className="db-chat-menu">
                      <button className="db-chat-menuitem" onClick={enterSelect}>
                        <span className="db-chat-menuico">☑</span> {t('chat.selectMessages')}
                      </button>
                      {blockStatus?.blocking ? (
                        <button className="db-chat-menuitem" onClick={handleUnblock} disabled={busy}>
                          <span className="db-chat-menuico">✓</span> {t('chat.unblockUser', { username: activeOther?.username ?? '' })}
                        </button>
                      ) : (
                        <button className="db-chat-menuitem danger" onClick={handleBlock} disabled={busy}>
                          <span className="db-chat-menuico">⊘</span> {t('chat.blockUser', { username: activeOther?.username ?? '' })}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </>
          ) : searching ? (
            <>
              <button className="db-chat-icbtn" onClick={() => { setSearching(false); setSearchQ('') }} aria-label={tc('back')}>←</button>
              <span className="db-chat-title">{t('chat.newChat')}</span>
              <button className="db-chat-icbtn close" onClick={onClose} aria-label={tc('close')}>✕</button>
            </>
          ) : convSelect ? (
            <>
              <button className="db-chat-icbtn" onClick={exitConvSelect} aria-label={tc('cancel')}>✕</button>
              <span className="db-chat-name">{t('chat.selectedCount', { count: selectedConvs.size })}</span>
              <button className="db-chat-new" style={{ marginLeft: 'auto' }}
                onClick={() => setSelectedConvs(new Set(conversations.map(c => c.id)))}>{t('chat.selectAll')}</button>
            </>
          ) : (
            <>
              <span className="db-chat-title">{t('title')}</span>
              {totalUnread > 0 && <span className="db-chat-badge">{totalUnread}</span>}
              <div className="db-chat-menuwrap" style={{ gap: '.35rem' }}>
                {conversations.length > 0 && (
                  <button className="db-chat-icbtn" onClick={enterConvSelect} aria-label={t('chat.selectChats')} title={t('chat.selectChats')}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 11 12 14 22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>
                  </button>
                )}
                <button className="db-chat-icbtn" style={{ margin: 0 }} onClick={() => { setSearching(true); setSearchResults([]) }} aria-label={t('chat.newChat')} title={t('chat.newChat')}>
                  <LottieIcon src="/lottie/add.json" style={{ width: 30, height: 30 }} />
                </button>
                <button className="db-chat-icbtn" onClick={onClose} aria-label={tc('close')}>✕</button>
              </div>
            </>
          )}
        </div>

        {/* ── Body ── */}
        <div className="db-chat-body">

          {/* NEW CHAT SEARCH */}
          {searching && (
            <div className="db-chat-search">
              <input
                autoFocus value={searchQ} onChange={e => setSearchQ(e.target.value)}
                placeholder={t('chat.searchPlaceholder')} className="db-chat-searchin"
              />
              <div className="db-chat-results">
                {searchLoading ? (
                  <div className="db-chat-empty">{t('chat.searching')}</div>
                ) : searchQ.trim() && searchResults.length === 0 ? (
                  <div className="db-chat-empty">{t('chat.noUsers')}</div>
                ) : searchResults.map(u => (
                  <div key={u.id} className="db-chat-uitem" onClick={() => startChatWith(u)}>
                    <div className="db-chat-av">{u.username?.[0]?.toUpperCase() ?? '?'}</div>
                    <span className="db-chat-uname">@{u.username}</span>
                    {proIds.has(u.id) && <ProBadge size={12} />}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* INBOX */}
          {!searching && !activeConvId && (
            <>
            <div className="db-chat-inbox">
              {loadingConvs ? (
                <div className="db-chat-empty">💬<br />{t('loading')}</div>
              ) : conversations.length === 0 ? (
                <div className="db-chat-empty">
                  <LottieIcon src="/lottie/billboard.json" style={{ width: 160, height: 160, margin: '0 auto 6px' }} />
                  <div style={{ fontWeight: 700, color: 'var(--txt)', marginBottom: 6 }}>{t('empty')}</div>
                  <div>{t('chat.emptyHint')}</div>
                </div>
              ) : conversations.map(conv => (
                <div key={conv.id}
                  className={`db-chat-conv ${conv.unread_count > 0 ? 'unread' : ''} ${convSelect ? 'selmode' : ''} ${selectedConvs.has(conv.id) ? 'sel' : ''}`}
                  onClick={() => convSelect ? toggleConv(conv.id) : openConversation(conv.id, conv.other_user)}>
                  {convSelect && (
                    <span className={`db-chat-selcircle ${selectedConvs.has(conv.id) ? 'on' : ''}`}>{selectedConvs.has(conv.id) ? '✓' : ''}</span>
                  )}
                  <div className="db-chat-av">{conv.other_user?.username?.[0]?.toUpperCase() ?? '?'}</div>
                  <div className="db-chat-convtxt">
                    <div className="db-chat-convtop">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span className="db-chat-convname">@{conv.other_user?.username}</span>
                        {conv.other_user && proIds.has(conv.other_user.id) && <ProBadge size={12} />}
                      </span>
                      {conv.last_message_at && <span className="db-chat-convtime">{fmtDay(conv.last_message_at)}</span>}
                    </div>
                    <div className="db-chat-convbot">
                      <span className="db-chat-convlast">{conv.last_message ?? t('startConversation')}</span>
                      {conv.unread_count > 0 && (
                        <span className="db-chat-convbadge">{conv.unread_count > 9 ? '9+' : conv.unread_count}</span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {convSelect && (
              <div className="db-chat-selbar">
                <button className="db-chat-selcancel" onClick={exitConvSelect}>{tc('cancel')}</button>
                <button className="db-chat-seldel" disabled={selectedConvs.size === 0 || busy} onClick={() => setConfirmConvDel(true)}>
                  🗑 {tc('delete')}{selectedConvs.size ? ` (${selectedConvs.size})` : ''}
                </button>
              </div>
            )}
            </>
          )}

          {/* CHAT VIEW */}
          {!searching && activeConvId && (
            <div className="db-chat-view">
              <div className="db-chat-msgs">
                {loadingMsgs ? (
                  <div className="db-chat-empty">{t('loading')}</div>
                ) : messages.length === 0 ? (
                  <div className="db-chat-empty">
                    <div style={{ fontSize: 32, marginBottom: 8 }}>👋</div>
                    {t('sayHi', { username: activeOther?.username ?? '' })}
                  </div>
                ) : Object.entries(groupedMessages).map(([day, dayMsgs]) => (
                  <div key={day}>
                    <div className="db-chat-daysep"><span>{fmtDay(dayMsgs[0].created_at)}</span></div>
                    {dayMsgs.map((msg, i) => {
                      const isMe = msg.sender_id === myId
                      const isDeleted = !!msg.deleted_at
                      const isSel = selected.has(msg.id)
                      const showAvatar = !isMe && (i === 0 || dayMsgs[i - 1]?.sender_id !== msg.sender_id)
                      return (
                        <div key={msg.id}
                          className={`db-chat-row ${isMe ? 'me' : ''} ${selectMode ? 'selmode' : ''} ${isSel ? 'sel' : ''}`}
                          onClick={selectMode ? () => toggleSelect(msg.id) : undefined}>
                          {selectMode && (
                            <span className={`db-chat-selcircle ${isSel ? 'on' : ''}`}>{isSel ? '✓' : ''}</span>
                          )}
                          {!isMe && (
                            <div className="db-chat-av xs" style={{ visibility: showAvatar ? 'visible' : 'hidden' }}>
                              {activeOther?.username?.[0]?.toUpperCase()}
                            </div>
                          )}
                          <div className={`db-chat-bubblewrap ${isMe ? 'me' : ''}`}>
                            <div className={`db-chat-bubble ${isMe ? 'me' : ''} ${isDeleted ? 'del' : ''}`}
                              onContextMenu={e => {
                                if (!selectMode && isMe && !isDeleted) { e.preventDefault(); setEditingId(editingId === msg.id ? null : msg.id); setEditBody(msg.body) }
                              }}>
                              {editingId === msg.id && !selectMode ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 170 }}>
                                  <textarea value={editBody} onChange={e => setEditBody(e.target.value)} rows={2} autoFocus
                                    className="db-chat-editarea"
                                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleEdit(msg.id) } if (e.key === 'Escape') setEditingId(null) }} />
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <button onClick={() => handleEdit(msg.id)} className="db-chat-editbtn">{t('save')}</button>
                                    <button onClick={() => setEditingId(null)} className="db-chat-editbtn ghost">✕</button>
                                  </div>
                                </div>
                              ) : msg.body}
                            </div>
                            <div className={`db-chat-meta ${isMe ? 'me' : ''}`}>
                              <span>{fmtTime(msg.created_at)}</span>
                              {msg.edited_at && !isDeleted && <span style={{ fontStyle: 'italic' }}>{t('edited')}</span>}
                              {!selectMode && isMe && !isDeleted && editingId !== msg.id && (
                                <span className="db-chat-actions">
                                  <button onClick={() => { setEditingId(msg.id); setEditBody(msg.body) }}>✏️</button>
                                  <button onClick={() => handleDelete(msg.id)}>🗑</button>
                                </span>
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

              {/* footer: select bar · blocked banner · input */}
              {selectMode ? (
                <div className="db-chat-selbar">
                  <button className="db-chat-selcancel" onClick={exitSelect}>{tc('cancel')}</button>
                  <button className="db-chat-seldel" disabled={selected.size === 0 || busy} onClick={() => setConfirmDel(true)}>
                    🗑 {tc('delete')}{selected.size ? ` (${selected.size})` : ''}
                  </button>
                </div>
              ) : blocked ? (
                <div className="db-chat-banner">
                  {blockStatus?.blocking ? (
                    <>
                      <span>{t.rich('chat.youBlocked', { username: activeOther?.username ?? '', b: (c) => <b>{c}</b> })}</span>
                      <button onClick={handleUnblock} disabled={busy}>{t('chat.unblock')}</button>
                    </>
                  ) : (
                    <span>{t('chat.cannotReply')}</span>
                  )}
                </div>
              ) : (
                <div className="db-chat-input">
                  <textarea ref={inputRef} value={input} onChange={e => setInput(e.target.value)}
                    placeholder={t('inputPlaceholder')} rows={1} className="db-chat-textarea"
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() } }}
                    onInput={e => { const el = e.currentTarget; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 110) + 'px' }} />
                  <button onClick={handleSend} disabled={!input.trim() || sending} className="db-chat-send" aria-label={t('chat.send')}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                      <path d="M22 2L11 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M22 2L15 22L11 13L2 9L22 2Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* delete action sheet */}
        {confirmDel && (
          <>
            <div className="db-chat-sheet-ov" onClick={() => !busy && setConfirmDel(false)} />
            <div className="db-chat-sheet">
              <div className="db-chat-sheet-title">{t('chat.deleteMsgsTitle', { count: selected.size })}</div>
              <button className="db-chat-sheet-btn" onClick={handleBulkHide} disabled={busy}>
                <span>{t('chat.deleteForMe')}</span>
                <span className="db-chat-sheet-sub">{t('chat.deleteForMeSub')}</span>
              </button>
              {allSelectedMine && (
                <button className="db-chat-sheet-btn danger" onClick={handleBulkUnsend} disabled={busy}>
                  <span>{t('chat.unsendForAll')}</span>
                  <span className="db-chat-sheet-sub">{t('chat.unsendForAllSub', { username: activeOther?.username ?? '' })}</span>
                </button>
              )}
              <button className="db-chat-sheet-btn ghost" onClick={() => setConfirmDel(false)} disabled={busy}>{tc('cancel')}</button>
            </div>
          </>
        )}

        {/* delete chat (whole conversation) confirm */}
        {confirmConvDel && (
          <>
            <div className="db-chat-sheet-ov" onClick={() => !busy && setConfirmConvDel(false)} />
            <div className="db-chat-sheet">
              <div className="db-chat-sheet-title">{t('chat.deleteChatsTitle', { count: selectedConvs.size })}</div>
              <button className="db-chat-sheet-btn danger" onClick={handleClearConvs} disabled={busy}>
                <span>{t('chat.deleteForMe')}</span>
                <span className="db-chat-sheet-sub">{t('chat.deleteChatSub')}</span>
              </button>
              <button className="db-chat-sheet-btn ghost" onClick={() => setConfirmConvDel(false)} disabled={busy}>{tc('cancel')}</button>
            </div>
          </>
        )}

        {/* toast */}
        {notice && <div className={`db-chat-notice ${notice.ok ? '' : 'err'}`}>{notice.msg}</div>}
      </aside>
    </>
  )
}
