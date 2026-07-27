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
  const games = useGamesNav()
  const items: NavItem[] = games.hubHref
    ? [
        // Between "Lotteries" and "Wallet": it is a place to go and do something, which is what the
        // items above it are, and it is not a money screen, which is what the ones below are.
        ...NAV.slice(0, 7),
        { key: 'games', tkey: 'games', icon: 'games.png', href: games.hubHref },
        ...NAV.slice(7),
      ]
    : NAV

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

  const isActive = (item: NavItem) => {
    if (item.href.startsWith('/dashboard')) {
      if (pathname !== '/dashboard') return false
      if (item.key === 'home') return !tab
      return tab === item.key
    }
    return pathname === item.href || pathname.startsWith(item.href + '/')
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
