'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

const NAV = [
  { key: 'home',      tkey: 'dashboard',     icon: 'home.png',        href: '/dashboard' },
  { key: 'create',    tkey: 'createLottery', icon: 'plus.png',        href: '/create' },
  { key: 'invite',    tkey: 'invite',        icon: 'users.png',       href: '/creator/invites' },
  { key: 'plans',     tkey: 'plans',         icon: 'gem.png',         href: '/creator/plans' },
  { key: 'manage',    tkey: 'myLotteries',   icon: 'bubble.png',      href: '/dashboard?tab=manage' },
  { key: 'tickets',   tkey: 'tickets',       icon: 'ticket.png',      href: '/dashboard?tab=tickets' },
  { key: 'lotteries', tkey: 'lotteries',     icon: 'voting.png',      href: '/dashboard?tab=lotteries' },
  { key: 'wallet',    tkey: 'wallet',        icon: 'wallet.png',      href: '/dashboard?tab=wallet' },
  { key: 'account',   tkey: 'account',       icon: 'user-circle.png', href: '/dashboard?tab=account' },
] as const

export default function Sidebar() {
  const t = useTranslations('nav')
  const pathname = usePathname()
  const router = useRouter()
  const [tab, setTab] = useState<string | null>(null)

  useEffect(() => {
    setTab(new URLSearchParams(window.location.search).get('tab'))
  }, [pathname])

  const isActive = (item: (typeof NAV)[number]) => {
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
        {NAV.map(item => (
          <a key={item.key} href={item.href} className={`db-item ${isActive(item) ? 'active' : ''}`}>
            <img src={`/icons/${item.icon}`} alt="" className="db-ico" />
            <span className="db-label">{t(item.tkey)}</span>
          </a>
        ))}
      </nav>

      <div className="db-foot">
        <button type="button" onClick={logout} className="db-logout">
          <img src="/icons/logout.png" alt="" className="db-ico" />
          <span className="db-label">{t('logout')}</span>
        </button>
      </div>
    </aside>
  )
}
