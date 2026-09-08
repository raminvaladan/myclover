'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import type { AdminUser } from '@/lib/admin/guard'
import { canSee, type AccessSnapshot } from '@/lib/admin/capabilities'

/* — minimal inline line-icons (match the hand-built SVG style used elsewhere) — */
const I = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>,
  ticket: <><path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1a2 2 0 0 0 0 4v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1a2 2 0 0 0 0-4Z" /><path d="M13 7v10" /></>,
  dice: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.3" /><circle cx="16" cy="16" r="1.3" /><circle cx="16" cy="8" r="1.3" /><circle cx="8" cy="16" r="1.3" /></>,
  chat: <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />,
  dollar: <><line x1="12" y1="1" x2="12" y2="23" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></>,
  arrowUp: <><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></>,
  chart: <><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /></>,
  percent: <><line x1="19" y1="5" x2="5" y2="19" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  cog: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />,
  activity: <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />,
  globe: <><circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" /></>,
  megaphone: <><path d="m3 11 18-5v12L3 14v-3z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></>,
  external: <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></>,
  lock: <><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>,
  inbox: <><polyline points="22 12 16 12 14 15 10 15 8 12 2 12" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></>,
  award: <><circle cx="12" cy="8" r="6" /><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" /></>,
  lifebuoy: <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="4" /><line x1="4.93" y1="4.93" x2="9.17" y2="9.17" /><line x1="14.83" y1="14.83" x2="19.07" y2="19.07" /><line x1="14.83" y1="9.17" x2="19.07" y2="4.93" /><line x1="4.93" y1="19.07" x2="9.17" y2="14.83" /></>,
  send: <><path d="M22 2 11 13" /><path d="M22 2 15 22l-4-9-9-4 20-7z" /></>,
  list: <><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><circle cx="3.5" cy="6" r="1.2" /><circle cx="3.5" cy="12" r="1.2" /><circle cx="3.5" cy="18" r="1.2" /></>,
}

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)

