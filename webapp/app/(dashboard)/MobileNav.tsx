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
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useGamesNav } from '@/lib/games/useGamesNav'
import Avatar from '@/components/ui/Avatar'

type Item = { key: string; tkey: string; icon: string; href: string }

// two on the left of the center Create button, one on the right, then "More"
const LEFT: Item[] = [
  { key: 'overview',  tkey: 'home',      icon: 'home.png',   href: '/dashboard' },
  { key: 'lotteries', tkey: 'lotteries', icon: 'voting.png', href: '/dashboard?tab=lotteries' },
]
const RIGHT: Item[] = [
  { key: 'wallet',   tkey: 'wallet',  icon: 'wallet.png', href: '/dashboard?tab=wallet' },
]
const MORE: Item[] = [
  { key: 'invite',    tkey: 'invite',      icon: 'users.png',       href: '/creator/invites' },
  { key: 'plans',     tkey: 'plans',       icon: 'gem.png',         href: '/creator/plans' },
  { key: 'manage',    tkey: 'myLotteries', icon: 'bubble.png',      href: '/dashboard?tab=manage' },
  { key: 'tickets',   tkey: 'tickets',     icon: 'ticket.png',      href: '/dashboard?tab=tickets' },
  { key: 'account',   tkey: 'account',     icon: 'user-circle.png', href: '/dashboard?tab=account' },
  { key: 'support',   tkey: 'support',     icon: 'support.png',     href: '/support' },
]

export default function MobileNav() {
  const t = useTranslations('nav')
  const pathname = usePathname()
  const router = useRouter()
  const [tab, setTab] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [me, setMe] = useState<{ name: string; email: string; avatar: string | null } | null>(null)

  // Games Phase 9. The five bottom-bar slots are all spoken for, so Games lives in the "More" sheet —
  // and only when the API says this viewer actually has a playable game. First in the sheet: it is the
  // newest thing here and the only one that is not a lottery screen.
  // Tournament joins it on the same gate and directly after it — see the note in `Sidebar.tsx`. Both
  // are in the sheet for the same reason: the five bottom-bar slots are spoken for.
  const games = useGamesNav()
  const more: Item[] = games.hubHref
    ? [
        { key: 'games', tkey: 'games', icon: 'games.png', href: games.hubHref },
        { key: 'tournaments', tkey: 'tournaments', icon: 'tournament.png', href: '/play/tournaments' },
        ...MORE,
      ]
    : MORE

  useEffect(() => {
    setTab(new URLSearchParams(window.location.search).get('tab'))
    setMoreOpen(false) // collapse the sheet whenever the route changes
  }, [pathname])

  // Load the signed-in user so the "More" sheet shows which account is connected.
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

  // lock background scroll while the sheet is open
  useEffect(() => {
    if (!moreOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [moreOpen])

  const onDash = pathname === '/dashboard'
  const isTab = (key: string) => onDash && (key === 'overview' ? !tab : tab === key)
  // 🩸 Longest match wins — Games is `/play` and Tournament is `/play/tournaments`, so a plain prefix
  // test marks both of them active in the sheet at once. Same correction as `Sidebar.tsx`.
  const routeLen = (href: string) => {
    const base = href.split('?')[0]
    return pathname === base || pathname.startsWith(base + '/') ? base.length : 0
  }
  const bestRouteLen = Math.max(
    0, ...[...LEFT, ...RIGHT, ...more].filter(i => !i.href.startsWith('/dashboard')).map(i => routeLen(i.href)),
  )
  const active = (it: Item) =>
    it.href.startsWith('/dashboard')
      ? isTab(it.key)
      : routeLen(it.href) > 0 && routeLen(it.href) === bestRouteLen
  const moreActive = more.some(active)
  const createActive = pathname === '/create' || (onDash && tab === 'create')

  const logout = async () => {
    try { await createClient().auth.signOut() } catch {}
    router.push('/login')
  }

  return (
    <>
      {/* ── More bottom-sheet ── */}
      <div className={`db-sheet-overlay ${moreOpen ? 'show' : ''}`} onClick={() => setMoreOpen(false)} />
      <div className={`db-sheet ${moreOpen ? 'open' : ''}`} role="dialog" aria-label={t('more')} aria-hidden={!moreOpen}>
        <div className="db-sheet-grab" />
        <a href="/dashboard?tab=account" className="db-sheet-user" onClick={() => setMoreOpen(false)}>
          <Avatar src={me?.avatar} name={me?.name} size={44} ring />
          <div className="db-sheet-user-info">
            <span className="db-sheet-user-name">{me?.name || ' '}</span>
            <span className="db-sheet-user-email">{me?.email || ' '}</span>
          </div>
        </a>
        <div className="db-sheet-grid">
          {more.map(it => (
            <a key={it.key} href={it.href}
               className={`db-sheet-item ${active(it) ? 'active' : ''}`}
               onClick={() => setMoreOpen(false)}>
              <img src={`/icons/${it.icon}`} alt="" />
              <span>{t(it.tkey)}</span>
            </a>
          ))}
        </div>
        <button type="button" className="db-sheet-logout" onClick={logout}>
          <img src="/icons/logout.png" alt="" />
          <span>{t('logout')}</span>
        </button>
      </div>

      {/* ── Bottom tab bar ── */}
      <nav className="db-bottomnav" aria-label="Primary">
        {LEFT.map(it => (
          <a key={it.key} href={it.href} data-mtour={it.key === 'overview' ? 'home' : it.key} className={`db-bn-item ${active(it) ? 'active' : ''}`}>
            <img src={`/icons/${it.icon}`} alt="" />
            <span>{t(it.tkey)}</span>
          </a>
        ))}

        <a href="/create" data-mtour="create" className={`db-bn-create ${createActive ? 'active' : ''}`} aria-label={t('createLottery')}>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
        </a>

        {RIGHT.map(it => (
          <a key={it.key} href={it.href} data-mtour={it.key === 'overview' ? 'home' : it.key} className={`db-bn-item ${active(it) ? 'active' : ''}`}>
            <img src={`/icons/${it.icon}`} alt="" />
            <span>{t(it.tkey)}</span>
          </a>
        ))}

        <button type="button" data-mtour="more"
          className={`db-bn-item db-bn-more ${moreOpen || moreActive ? 'active' : ''}`}
          onClick={() => setMoreOpen(v => !v)} aria-label={t('more')} aria-expanded={moreOpen}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
          </svg>
          <span>{t('more')}</span>
        </button>
      </nav>
    </>
  )
}
