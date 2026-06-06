'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

const NAV = [
  { key: 'home',      label: 'Dashboard',      icon: 'home.png',        href: '/dashboard' },
  { key: 'create',    label: 'Create Lottery', icon: 'plus.png',        href: '/create' },
  { key: 'manage',    label: 'My Lotteries',   icon: 'bubble.png',      href: '/dashboard?tab=manage' },
  { key: 'tickets',   label: 'Tickets',        icon: 'ticket.png',      href: '/dashboard?tab=tickets' },
  { key: 'lotteries', label: 'Lotteries',      icon: 'voting.png',      href: '/dashboard?tab=lotteries' },
  { key: 'wallet',    label: 'Wallet',         icon: 'wallet.png',      href: '/dashboard?tab=wallet' },
  { key: 'pro',       label: 'Price',          icon: 'gem.png',         href: '/pro' },
  { key: 'account',   label: 'Account',        icon: 'user-circle.png', href: '/dashboard?tab=account' },
] as const

export default function Sidebar() {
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
            <span aria-hidden className="db-icm" style={{ WebkitMaskImage: `url(/icons/${item.icon})`, maskImage: `url(/icons/${item.icon})` }} />
            <span className="db-label">{item.label}</span>
          </a>
        ))}
      </nav>

      <div className="db-foot">
        <button type="button" onClick={logout} className="db-logout">
          <span aria-hidden className="db-icm" style={{ WebkitMaskImage: 'url(/icons/logout.png)', maskImage: 'url(/icons/logout.png)' }} />
          <span className="db-label">Log out</span>
        </button>
      </div>
    </aside>
  )
}
