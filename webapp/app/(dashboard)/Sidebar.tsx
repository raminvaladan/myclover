'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useGamesNav } from '@/lib/games/useGamesNav'
import Avatar from '@/components/ui/Avatar'

type NavItem = { key: string; tkey: string; icon: string; href: string }

const NAV: NavItem[] = [
  { key: 'home',      tkey: 'dashboard',     icon: 'home.png',        href: '/dashboard' },
  { key: 'create',    tkey: 'createLottery', icon: 'plus.png',        href: '/create' },
  { key: 'invite',    tkey: 'invite',        icon: 'users.png',       href: '/creator/invites' },
  { key: 'plans',     tkey: 'plans',         icon: 'gem.png',         href: '/creator/plans' },
  { key: 'manage',    tkey: 'myLotteries',   icon: 'bubble.png',      href: '/dashboard?tab=manage' },
  { key: 'tickets',   tkey: 'tickets',       icon: 'ticket.png',      href: '/dashboard?tab=tickets' },
  { key: 'lotteries', tkey: 'lotteries',     icon: 'voting.png',      href: '/dashboard?tab=lotteries' },
  { key: 'wallet',    tkey: 'wallet',        icon: 'wallet.png',      href: '/dashboard?tab=wallet' },
  { key: 'account',   tkey: 'account',       icon: 'user-circle.png', href: '/dashboard?tab=account' },
  { key: 'support',   tkey: 'support',       icon: 'support.png',     href: '/support' },
]

