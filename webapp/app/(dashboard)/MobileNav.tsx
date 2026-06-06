'use client'

/**
 * App-style bottom navigation for mobile (<=900px), where the hover-expand
 * sidebar is hidden. Gives the dashboard a native-app feel: a fixed bottom tab
 * bar with a raised center "Create" button, plus a "More" bottom-sheet for the
 * overflow destinations. Uses plain <a> navigation to match the sidebar (active
 * state is read from pathname + ?tab on each load). Hidden on desktop via CSS.
 */

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

type Item = { key: string; label: string; icon: string; href: string }

// two on the left of the center Create button, one on the right, then "More"
const LEFT: Item[] = [
  { key: 'overview',  label: 'Home',      icon: 'home.png',   href: '/dashboard' },
  { key: 'lotteries', label: 'Lotteries', icon: 'voting.png', href: '/dashboard?tab=lotteries' },
]
const RIGHT: Item[] = [
  { key: 'wallet',   label: 'Wallet',  icon: 'wallet.png', href: '/dashboard?tab=wallet' },
]
const MORE: Item[] = [
  { key: 'manage',    label: 'My Lotteries', icon: 'bubble.png',      href: '/dashboard?tab=manage' },
  { key: 'tickets',   label: 'Tickets',      icon: 'ticket.png',      href: '/dashboard?tab=tickets' },
  { key: 'pro',       label: 'Price',        icon: 'gem.png',         href: '/pro' },
  { key: 'account',   label: 'Account',      icon: 'user-circle.png', href: '/dashboard?tab=account' },
]

export default function MobileNav() {
  const pathname = usePathname()
  const router = useRouter()
  const [tab, setTab] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)

  useEffect(() => {
    setTab(new URLSearchParams(window.location.search).get('tab'))
    setMoreOpen(false) // collapse the sheet whenever the route changes
  }, [pathname])

  // lock background scroll while the sheet is open
  useEffect(() => {
    if (!moreOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [moreOpen])

  const onDash = pathname === '/dashboard'
  const isTab = (key: string) => onDash && (key === 'overview' ? !tab : tab === key)
  const isRoute = (href: string) => {
    const base = href.split('?')[0]
    return pathname === base || pathname.startsWith(base + '/')
  }
  const active = (it: Item) =>
    it.href.startsWith('/dashboard') ? isTab(it.key) : isRoute(it.href)
  const moreActive = MORE.some(active)
  const createActive = pathname === '/create' || (onDash && tab === 'create')

  const logout = async () => {
    try { await createClient().auth.signOut() } catch {}
    router.push('/login')
  }

  return (
    <>
      {/* ── More bottom-sheet ── */}
      <div className={`db-sheet-overlay ${moreOpen ? 'show' : ''}`} onClick={() => setMoreOpen(false)} />
      <div className={`db-sheet ${moreOpen ? 'open' : ''}`} role="dialog" aria-label="More menu" aria-hidden={!moreOpen}>
        <div className="db-sheet-grab" />
        <div className="db-sheet-grid">
          {MORE.map(it => (
            <a key={it.key} href={it.href}
               className={`db-sheet-item ${active(it) ? 'active' : ''}`}
               onClick={() => setMoreOpen(false)}>
              <span aria-hidden className="db-icm" style={{ WebkitMaskImage: `url(/icons/${it.icon})`, maskImage: `url(/icons/${it.icon})` }} />
              <span>{it.label}</span>
            </a>
          ))}
        </div>
        <button type="button" className="db-sheet-logout" onClick={logout}>
          <span aria-hidden className="db-icm" style={{ WebkitMaskImage: 'url(/icons/logout.png)', maskImage: 'url(/icons/logout.png)' }} />
          <span>Log out</span>
        </button>
      </div>

      {/* ── Bottom tab bar ── */}
      <nav className="db-bottomnav" aria-label="Primary">
        {LEFT.map(it => (
          <a key={it.key} href={it.href} className={`db-bn-item ${active(it) ? 'active' : ''}`}>
            <span aria-hidden className="db-icm" style={{ WebkitMaskImage: `url(/icons/${it.icon})`, maskImage: `url(/icons/${it.icon})` }} />
            <span>{it.label}</span>
          </a>
        ))}

        <a href="/create" className={`db-bn-create ${createActive ? 'active' : ''}`} aria-label="Create lottery">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
        </a>

        {RIGHT.map(it => (
          <a key={it.key} href={it.href} className={`db-bn-item ${active(it) ? 'active' : ''}`}>
            <span aria-hidden className="db-icm" style={{ WebkitMaskImage: `url(/icons/${it.icon})`, maskImage: `url(/icons/${it.icon})` }} />
            <span>{it.label}</span>
          </a>
        ))}

        <button type="button"
          className={`db-bn-item db-bn-more ${moreOpen || moreActive ? 'active' : ''}`}
          onClick={() => setMoreOpen(v => !v)} aria-label="More" aria-expanded={moreOpen}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
          </svg>
          <span>More</span>
        </button>
      </nav>
    </>
  )
}
