'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useRealtimeChannel, useResyncOnVisible } from '@/lib/supabase/useRealtimeChannel'
import ChatDrawer from './ChatDrawer'
import { TableCallPill } from './TableCall'
import LottieIcon from '@/components/LottieIcon'
import LocaleSwitcher from '@/components/LocaleSwitcher'

interface Notification {
  id: string; type: string; title: string; body: string
  is_read: boolean; created_at: string; data: Record<string, unknown>
}

// Emoji fallback, used only when notifLottie() returns null (or the Lottie fails to load).
const NOTIF_ICON: Record<string, string> = {
  deposit: '💰', withdrawal: '↑', ticket_purchased: '🎫',
  lottery_won: '🏆', lottery_closed: '🔒', lottery_refunded: '↩️', lottery_ticket_sold: '🎟️', creator_earnings: '🎨',
  new_follower: '👤', subscription_activated: '💎', subscription_expired: '⌛',
  comment_reply: '💬', comment_posted: '🗨️', admin_announcement: '📢',
  creator_application_approved: '🎉', creator_application_rejected: '📄',
  creator_invited_free: '🎉', creator_invite_paid: '🎉', creator_invite_received: '✉️',
  creator_plan_activated: '💎', creator_plan_expiring: '⌛', creator_plan_expired: '⌛',
  creator_bonus_granted: '🎁',
  // Tournaments. Phase 7 completes the set — before it, every one of these fell through to the
  // generic bell, so a prize receipt and a "you are out" looked identical in the list.
  tournament_match_ready: '🏆', tournament_finished: '🏆', tournament_round_scheduled: '📅',
  tournament_match_reminder: '⏰', tournament_reschedule_proposed: '🕑',
  tournament_eliminated: '🎲', tournament_advanced: '✅', tournament_payout_paid: '💰',
}

// Per-notification Lottie, keyed by type. The two types that carry more than
// one title are disambiguated by an ASCII substring of the title, so matching
// never depends on emoji. Anything unknown → null = fall back to the emoji above.
function notifLottie(n: { type: string; title: string }): string | null {
  switch (n.type) {
    case 'deposit':              return '/lottie/deposit.json'
    case 'withdrawal':           return '/lottie/withdraw.json'
    case 'ticket_purchased':     return '/lottie/ticket.json'
    case 'lottery_won':          return n.title.includes('Prize') ? '/lottie/gift_premium.json' : '/lottie/premium1.json'
    case 'lottery_closed':       return '/lottie/warning.json'
    case 'lottery_refunded':     return '/lottie/refund.json'
    case 'lottery_ticket_sold':  return n.title.includes('Published') ? '/lottie/success_popup.json' : '/lottie/buy_ticket.json'
    case 'creator_earnings':     return '/lottie/Success.json'
    case 'new_follower':         return '/lottie/Star.json'
    case 'admin_announcement':   return '/lottie/announcement.json'
    case 'comment_reply':
    case 'comment_posted':       return '/lottie/comments.json'
    case 'subscription_activated':
    case 'subscription_expired': return '/lottie/Premium.json'

    // ── creator access ──
    // An invitation you must act on (accept / pay).
    case 'creator_invite_received':      return '/lottie/invite.json'
    // The three ways "🎉 You're a Creator!" is announced: an approved application, a free invite,
    // and a paid invite that settled on-chain. Same milestone → same celebration.
    case 'creator_application_approved':
    case 'creator_invited_free':
    case 'creator_invite_paid':          return '/lottie/success_popup.json'
    case 'creator_application_rejected': return '/lottie/warning.json'
    case 'creator_plan_activated':
    case 'creator_plan_expiring':
    case 'creator_plan_expired':         return '/lottie/Premium.json'
    // Bonus lotteries landing — the automatic new-creator welcome bonus, or an admin's gift.
    case 'creator_bonus_granted':        return '/lottie/gift_premium.json'

    default:                     return null
  }
}