export default function Sidebar() {
  const t = useTranslations('nav')
  const pathname = usePathname()
  const router = useRouter()
  const [tab, setTab] = useState<string | null>(null)
  const [me, setMe] = useState<{ name: string; email: string; avatar: string | null } | null>(null)

  // Games Phase 9. Present only when the API says this viewer has a playable game — so the entry
  // appears the moment an admin opens the section, and never points at a dark one. It leads to the
  // hub rather than to a table: with more than one game, a menu entry aimed at a table has to pick a
  // favourite, and would still be pointing at it after the second game shipped.
  // Tournament rides the SAME gate, deliberately. A tournament is played with a game, so a room
  // offered to somebody who has no game to play is a menu entry that leads nowhere — and the section
  // already refuses to advertise a dark surface anywhere else. It sits directly under Games because
  // that is what it is about, and the icon is the section's own rather than a second dice.
  //
  // ⚠️ `/play/tournaments`, NOT `/tournaments`: the latter is the PUBLIC bracket surface, matched by
  // prefix in proxy.ts BEFORE the auth check. See the header of the page this points at.
  const games = useGamesNav()

  // Marketplace P1. The Deliveries entry appears only for somebody who is actually a party to one —
  // the same rule the Games entry follows, and for a stronger reason here: `/fulfilments` correctly
  // shows "nothing to deliver" to everyone else, and a permanent menu item leading to an empty page
  // is how a section teaches people to ignore it. It appears the moment a product lottery draws them
  // a prize, with nothing to deploy.
  //
  // Fail-closed like `useGamesNav`: an unreachable API draws no entry. Briefly missing beats a menu
  // item that 404s.
  const [hasFulfilments, setHasFulfilments] = useState(false)
  useEffect(() => {
    let alive = true
    fetch('/api/fulfilments')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (alive) setHasFulfilments(Array.isArray(d?.fulfilments) && d.fulfilments.length > 0) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  // Marketplace A6. My auctions rides the SWITCH, not the viewer's own activity — which is a
  // different rule from Deliveries directly above, and deliberately so. A delivery is an errand that
  // happens TO you, so an entry before there is one leads nowhere. A watchlist is somewhere you go to
  // START, and while the surface was dark there was no door at all: A5 shipped the page reachable
  // only through the "Save this search" link on `/auctions`. The moment the operator opens the
  // section, the way in should exist for everybody.
  //
  // Fail-closed like the two gates above it: `getMarketplaceSettings()` resolves a missing key, a
  // malformed value or an unreachable database to OFF, so a bad answer hides the entry rather than
  // drawing one that leads to a 404.
  const [auctionsOpen, setAuctionsOpen] = useState(false)
  useEffect(() => {
    let alive = true
    fetch('/api/marketplace/settings')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (alive) setAuctionsOpen(d?.auctionsEnabled === true) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const items: NavItem[] = (() => {
    const base = games.hubHref
      ? [
          // Between "Lotteries" and "Wallet": it is a place to go and do something, which is what the
          // items above it are, and it is not a money screen, which is what the ones below are.
          ...NAV.slice(0, 7),
          { key: 'games', tkey: 'games', icon: 'games.png', href: games.hubHref },
          { key: 'tournaments', tkey: 'tournaments', icon: 'tournament.png', href: '/play/tournaments' },
          ...NAV.slice(7),
        ]
      : [...NAV] // a copy: the splice below must never reach the module-level constant
    // Marketplace. "Create auction" sits directly under "Create Lottery" — the two ways a creator
    // starts something here, side by side — and rides the same switch as My auctions below. Until
    // 2026-09-08 nothing linked to `/create/auction` at all: the page existed, the API worked, and
    // the only way to reach it was to type the address. A creator who has to guess a URL has been
    // told the feature does not exist. The page itself sends non-creators to `/become-creator`, so
    // the entry is safe to show to everybody the switch is open for.
    if (auctionsOpen) {
      const at = base.findIndex(i => i.key === 'create')
      const entry: NavItem = { key: 'createAuction', tkey: 'createAuction', icon: 'create.png', href: '/create/auction' }
      base.splice(at < 0 ? 0 : at + 1, 0, entry)
    }
    // Both extras land directly above Support, in the order Deliveries then My auctions: they are
    // the two "something of yours is elsewhere on this site" entries, and Support stays last.
    const extras: NavItem[] = []
    if (hasFulfilments) {
      // Where you go when a parcel needs something from you.
      extras.push({ key: 'fulfilments', tkey: 'fulfilments', icon: 'order_history.png', href: '/fulfilments' })
    }
    if (auctionsOpen) {
      // ⚠️ `/my-auctions`, NEVER `/auctions/mine`: `proxy.ts` matches `localizedRoutes` by PREFIX and
      // returns on a match, before any auth logic runs, so an authed page under `/auctions` would be
      // swallowed by the intl middleware and served with no guard. See the page's own header.
      // `stocks.png` (a price climbing), not a second `order_history.png` — two adjacent entries
      // sharing one glyph is a menu that has stopped distinguishing them.
      extras.push({ key: 'myAuctions', tkey: 'myAuctions', icon: 'stocks.png', href: '/my-auctions' })
    }
    if (extras.length === 0) return base
    const at = base.findIndex(i => i.key === 'support')
    return at < 0 ? [...base, ...extras] : [...base.slice(0, at), ...extras, ...base.slice(at)]
  })()

  useEffect(() => {
    setTab(new URLSearchParams(window.location.search).get('tab'))
  }, [pathname])

  // Load the signed-in user so the footer shows which account is connected.
  useEffect(() => {
    let alive = true
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!alive || !user) return
      const { data } = await supabase
        .from('users')
        .select('display_name, username, email, avatar_url')
        .eq('id', user.id)
        .single()
      if (!alive) return
      setMe({
        name: data?.display_name || data?.username || user.email || '',
        email: data?.email || user.email || '',
        avatar: data?.avatar_url ?? null,
      })
    })()
    return () => { alive = false }
  }, [])

  // 🩸 The MOST SPECIFIC match wins, and that is load-bearing rather than tidy. Games points at
  // `/play` and Tournament at `/play/tournaments`, so a plain per-item prefix test lights BOTH up on
  // the tournament room — the menu would be telling the reader they are in two places at once. The
  // longest matching href is the one the reader is actually in.
  const routeMatch = (href: string) =>
    pathname === href || pathname.startsWith(href + '/') ? href.length : 0
  const bestRouteLen = Math.max(
    0, ...items.filter(i => !i.href.startsWith('/dashboard')).map(i => routeMatch(i.href)),
  )

  const isActive = (item: NavItem) => {
    if (item.href.startsWith('/dashboard')) {
      if (pathname !== '/dashboard') return false
      if (item.key === 'home') return !tab
      return tab === item.key
    }
    const len = routeMatch(item.href)
    return len > 0 && len === bestRouteLen
  }

  const logout = async () => {
    try { await createClient().auth.signOut() } catch {}
    router.push('/login')
  }

  return (
    <aside className="db-sidebar">
      <a href="/dashboard" className="db-brand">
        <img src="/logo-green.png" alt="" />
        <span className="db-brand-name">MY CLOVER</span>
      </a>

      <nav className="db-nav">
        {items.map(item => (
          <a key={item.key} href={item.href} data-tour={item.key} className={`db-item ${isActive(item) ? 'active' : ''}`}>
            <img src={`/icons/${item.icon}`} alt="" className="db-ico" />
            <span className="db-label">{t(item.tkey)}</span>
          </a>
        ))}
      </nav>

      <div className="db-foot">
        <a href="/dashboard?tab=account" className="db-user-main" title={me?.email || ''}>
          <Avatar src={me?.avatar} name={me?.name} size={40} ring />
          <span className="db-user-info">
            <span className="db-user-name">{me?.name || ' '}</span>
            <span className="db-user-email">{me?.email || ' '}</span>
          </span>
        </a>
        <button type="button" onClick={logout} className="db-user-logout" title={t('logout')} aria-label={t('logout')}>
          <img src="/icons/logout.png" alt="" />
        </button>
      </div>
    </aside>
  )
}