type Item = { label: string; icon: React.ReactNode; href?: string; cap?: string }
const SECTIONS: { title: string; items: Item[] }[] = [
  { title: 'Overview', items: [{ label: 'Dashboard', icon: I.grid, href: '/admin' }] },
  { title: 'Management', items: [
    { label: 'Users', icon: I.users, href: '/admin/users', cap: 'users.view' },
    { label: 'Lotteries', icon: I.ticket, href: '/admin/lotteries', cap: 'lotteries.view' },
    { label: 'Draws', icon: I.dice, href: '/admin/draws', cap: 'lotteries.view' },
    { label: 'Comments', icon: I.chat, href: '/admin/comments', cap: 'comments.view' },
    { label: 'Creators', icon: I.award, href: '/admin/creator-applications', cap: 'creators.view' },
    { label: 'Plans & policy', icon: I.cog, href: '/admin/creators', cap: 'creators.view' },
    // Games (Phase 7). One entry: /admin/games is the control room and links to matches, finance,
    // metrics and the Phase 2 board preview. The section itself may still be dark — this panel is how
    // that gets changed, so it is visible whether or not anyone can play yet.
    { label: 'Games', icon: I.dice, href: '/admin/games', cap: 'games.view' },
    // Marketplace AD2. It moved OUT of Communication and up here beside Games when it stopped being
    // "a dispute queue" and became a product line holding customer money: /admin/marketplace is now
    // the control room and links to escrows, auctions and the disputes queue underneath it — the same
    // shape /admin/games has. The M4 comment that used to sit below ("one entry, a menu of empty
    // pages is not a section") was right when the only actionable surface was arbitration; A4 gave
    // this section escrowed pots, live auctions and captures that need a human, so it is a section now.
    { label: 'Marketplace', icon: I.shield, href: '/admin/marketplace', cap: 'marketplace.view' },
    // The three rooms under the control room, spelled out. "One entry, the page links to the rest"
    // was the AD2 rule, and the operator who owns the platform could not find the auction tools
    // behind it — the links sit at the foot of a page that opens on wallet accounting. A section
    // whose sub-pages only the author can find is dark to everyone else; Finance lists its four rows
    // for the same reason. Same capability as the parent: these are views of the same money.
    { label: '· Auctions', icon: I.list, href: '/admin/marketplace/auctions', cap: 'marketplace.view' },
    { label: '· Escrows', icon: I.dollar, href: '/admin/marketplace/escrows', cap: 'marketplace.view' },
    { label: '· Disputes', icon: I.chat, href: '/admin/marketplace/disputes', cap: 'marketplace.view' },
  ] },
  { title: 'Communication', items: [
    { label: 'Support', icon: I.lifebuoy, href: '/admin/support', cap: 'support.view' },
    { label: 'Broadcast', icon: I.megaphone, href: '/admin/broadcast', cap: 'broadcast.send' },
  ] },
  // Social is its own section, not a row under Communication, because everything in it reaches an
  // audience OUTSIDE the platform on posts that cannot be unsent — a different blast radius from a
  // support reply or an in-app announcement. It is where every further channel tool lands.
  { title: 'Social', items: [
    { label: 'Telegram post', icon: I.send, href: '/admin/social/telegram', cap: 'broadcast.telegram' },
    { label: 'Creator directory', icon: I.list, href: '/admin/social/directory', cap: 'broadcast.telegram' },
    { label: 'Groups', icon: I.users, href: '/admin/social/groups', cap: 'broadcast.telegram' },
  ] },
  { title: 'Finance', items: [
    { label: 'Wallets & Fees', icon: I.dollar, href: '/admin/finance', cap: 'finance.view' },
    { label: 'Accounting', icon: I.chart, href: '/admin/finance/accounting', cap: 'finance.view' },
    { label: 'Fee splits', icon: I.percent, href: '/admin/finance/fees', cap: 'finance.fees' },
    { label: 'Settings', icon: I.cog, href: '/admin/finance/settings', cap: 'finance.settings' },
  ] },
  { title: 'System', items: [
    { label: 'Alerts', icon: I.bell, href: '/admin/alerts', cap: 'system.alerts' },
    { label: 'System health', icon: I.activity, href: '/admin/monitoring', cap: 'system.monitoring' },
    { label: 'Network', icon: I.globe, href: '/admin/network', cap: 'system.network' },
    { label: 'Audit log', icon: I.shield, href: '/admin/audit', cap: 'system.audit' },
  ] },
  { title: 'Access', items: [
    { label: 'Approvals', icon: I.inbox, href: '/admin/approvals' },
    { label: 'Admin access', icon: I.lock, href: '/admin/access', cap: 'access.manage' },
  ] },
]