// `urlMode` = this Header is rendered inside the public app/[locale]/(app) shell (become-creator,
// /lottery, /u), where the page's locale comes from the URL prefix. There the language switcher must
// NAVIGATE to the same path under the new locale (/fa/become-creator) — a cookie-only switch would
// leave the URL (and thus the rendered locale) unchanged. The cookie-based (dashboard) shell omits it.
export default function Header({ urlMode = false }: { urlMode?: boolean }) {
  const t = useTranslations('header')
  const locale = useLocale()
  const fmtAgo = useCallback((iso: string) => {
    const d = Date.now() - new Date(iso).getTime()
    if (d < 60000) return t('justNow')
    if (d < 3600000) return t('minutesAgo', { count: Math.floor(d / 60000) })
    if (d < 86400000) return t('hoursAgo', { count: Math.floor(d / 3600000) })
    return new Date(iso).toLocaleDateString(locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  }, [t, locale])
  const [authUserId, setAuthUserId] = useState('')
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [unreadMessages, setUnreadMessages] = useState(0)
  const [showNotif, setShowNotif] = useState(false)
  const [notifLoading, setNotifLoading] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [chatTarget, setChatTarget] = useState<{ id: string; username: string; token: number } | null>(null)
  // ids already placed in the list — so a notification arriving from BOTH the initial fetch and
  // the realtime INSERT push is shown once and counted once (was duplicating + double-badging).
  const knownNotifIds = useRef<Set<string>>(new Set())

  const loadNotifications = useCallback(async () => {
    setNotifLoading(true)
    try {
      const res = await fetch('/api/notifications')
      if (!res.ok) return
      const json = await res.json()
      const list: Notification[] = json.data ?? []
      knownNotifIds.current = new Set(list.map(n => n.id))
      setNotifications(list)
      setUnreadCount(list.filter(n => !n.is_read).length)
    } finally { setNotifLoading(false) }
  }, [])

  const markAllRead = useCallback(() => {
    setNotifications(prev => prev.map(n => ({ ...n, is_read: true })))
    setUnreadCount(0)
    fetch('/api/notifications', { method: 'POST' }).catch(() => {})
  }, [])

  const toggleNotif = useCallback(() => {
    setShowNotif(v => {
      if (!v) loadNotifications()
      return !v
    })
  }, [loadNotifications])

  // initial loads
  useEffect(() => { loadNotifications() }, [loadNotifications])

  // open the chat drawer straight onto a user (fired by profile "Message" buttons)
  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent).detail as { id?: string; username?: string }
      if (!d?.id) return
      setChatTarget({ id: d.id, username: d.username ?? '', token: Date.now() })
      setChatOpen(true)
    }
    window.addEventListener('myclover:open-chat', handler)
    return () => window.removeEventListener('myclover:open-chat', handler)
  }, [])

  // who am I (for notifications realtime)
  useEffect(() => {
    const load = async () => {
      try {
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return
        setAuthUserId(user.id)
      } catch { }
    }
    load()
  }, [])

  // realtime: notifications insert/update, through useRealtimeChannel so the subscription survives
  // what a bare `.subscribe()` does not. Realtime closes the channel the moment the JWT expires
  // ("InvalidJWTToken"), which is once an hour — and with no status callback that was silent, so the
  // bell stopped updating for the rest of the page load. The INSERT handler dedupes by id: a
  // notification can land from both the initial fetch and this push, which showed it twice and
  // double-counted the badge.
  const onNotifInsert = useCallback((n: Notification) => {
    if (knownNotifIds.current.has(n.id)) return
    knownNotifIds.current.add(n.id)
    setNotifications(prev => [n, ...prev].slice(0, 20))
    if (!n.is_read) setUnreadCount(prev => prev + 1)
  }, [])

  const onNotifUpdate = useCallback((u: Notification) => {
    setNotifications(prev => prev.map(n => n.id === u.id ? { ...n, is_read: u.is_read } : n))
    if (u.is_read) setUnreadCount(prev => Math.max(0, prev - 1))
  }, [])

  useRealtimeChannel<Notification>('hdr-notifs', !!authUserId, [
    { event: 'INSERT', table: 'notifications', filter: `user_id=eq.${authUserId}`, handler: p => onNotifInsert(p.new) },
    { event: 'UPDATE', table: 'notifications', filter: `user_id=eq.${authUserId}`, handler: p => onNotifUpdate(p.new) },
  ], loadNotifications)

  useResyncOnVisible(!!authUserId, loadNotifications)

  // close dropdown on outside click
  useEffect(() => {
    if (!showNotif) return
    const handler = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest('#db-notif-panel') && !t.closest('#db-notif-btn')) setShowNotif(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showNotif])

  return (
    <>
    <div className="db-topbar">
      {/* ── Where you are expected ──
          First in the bar, before the bell, because it is the only thing here that is about a
          deadline. Renders nothing when the player is owed nothing, which is almost always — and
          nothing at all in the public `app/[locale]/(app)` shell, which has no provider above it and
          gets the context's "nothing" default rather than a crash. */}
      <TableCallPill />

      {/* ── Messages (opens chat drawer) ── */}
      <button type="button" onClick={() => setChatOpen(v => !v)}
        className={`db-hbtn ${chatOpen ? 'active' : ''}`} aria-label={t('messages')}>
        <img src="/icons/sms.png" alt="" />
        {unreadMessages > 0 && (
          <span className="db-badge">{unreadMessages > 9 ? '9+' : unreadMessages}</span>
        )}
      </button>

      {/* ── Notifications ── */}
      <div style={{ position: 'relative' }}>
        <button id="db-notif-btn" type="button" onClick={toggleNotif}
          className={`db-hbtn ${showNotif ? 'active' : ''}`} aria-label={t('notifications')}>
          <img src="/icons/notification.png" alt="" />
          {unreadCount > 0 && (
            <span className="db-badge">{unreadCount > 9 ? '9+' : unreadCount}</span>
          )}
        </button>

        {showNotif && (
          <div id="db-notif-panel" className="db-npanel">
            <div className="db-nhead">
              <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem' }}>
                <span className="db-ntitle">{t('notifications')}</span>
                {unreadCount > 0 && <span className="db-npill">{t('newCount', { count: unreadCount })}</span>}
              </div>
              {unreadCount > 0 && (
                <button type="button" className="db-mark" onClick={markAllRead}>{t('markAllRead')}</button>
              )}
            </div>

            <div className="db-nlist">
              {notifLoading ? (
                <div className="db-nempty">
                  <div className="db-nspin" />
                </div>
              ) : notifications.length === 0 ? (
                <div className="db-nempty">
                  <p style={{ fontSize: '1.6rem', marginBottom: '.4rem' }}>🔔</p>
                  {t('empty')}
                </div>
              ) : notifications.map(n => {
                const lottie = notifLottie(n)
                return (
                  <div key={n.id} className={`db-nrow ${!n.is_read ? 'unread' : ''}`}>
                    <div className={`db-nemoji ${lottie ? 'lottie' : ''}`}>
                      {lottie
                        ? <LottieIcon src={lottie} loop style={{ width: 34, height: 34 }} />
                        : (NOTIF_ICON[n.type] ?? '🔔')}
                    </div>
                    <div className="db-ntxt">
                      <p className="db-nt">{n.title}</p>
                      <p className="db-nb">{n.body}</p>
                      <p className="db-na">{fmtAgo(n.created_at)}</p>
                    </div>
                    {!n.is_read && <span className="db-ndot" />}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── Language switcher ── */}
      <LocaleSwitcher urlMode={urlMode} />
    </div>

    <ChatDrawer open={chatOpen} target={chatTarget} onClose={() => setChatOpen(false)} onUnread={setUnreadMessages} />
    </>
  )
}
