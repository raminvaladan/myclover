'use client'

/**
 * Landing3D — the page shell for the 3D landing.
 *
 * The BlockchainGlobe canvas lives in a FIXED full-viewport stage behind the
 * content; sections are transparent glass layered over it. Sections that steer
 * the globe's scroll choreography mark themselves with data-globe="<keyframe>"
 * (read by GlobeRig in BlockchainGlobe.tsx).
 *
 * All copy arrives via props (see copy.ts) so the page is i18n-ready.
 * SSR-safe: the WebGL canvas is dynamically imported client-side only, WebGL
 * support is feature-detected, and a static CSS orb stands in when it's missing.
 */

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { localePrefix } from '@/i18n/config'
import { useGamesNav } from '@/lib/games/useGamesNav'
import LocaleSwitcher from '@/components/LocaleSwitcher'
import HowFlow from './HowFlow'
import type { Landing3DCopy } from './copy'

const BlockchainGlobe = dynamic(() => import('./BlockchainGlobe'), { ssr: false, loading: () => null })

// ─── rich text: render next-intl-style <em>/<b>/<br></br> tags from copy ────
function renderRich(str: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /<(em|b|br)>(.*?)<\/\1>/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) out.push(str.slice(last, m.index))
    if (m[1] === 'em') out.push(<em key={k++}>{m[2]}</em>)
    else if (m[1] === 'b') out.push(<strong key={k++}>{m[2]}</strong>)
    else out.push(<br key={k++} />)
    last = m.index + m[0].length
  }
  if (last < str.length) out.push(str.slice(last))
  return out
}

// ─── line icons ──────────────────────────────────────────────────────────────
const sp = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
const IconUsers = () => <svg viewBox="0 0 24 24" {...sp}><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" /></svg>
const IconShield = () => <svg viewBox="0 0 24 24" {...sp}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="M9 12l2 2 4-4" /></svg>
const IconBolt = () => <svg viewBox="0 0 24 24" {...sp}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg>
const IconWallet = () => <svg viewBox="0 0 24 24" {...sp}><path d="M3 7a2 2 0 012-2h12a2 2 0 012 2v0H5a2 2 0 00-2 2v6a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2" /><circle cx="16" cy="12" r="1.4" fill="currentColor" stroke="none" /></svg>
const IconEye = () => <svg viewBox="0 0 24 24" {...sp}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
const IconCheck = () => <svg viewBox="0 0 24 24" {...sp}><path d="M22 11.08V12a10 10 0 11-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>
const IconCrown = () => <svg viewBox="0 0 24 24" {...sp}><path d="M2 18h20M4 18l-1-9 5.5 4L12 5l3.5 8L21 9l-1 9" /></svg>
const IconArrow = () => <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M2 7.5h11M9 3l4 4.5-4 4.5" /></svg>
const IconSmallArrow = () => <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M1.5 6.5h10M7 2l4.5 4.5L7 11" /></svg>
const AppleLogo = () => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" /></svg>
const GooglePlayLogo = () => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.609 1.814L13.792 12 3.61 22.186a.996.996 0 0 1-.61-.92V2.734a1 1 0 0 1 .609-.92zm10.89 10.893l2.302 2.302-10.937 6.333 8.635-8.635zm3.199-3.198l2.807 1.626a1 1 0 0 1 0 1.73l-2.808 1.626L15.39 12l2.308-2.491zM5.864 2.658L16.802 8.99l-2.303 2.303-8.635-8.635z" /></svg>

// ─── supported chains (network belt + hero badges) ──────────────────────────
// Names are brand names — not translated. TRON is live today; the rest are
// built in and switch on later (Solana next, then Polygon — see the roadmap).
const CHAINS: { name: string; icon: string; live?: boolean }[] = [
  { name: 'TRON', icon: '/icons/tron.png', live: true },
  { name: 'Solana', icon: '/icons/sol.png' },
  { name: 'Polygon', icon: '/icons/pol.png' },
  { name: 'Ethereum', icon: '/icons/eth.png' },
  { name: 'BNB Chain', icon: '/icons/bnb.png' },
  { name: 'Base', icon: '/icons/base.png' },
  { name: 'Arbitrum', icon: '/icons/arb.png' },
]