export default function AdminSidebar({ admin, access, pendingApplications = 0 }: { admin: AdminUser; access: AccessSnapshot; pendingApplications?: number }) {
  const pathname = usePathname()
  const router = useRouter()

  // Hide any nav item the admin can't even see (owner sees everything). Sections with no
  // visible items drop out entirely. Pages + Server Actions enforce this authoritatively too.
  const visibleSections = SECTIONS
    .map((sec) => ({ ...sec, items: sec.items.filter((it) => !it.cap || canSee(access, it.cap)) }))
    .filter((sec) => sec.items.length > 0)

  // Live unresolved-alert badge — RLS lets admins read admin_alerts; realtime keeps it
  // in step so the count is current on every admin page, not just /admin/alerts.
  const [alerts, setAlerts] = useState<{ count: number; level: 'crit' | 'warn' | 'info' | null }>({ count: 0, level: null })
  useEffect(() => {
    const supabase = createClient()
    const load = async () => {
      const { data } = await supabase.from('admin_alerts').select('level').neq('status', 'resolved')
      const rows = (data || []) as { level: string }[]
      const level = rows.some((r) => r.level === 'crit')
        ? 'crit'
        : rows.some((r) => r.level === 'warn')
          ? 'warn'
          : rows.length
            ? 'info'
            : null
      setAlerts({ count: rows.length, level })
    }
    load()
    const ch = supabase
      .channel('side-alerts')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_alerts' }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [])

  // Live pending-approval badge — requesters see their own pending requests, approvers see all (RLS).
  const [pendingReqs, setPendingReqs] = useState(0)
  useEffect(() => {
    const supabase = createClient()
    const load = async () => {
      const { count } = await supabase
        .from('admin_action_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
      setPendingReqs(count || 0)
    }
    load()
    const ch = supabase
      .channel('side-approvals')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_action_requests' }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [])

  // Live support badge — active tickets whose last message is from the user (awaiting an admin
  // reply). RLS lets admins read every ticket; realtime keeps the count current across pages.
  const [openTickets, setOpenTickets] = useState(0)
  useEffect(() => {
    const supabase = createClient()
    const load = async () => {
      const { count } = await supabase
        .from('support_tickets')
        .select('id', { count: 'exact', head: true })
        .in('status', ['open', 'in_progress', 'waiting_user'])
        .eq('last_message_by', 'user')
      setOpenTickets(count || 0)
    }
    load()
    const ch = supabase
      .channel('side-support')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'support_tickets' }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [])

  // Pick the single best-matching nav link: an exact match wins, otherwise the
  // longest href that is a path-prefix of the current route — so /admin/finance
  // doesn't also light up while on /admin/finance/accounting.
  const hrefs = SECTIONS.flatMap((s) => s.items.map((i) => i.href).filter(Boolean) as string[])
  const exact = hrefs.find((h) => h === pathname)
  const activeHref =
    exact ??
    hrefs
      .filter((h) => h !== '/admin' && pathname.startsWith(h + '/'))
      .sort((a, b) => b.length - a.length)[0]
  const isActive = (href: string) => href === activeHref

  const logout = async () => {
    try { await createClient().auth.signOut() } catch {}
    router.push('/login')
  }

  const name = admin.display_name || admin.username || 'Admin'
  const initial = name.charAt(0).toUpperCase()

  return (
    <aside className="adm-side">
      <a href="/admin" className="adm-brand">
        <img src="/logo-green.png" alt="" />
        <b>MY CLOVER</b>
        <small>ADMIN</small>
      </a>

      <nav className="adm-nav">
        {visibleSections.map((sec) => (
          <div key={sec.title}>
            <div className="adm-navlabel">{sec.title}</div>
            {sec.items.map((it) =>
              it.href ? (
                <a key={it.label} href={it.href} className={`adm-item ${isActive(it.href!) ? 'active' : ''}`}>
                  <Svg>{it.icon}</Svg>
                  <span>{it.label}</span>
                  {it.href === '/admin/alerts' && alerts.count > 0 && (
                    <span className={`adm-badge lvl-${alerts.level}`}>{alerts.count}</span>
                  )}
                  {it.href === '/admin/approvals' && pendingReqs > 0 && (
                    <span className="adm-badge lvl-warn">{pendingReqs}</span>
                  )}
                  {it.href === '/admin/creator-applications' && pendingApplications > 0 && (
                    <span className="adm-badge lvl-info">{pendingApplications}</span>
                  )}
                  {it.href === '/admin/support' && openTickets > 0 && (
                    <span className="adm-badge lvl-warn">{openTickets}</span>
                  )}
                </a>
              ) : (
                <div key={it.label} className="adm-item soon" title="Coming in a later phase">
                  <Svg>{it.icon}</Svg>
                  <span>{it.label}</span>
                  <span className="soonpill">SOON</span>
                </div>
              )
            )}
          </div>
        ))}
      </nav>

      <div className="adm-foot">
        <div className="adm-me">
          {admin.avatar_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="adm-me-av" src={admin.avatar_url} alt="" />
          ) : (
            <div className="adm-me-av">{initial}</div>
          )}
          <div className="adm-me-txt">
            <div className="adm-me-name">{name}</div>
            <div className="adm-me-role">Administrator</div>
          </div>
        </div>
        <a href="/dashboard" className="adm-foot-btn">
          <Svg>{I.external}</Svg>
          <span>Back to app</span>
        </a>
        <button type="button" onClick={logout} className="adm-foot-btn danger">
          <Svg>{I.logout}</Svg>
          <span>Log out</span>
        </button>
      </div>
    </aside>
  )
}