// ─── live stats ──────────────────────────────────────────────────────────────
interface Stats { creators: number; lotteries: number; tickets: number; winners: number; prizesPaid: number; volume: number }
const fmtN = (n: number) => n.toLocaleString()
const fmtMoney = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(1)}K` : `$${n}`)

function animateCounter(el: HTMLElement, duration = 1600) {
  const target = Number(el.getAttribute('data-t') || '0')
  const start = performance.now()
  const tick = (now: number) => {
    const p = Math.min((now - start) / duration, 1)
    const eased = 1 - Math.pow(1 - p, 3)
    el.textContent = Math.floor(eased * target).toLocaleString()
    if (p < 1) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

// ─── main component ──────────────────────────────────────────────────────────
export default function Landing3D({ copy }: { copy: Landing3DCopy }) {
  const t = copy
  const [stats, setStats] = useState<Stats | null>(null)
  const [reduced, setReduced] = useState(false)
  const [webgl, setWebgl] = useState<boolean | null>(null)
  const [authed, setAuthed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false) // mobile hamburger menu

  const marqueeItems = useMemo(() => [...t.marquee, ...t.marquee], [t.marquee])

  // auth-aware nav/CTA targets (same behaviour as the previous landing)
  useEffect(() => {
    let active = true
    createClient().auth.getUser().then(({ data }) => { if (active) setAuthed(!!data.user) }).catch(() => {})
    return () => { active = false }
  }, [])
  // Locale prefix for PUBLIC links (SEO Phase 5a-2): '' for en, '/<code>' otherwise. The account/create
  // links point at cookie-based routes (/login, /register, /dashboard, /create) and stay unprefixed.
  const lp = localePrefix(useLocale())
  // Games Phase 9 — see `useGamesNav`: a client-side check, because a fetch in this page's server body
  // would strand this very component behind the async next-intl root layout.
  const games = useGamesNav()
  const accountLink = authed
    ? { href: '/dashboard', label: t.nav.dashboard }
    : { href: '/login', label: t.nav.signIn }
  const createHref = authed ? '/create' : '/register'

  // feature-detect WebGL once, client-side (page must degrade gracefully without it)
  useEffect(() => {
    try {
      const c = document.createElement('canvas')
      const ok = !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')))
      setWebgl(ok)
    } catch {
      setWebgl(false)
    }
  }, [])

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mq.matches)
    const fn = (e: MediaQueryListEvent) => setReduced(e.matches)
    mq.addEventListener('change', fn)
    return () => mq.removeEventListener('change', fn)
  }, [])

  // live network numbers — straight from the chain via /api/stats
  useEffect(() => {
    let active = true
    fetch('/api/stats').then(r => r.json()).then(d => { if (active) setStats(d) }).catch(() => {})
    return () => { active = false }
  }, [])

  // scroll-driven UI: nav blur, reveals, counters, magnetic buttons
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const nav = document.getElementById('l3-nav')
    const onScroll = () => nav?.classList.toggle('scrolled', window.scrollY > 40)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })

    const ro = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('on') })
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' })
    document.querySelectorAll('.l3 .rv').forEach(el => ro.observe(el))

    // counters fire when scrolled into view; keep watching until a real value lands
    const co = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return
        const el = e.target as HTMLElement
        animateCounter(el)
        if (Number(el.getAttribute('data-t') || '0') > 0) co.unobserve(el)
      })
    }, { threshold: 0.4 })
    document.querySelectorAll<HTMLElement>('.l3 .cnt').forEach(el => co.observe(el))

    const magCleanups: Array<() => void> = []
    if (!reduce) {
      document.querySelectorAll<HTMLElement>('.l3 .mag').forEach(el => {
        const move = (e: MouseEvent) => {
          const r = el.getBoundingClientRect()
          el.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.24}px, ${(e.clientY - r.top - r.height / 2) * 0.4}px)`
        }
        const leave = () => { el.style.transform = '' }
        el.addEventListener('mousemove', move)
        el.addEventListener('mouseleave', leave)
        magCleanups.push(() => { el.removeEventListener('mousemove', move); el.removeEventListener('mouseleave', leave) })
      })
    }

    return () => {
      window.removeEventListener('scroll', onScroll)
      magCleanups.forEach(fn => fn())
      ro.disconnect()
      co.disconnect()
    }
  }, [])

  // once live numbers arrive, animate counters already on screen
  useEffect(() => {
    if (!stats) return
    document.querySelectorAll<HTMLElement>('.l3 .cnt').forEach(el => {
      const r = el.getBoundingClientRect()
      if (Number(el.getAttribute('data-t') || '0') > 0 && el.textContent === '0' && r.top < window.innerHeight && r.bottom > 0) {
        animateCounter(el)
      }
    })
  }, [stats])

  const featureIcons = [<IconCrown key="0" />, <IconShield key="1" />, <IconBolt key="2" />, <IconWallet key="3" />, <IconEye key="4" />, <IconCheck key="5" />]
  const whyIcons = [<IconUsers key="0" />, <IconBolt key="1" />, <IconEye key="2" />]

  return (
    <div className="l3">
      {/* screen-reader summary of the page & the decorative globe */}
      <p className="sr-only">{t.srSummary}</p>

      {/* ── fixed deep-space stage: the globe travels through the page here ── */}
      <div className="l3-stage" aria-hidden="true">
        {webgl === false ? (
          <div className="l3-orb-fallback" />
        ) : (
          webgl === true && <BlockchainGlobe reduced={reduced} onFail={() => setWebgl(false)} />
        )}
        <div className="l3-vignette" />
        <div className="l3-grain" />
      </div>

      {/* ── NAV ── */}
      <nav id="l3-nav">
        <a href={`${lp}/`} className="l3-logo">
          <img src="/logo-green.png" alt="" width={30} height={30} />
          <span>MY CLOVER</span>
        </a>
        {/* desktop links — hidden on phones (see landing3d.css @media 760px) */}
        <ul className="l3-nav-links">
          <li><a href="#how">{t.nav.howItWorks}</a></li>
          <li><a href="#features">{t.nav.features}</a></li>
          <li><a href="#numbers">{t.nav.stats}</a></li>
          <li><a href={`${lp}/browse`}>{t.nav.browse}</a></li>
          {/* Games Phase 9. Absent until the API says the section exists for this viewer, so the header
              cannot offer a link into a dark section — the same inherited-visibility rule the public
              pages are built on, rather than a second copy of the switch logic. */}
          {games.visible && <li><a href={`${lp}/games`}>{t.nav.games}</a></li>}
          <li className="l3-nav-lang"><LocaleSwitcher urlMode dark /></li>
          <li><a href={accountLink.href}>{accountLink.label}</a></li>
          <li><a href={createHref} className="l3-nav-btn mag">{t.nav.getStarted}</a></li>
        </ul>
        {/* mobile cluster — globe stays reachable, the rest collapses into the menu */}
        <div className="l3-nav-mobile">
          <LocaleSwitcher urlMode dark />
          <button type="button" className={`l3-burger${menuOpen ? ' open' : ''}`}
            aria-label="Menu" aria-expanded={menuOpen} aria-controls="l3-menu"
            onClick={() => setMenuOpen(v => !v)}>
            <span /><span /><span />
          </button>
        </div>
      </nav>

      {/* mobile dropdown menu (+ dimming overlay) */}
      <div className={`l3-menu-ov${menuOpen ? ' show' : ''}`} onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <div id="l3-menu" className={`l3-menu${menuOpen ? ' open' : ''}`} role="menu" aria-hidden={!menuOpen}>
        <a href="#how" role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.howItWorks}</a>
        <a href="#features" role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.features}</a>
        <a href="#numbers" role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.stats}</a>
        <a href={`${lp}/browse`} role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.browse}</a>
        {games.visible && (
          <a href={`${lp}/games`} role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.games}</a>
        )}
        <a href={accountLink.href} role="menuitem" onClick={() => setMenuOpen(false)}>{accountLink.label}</a>
        <a href={createHref} className="l3-menu-cta" role="menuitem" onClick={() => setMenuOpen(false)}>{t.nav.getStarted}</a>
      </div>

      <main>
        {/* ── HERO ── */}
        <section className="l3-hero" data-globe="hero">
          <div className="l3-hero-inner">
            <div className="l3-eyebrow"><span className="l3-dot" />{t.hero.eyebrow}</div>
            <h1>
              <span className="l3-line"><span>{t.hero.title1}</span></span>
              <span className="l3-line"><span>{t.hero.title2}</span></span>
              <span className="l3-line"><em>{t.hero.title3}</em></span>
            </h1>
            <p className="l3-hero-sub">{renderRich(t.hero.sub)}</p>
            <div className="l3-hero-actions">
              <a href={createHref} className="l3-btn-fill mag">{authed ? t.hero.ctaPrimaryAuthed : t.hero.ctaPrimary} <IconArrow /></a>
              <a href="#how" className="l3-btn-text"><span className="l3-btn-circle"><IconSmallArrow /></span>{t.hero.ctaSecondary}</a>
            </div>
            <div className="l3-hero-stats">
              <div><div className="l3-stat-n">{stats ? fmtN(stats.lotteries) : '—'}</div><div className="l3-stat-l">{t.hero.statLotteries}</div></div>
              <div><div className="l3-stat-n">{stats ? fmtMoney(stats.volume) : '—'}</div><div className="l3-stat-l">{t.hero.statVolume}</div></div>
              <div><div className="l3-stat-n">{stats ? fmtMoney(stats.prizesPaid) : '—'}</div><div className="l3-stat-l">{t.hero.statPrizes}</div></div>
            </div>
          </div>

          {/* floating glass badges near the globe — the network roadmap:
              TRON live today, Solana next, Polygon right after */}
          <div className="l3-badge l3-badge-1">
            <span className="l3-badge-ico"><img src="/icons/tron.png" alt="" width={22} height={22} /></span>
            <span><strong>{t.hero.badge1Title}</strong><small>{t.hero.badge1Sub}</small></span>
            <span className="l3-badge-tag live">{t.networks.live}</span>
          </div>
          <div className="l3-badge l3-badge-2">
            <span className="l3-badge-ico"><img src="/icons/sol.png" alt="" width={22} height={22} /></span>
            <span><strong>{t.hero.badge2Title}</strong><small>{t.hero.badge2Sub}</small></span>
            <span className="l3-badge-tag">{t.networks.soon}</span>
          </div>
          <div className="l3-badge l3-badge-3">
            <span className="l3-badge-ico"><img src="/icons/pol.png" alt="" width={22} height={22} /></span>
            <span><strong>{t.hero.badge3Title}</strong><small>{t.hero.badge3Sub}</small></span>
            <span className="l3-badge-tag">{t.networks.soon}</span>
          </div>
        </section>

        {/* ── MARQUEE ── */}
        <div className="l3-marquee" aria-hidden="true">
          <div className="l3-marquee-inner">
            {marqueeItems.map((item, i) => <span key={i} className="l3-marquee-item">{item}</span>)}
          </div>
        </div>

        {/* ── HOW IT WORKS ── */}
        <section className="l3-sec" id="how" data-globe="side">
          <div className="l3-wrap l3-shade">
            <div className="l3-sec-head">
              <div>
                <div className="l3-eyebrow rv"><span className="l3-dot" />{t.how.eyebrow}</div>
                <h2 className="rv d1">{renderRich(t.how.heading)}</h2>
              </div>
              <p className="l3-intro rv d2">{t.how.intro}</p>
            </div>
            <HowFlow copy={t.how} reduced={reduced} />
          </div>
        </section>

        {/* ── FEATURES ── */}
        <section className="l3-sec" id="features">
          <div className="l3-wrap l3-shade">
            <div className="l3-eyebrow rv"><span className="l3-dot" />{t.features.eyebrow}</div>
            <h2 className="rv d1">{renderRich(t.features.heading)}</h2>
            <div className="l3-grid3">
              {t.features.cards.map((c, i) => (
                <div key={i} className={`l3-card rv d${(i % 3) + 1}`}>
                  <div className="l3-card-ico">{featureIcons[i]}</div>
                  <h3>{c.title}</h3>
                  <p>{c.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── LIVE NUMBERS ── */}
        <section className="l3-sec" id="numbers" data-globe="dock">
          <div className="l3-wrap l3-shade">
            <div className="l3-eyebrow l3-eyebrow-center rv"><span className="l3-dot live" />{t.numbers.eyebrow}</div>
            <div className="l3-numbers">
              <div className="rv"><div className="l3-num"><span className="cnt" data-t={stats?.creators ?? 0}>0</span></div><div className="l3-num-l">{t.numbers.creators}</div></div>
              <div className="rv d1"><div className="l3-num"><span className="cnt" data-t={stats?.tickets ?? 0}>0</span></div><div className="l3-num-l">{t.numbers.tickets}</div></div>
              <div className="rv d2"><div className="l3-num"><span className="cnt" data-t={stats?.winners ?? 0}>0</span></div><div className="l3-num-l">{t.numbers.winners}</div></div>
              <div className="rv d3"><div className="l3-num">$<span className="cnt" data-t={stats?.prizesPaid ?? 0}>0</span></div><div className="l3-num-l">{t.numbers.prizes}</div></div>
            </div>
          </div>
        </section>

        {/* ── WHY MY CLOVER ── */}
        <section className="l3-sec">
          <div className="l3-wrap l3-shade">
            <div className="l3-eyebrow rv"><span className="l3-dot" />{t.why.eyebrow}</div>
            <h2 className="rv d1">{renderRich(t.why.heading)}</h2>
            <div className="l3-grid3">
              {t.why.cards.map((c, i) => (
                <div key={i} className={`l3-card l3-card-why rv d${i + 1}`}>
                  <div className="l3-card-ico gold">{whyIcons[i]}</div>
                  <h3>{c.title}</h3>
                  <p>{c.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── NETWORKS — multi-chain belt (n8n-style looping rows) ── */}
        <section className="l3-sec" id="networks">
          <div className="l3-wrap l3-shade">
            <div className="l3-eyebrow l3-eyebrow-center rv"><span className="l3-dot live" />{t.networks.eyebrow}</div>
            <h2 className="l3-center rv d1">{renderRich(t.networks.heading)}</h2>
            <p className="l3-networks-intro rv d2">{t.networks.intro}</p>
          </div>
          <div className="l3-chainbelt rv d2">
            <div className="l3-chainrow">
              <div className="l3-chainrow-inner">
                {[...CHAINS, ...CHAINS, ...CHAINS, ...CHAINS].map((c, i) => (
                  <div key={i} className={`l3-chain${c.live ? ' is-live' : ''}`}>
                    <img src={c.icon} alt="" width={28} height={28} />
                    <span className="l3-chain-name">{c.name}</span>
                    <span className={`l3-chain-tag${c.live ? ' live' : ''}`}>{c.live ? t.networks.live : t.networks.soon}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="l3-chainrow l3-chainrow-rev">
              <div className="l3-chainrow-inner">
                {[...CHAINS, ...CHAINS, ...CHAINS, ...CHAINS].reverse().map((c, i) => (
                  <div key={i} className={`l3-chain${c.live ? ' is-live' : ''}`}>
                    <img src={c.icon} alt="" width={28} height={28} />
                    <span className="l3-chain-name">{c.name}</span>
                    <span className={`l3-chain-tag${c.live ? ' live' : ''}`}>{c.live ? t.networks.live : t.networks.soon}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── MOBILE APP ── */}
        <section className="l3-sec" id="app" data-globe="app">
          <div className="l3-wrap">
            <div className="l3-app rv">
              <div className="l3-app-copy">
                <div className="l3-eyebrow"><span className="l3-dot" />{t.app.eyebrow}</div>
                <h2>{renderRich(t.app.heading)}</h2>
                <p>{t.app.body}</p>
                <ul className="l3-checklist">
                  {t.app.checklist.map((c, i) => <li key={i}><span className="l3-check"><IconCheck /></span>{c}</li>)}
                </ul>
                <div className="l3-stores">
                  <span className="l3-store" aria-disabled="true" aria-label={t.app.appStoreAria}>
                    <span className="l3-store-ico"><AppleLogo /></span>
                    <span className="l3-store-t"><small>{t.app.appStoreSmall}</small><strong>{t.app.appStoreName}</strong></span>
                    <span className="l3-soon">{t.app.soon}</span>
                  </span>
                  <span className="l3-store" aria-disabled="true" aria-label={t.app.googleAria}>
                    <span className="l3-store-ico"><GooglePlayLogo /></span>
                    <span className="l3-store-t"><small>{t.app.googleSmall}</small><strong>{t.app.googleName}</strong></span>
                    <span className="l3-soon">{t.app.soon}</span>
                  </span>
                </div>
                <p className="l3-app-note">{t.app.note}</p>
              </div>
              <div className="l3-app-visual" aria-hidden="true">
                <div className="l3-phones">
                  {/* ?v=2 busts the Cloudflare edge cache after the lossless re-encode (the CF API token
                      lacks Cache-Purge, so the old ~730 KB copies would otherwise persist for the 7-day TTL). */}
                  <img src="/images/app_mob_2.png?v=2" alt="" className="l3-phone l3-phone-back" width={640} height={1305} loading="lazy" decoding="async" />
                  <img src="/images/app_mob_1.png?v=2" alt="" className="l3-phone l3-phone-front" width={640} height={1305} loading="lazy" decoding="async" />
                  <div className="l3-chip l3-chip-1"><img src="/icons/tron.png" alt="" width={17} height={17} loading="lazy" /> <span className="mono">+50 TRX</span></div>
                  <div className="l3-chip l3-chip-2">🍀 {t.app.chipWon}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── FINAL CTA ── */}
        <section className="l3-sec l3-cta" data-globe="cta">
          <div className="l3-wrap l3-shade-strong">
            <h2 className="rv">{renderRich(t.cta.heading)}</h2>
            <p className="rv d1">{t.cta.body}</p>
            <div className="rv d2">
              <a href={createHref} className="l3-btn-gold mag">{authed ? t.cta.buttonAuthed : t.cta.buttonGuest} <IconArrow /></a>
            </div>
          </div>
        </section>
      </main>

      {/* ── FOOTER ── */}
      <footer className="l3-footer">
        <a href={`${lp}/`} className="l3-logo">
          <img src="/logo-green.png" alt="" width={26} height={26} />
          <span>MY CLOVER</span>
        </a>
        <ul>
          <li><a href={`${lp}/browse`}>{t.footer.browse}</a></li>
          <li><a href="#features">{t.footer.features}</a></li>
          <li><a href={`${lp}/how-it-works`}>{t.footer.howItWorks}</a></li>
          <li><a href="#numbers">{t.footer.stats}</a></li>
          <li><a href={`${lp}/verify`}>{t.footer.verify}</a></li>
          <li><a href={`${lp}/become-creator`}>{t.footer.becomeCreator}</a></li>
          <li><a href="#app">{t.footer.getApp}</a></li>
          <li><a href={`${lp}/terms`}>{t.footer.terms}</a></li>
          <li><a href={`${lp}/privacy`}>{t.footer.privacy}</a></li>
        </ul>
        <p className="l3-copy mono">{t.footer.copy}</p>
      </footer>
    </div>
  )
}
