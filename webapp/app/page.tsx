'use client'

import { useEffect, useState } from 'react'
import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import { createClient } from '@/lib/supabase/client'
import LottieIcon from '@/components/LottieIcon'
import './landing.css'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-cormorant',
  display: 'swap',
})

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-dmsans',
  display: 'swap',
})

// ─── SVG icons ───────────────────────────────────────────
const svgProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

function IconPlus() {
  return <svg viewBox="0 0 24 24" {...svgProps}><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 8v8M8 12h8"/></svg>
}
function IconShare() {
  return <svg viewBox="0 0 24 24" {...svgProps}><path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
}
function IconTrophy() {
  return <svg viewBox="0 0 24 24" {...svgProps}><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89L17 22l-5-3-5 3 1.523-9.11"/></svg>
}
function IconShield() {
  return <svg viewBox="0 0 24 24" {...svgProps}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
}
function IconGrid() {
  return <svg viewBox="0 0 24 24" {...svgProps}><rect x="2" y="2" width="9" height="9" rx="2"/><rect x="13" y="2" width="9" height="9" rx="2"/><rect x="2" y="13" width="9" height="9" rx="2"/><rect x="13" y="13" width="9" height="9" rx="2"/></svg>
}
function IconWallet() {
  return <svg viewBox="0 0 24 24" {...svgProps}><path d="M3 7a2 2 0 012-2h12a2 2 0 012 2v0H5a2 2 0 00-2 2v6a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2"/><circle cx="16" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>
}
function IconDollar() {
  return <svg viewBox="0 0 24 24" {...svgProps}><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/></svg>
}
function IconUsers() {
  return <svg viewBox="0 0 24 24" {...svgProps}><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/></svg>
}
function IconClock() {
  return <svg viewBox="0 0 24 24" {...svgProps}><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
}
function IconCheck() {
  return <svg viewBox="0 0 24 24" {...svgProps}><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
}
function IconArrow() {
  return <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M2 7.5h11M9 3l4 4.5-4 4.5"/></svg>
}
function IconSmallArrow() {
  return <svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M1.5 6.5h10M7 2l4.5 4.5L7 11"/></svg>
}

// ─── store badge logos (monochrome, sit on dark glass badges) ──
function AppleLogo() {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"/></svg>
}
function GooglePlayLogo() {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.609 1.814L13.792 12 3.61 22.186a.996.996 0 0 1-.61-.92V2.734a1 1 0 0 1 .609-.92zm10.89 10.893l2.302 2.302-10.937 6.333 8.635-8.635zm3.199-3.198l2.807 1.626a1 1 0 0 1 0 1.73l-2.808 1.626L15.39 12l2.308-2.491zM5.864 2.658L16.802 8.99l-2.303 2.303-8.635-8.635z"/></svg>
}

// ─── MARQUEE ITEMS ────────────────────────────────────────
const marqueeItems = ['User-Hosted','Crypto-Native','Instant Payouts','Dedicated Wallet','Fully On-Chain','USDT · TRC-20','No Bank Needed','Provably Fair','Transparent by Design','Earn Anywhere']

// ─── LIVE STATS ───────────────────────────────────────────
interface Stats { creators: number; lotteries: number; tickets: number; winners: number; prizesPaid: number; volume: number }
const fmtN = (n: number) => n.toLocaleString()
const fmtMoney = (n: number) => n >= 1000 ? `$${(n / 1000).toFixed(1)}K` : `$${n}`

// count up to the element's current data-t (read at call time, so it works with live values)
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

// ─── MAIN COMPONENT ──────────────────────────────────────
export default function Home() {
  const [authed, setAuthed] = useState(false)
  const [stats, setStats] = useState<Stats | null>(null)

  useEffect(() => {
    let active = true
    createClient().auth.getUser().then(({ data }) => { if (active) setAuthed(!!data.user) }).catch(() => {})
    return () => { active = false }
  }, [])

  // real, live network numbers — straight from the chain via /api/stats
  useEffect(() => {
    let active = true
    fetch('/api/stats').then(r => r.json()).then(d => { if (active) setStats(d) }).catch(() => {})
    return () => { active = false }
  }, [])

  // auth-aware nav/CTA targets
  const accountLink = authed ? { href: '/dashboard', label: 'Dashboard' } : { href: '/login', label: 'Sign In' }
  const createHref = authed ? '/create' : '/register'

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    // Nav scroll shadow
    const nav = document.getElementById('lp-nav')
    const onScroll = () => nav?.classList.toggle('scrolled', window.scrollY > 40)
    window.addEventListener('scroll', onScroll, { passive: true })

    // Reveal on scroll
    const ro = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('on') })
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' })
    document.querySelectorAll('.lp .reveal').forEach(el => ro.observe(el))

    // Animated counters — fire when scrolled into view, reading the live data-t at that
    // moment. Stop watching only once a real (non-zero) value has been shown, so a counter
    // that scrolls in before /api/stats resolves still animates once the numbers arrive.
    const co = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return
        const el = e.target as HTMLElement
        animateCounter(el)
        if (Number(el.getAttribute('data-t') || '0') > 0) co.unobserve(el)
      })
    }, { threshold: 0.4 })
    document.querySelectorAll<HTMLElement>('.lp .cnt').forEach(el => co.observe(el))

    // Mouse parallax (hero visual + aurora) + magnetic buttons
    const magCleanups: Array<() => void> = []
    let onMove: ((e: MouseEvent) => void) | null = null

    if (!reduce) {
      const layers = Array.from(document.querySelectorAll<HTMLElement>('.lp [data-par]'))
      let raf = 0
      let tx = 0, ty = 0
      onMove = (e: MouseEvent) => {
        tx = (e.clientX / window.innerWidth - 0.5)
        ty = (e.clientY / window.innerHeight - 0.5)
        if (!raf) raf = requestAnimationFrame(() => {
          layers.forEach(l => {
            const s = parseFloat(l.dataset.par || '1')
            l.style.transform = `translate3d(${tx * s * -26}px, ${ty * s * -26}px, 0)`
          })
          raf = 0
        })
      }
      window.addEventListener('mousemove', onMove, { passive: true })

      document.querySelectorAll<HTMLElement>('.lp .lp-mag').forEach(el => {
        const move = (e: MouseEvent) => {
          const r = el.getBoundingClientRect()
          const x = e.clientX - r.left - r.width / 2
          const y = e.clientY - r.top - r.height / 2
          el.style.transform = `translate(${x * 0.28}px, ${y * 0.45}px)`
        }
        const leave = () => { el.style.transform = '' }
        el.addEventListener('mousemove', move)
        el.addEventListener('mouseleave', leave)
        magCleanups.push(() => { el.removeEventListener('mousemove', move); el.removeEventListener('mouseleave', leave) })
      })
    }

    return () => {
      window.removeEventListener('scroll', onScroll)
      if (onMove) window.removeEventListener('mousemove', onMove)
      magCleanups.forEach(fn => fn())
      ro.disconnect()
      co.disconnect()
    }
  }, [])

  // when the live numbers arrive, animate any counter that's already on-screen
  // (the scroll observer above covers the ones still below the fold)
  useEffect(() => {
    if (!stats) return
    document.querySelectorAll<HTMLElement>('.lp .cnt').forEach(el => {
      const r = el.getBoundingClientRect()
      const target = Number(el.getAttribute('data-t') || '0')
      if (target > 0 && el.textContent === '0' && r.top < window.innerHeight && r.bottom > 0) {
        animateCounter(el)
      }
    })
  }, [stats])

  return (
    <div className={`lp ${cormorant.variable} ${dmSans.variable}`}>

      {/* ── AURORA BACKGROUND ── */}
      <div className="lp-aurora" aria-hidden="true">
        <span className="lp-blob lp-blob-1"></span>
        <span className="lp-blob lp-blob-2"></span>
        <span className="lp-blob lp-blob-3"></span>
      </div>
      <div className="lp-grain" aria-hidden="true"></div>

      {/* ── NAV ── */}
      <nav id="lp-nav">
        <a href="/" className="lp-logo">
          <img src="/logo-black.png" alt="" className="lp-logo-img" width={34} height={34} />
          <span className="lp-logo-name">MY CLOVER</span>
        </a>
        <ul className="lp-nav-links">
          <li><a href="#how">How It Works</a></li>
          <li><a href="#features">Features</a></li>
          <li><a href="#numbers">Stats</a></li>
          <li><a href={accountLink.href}>{accountLink.label}</a></li>
          <li><a href={createHref} className="lp-nav-btn lp-mag">Get Started</a></li>
        </ul>
      </nav>

      {/* ── HERO ── */}
      <section className="lp-hero">
        <div className="lp-hero-copy">
          <div className="lp-eyebrow">
            <span className="lp-eyebrow-dot"></span>
            The first user-hosted crypto lottery
          </div>
          <h1>
            <span className="lp-line"><span>Host</span></span>
            <span className="lp-line"><em>Lotteries.</em></span>
            <span className="lp-line"><span>Build Fortune.</span></span>
          </h1>
          <p className="lp-hero-sub">
            MY CLOVER is the first platform where <strong>you</strong> host the lottery — not us.
            Launch your own crypto lottery in minutes, give it a dedicated on-chain wallet, and let
            anyone join with USDT. Deposits and prizes settle <strong>instantly</strong> on the
            blockchain — no bank, no middleman, just verifiable transparency.
          </p>
          <div className="lp-hero-actions">
            <a href={createHref} className="lp-btn-fill lp-mag">
              {authed ? 'Create a Lottery' : 'Start for Free'} <IconArrow />
            </a>
            <a href="#how" className="lp-btn-text">
              <span className="lp-btn-circle"><IconSmallArrow /></span>
              How it works
            </a>
          </div>
          <div className="lp-hero-stats">
            <div>
              <div className="lp-stat-n">{stats ? fmtN(stats.lotteries) : '—'}</div>
              <div className="lp-stat-l">Lotteries Launched</div>
            </div>
            <div>
              <div className="lp-stat-n">{stats ? fmtMoney(stats.volume) : '—'}</div>
              <div className="lp-stat-l">USDT Volume</div>
            </div>
            <div>
              <div className="lp-stat-n">{stats ? fmtMoney(stats.prizesPaid) : '—'}</div>
              <div className="lp-stat-l">Prizes Paid</div>
            </div>
          </div>
        </div>

        <div className="lp-hero-visual">
          <div className="lp-parallax" data-par="1">
            <div className="lp-clover-wrap">
              <div className="lp-clover-halo"></div>
              <div className="lp-clover-ring"></div>
              <div className="lp-clover-ring2"></div>

              {/* on-chain orbit — USDT & TRON tokens circling the platform */}
              <div className="lp-orbit lp-orbit-a">
                <span className="lp-orbit-coin"><img src="/icons/usdt.png" alt="USDT" /></span>
              </div>
              <div className="lp-orbit lp-orbit-b">
                <span className="lp-orbit-coin"><img src="/icons/tron.png" alt="TRON" /></span>
              </div>

              {/* pulsing network nodes */}
              <span className="lp-node lp-node-1" aria-hidden></span>
              <span className="lp-node lp-node-2" aria-hidden></span>
              <span className="lp-node lp-node-3" aria-hidden></span>

              <img src="/logo-green.png" alt="" className="lp-clover-svg" />

              <div className="lp-fb lp-fb-1">
                <div className="lp-fb-icon"><img src="/icons/usdt.png" alt="" /></div>
                <div className="lp-fb-t">
                  <strong>Instant USDT</strong>
                  <small>TRC-20 · Paid in seconds</small>
                </div>
              </div>
              <div className="lp-fb lp-fb-2">
                <div className="lp-fb-icon"><img src="/icons/tron.png" alt="" /></div>
                <div className="lp-fb-t">
                  <strong>Built on TRON</strong>
                  <small>Every draw on-chain</small>
                </div>
              </div>
              <div className="lp-fb lp-fb-3">
                <div className="lp-fb-icon lp-fb-ico-lottie"><LottieIcon src="/lottie/king.json" style={{ width: 30, height: 30 }} /></div>
                <div className="lp-fb-t">
                  <strong>You&apos;re the Host</strong>
                  <small>No bank needed</small>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── MARQUEE ── */}
      <div className="lp-marquee">
        <div className="lp-marquee-inner">
          {[...marqueeItems, ...marqueeItems].map((item, i) => (
            <span key={i} className="lp-marquee-item">{item}</span>
          ))}
        </div>
      </div>

      {/* ── HOW IT WORKS ── */}
      <section className="lp-how" id="how">
        <div className="lp-wrap">
          <div className="lp-how-head">
            <div>
              <div className="lp-tag reveal">How It Works</div>
              <h2 className="reveal d1">Three steps to<br/>your <em>own lottery</em></h2>
            </div>
            <p className="reveal d2">
              No code. No bank. No middleman. Launch a lottery in minutes, share your link,
              and let the blockchain handle the rest — fairly, transparently, and instantly.
            </p>
          </div>
          <div className="lp-steps">
            <div className="lp-step reveal">
              <div className="lp-step-n">01</div>
              <div className="lp-step-ico"><IconPlus /></div>
              <h3>Create Your Lottery</h3>
              <p>Set your ticket price, prizes, and draw time. The moment you publish, your lottery gets its own dedicated wallet on the TRON blockchain.</p>
            </div>
            <div className="lp-step reveal d1">
              <div className="lp-step-n">02</div>
              <div className="lp-step-ico"><IconShare /></div>
              <h3>Share &amp; Sell Tickets</h3>
              <p>Drop your link anywhere. Anyone can join with USDT, settled on-chain in seconds. Watch entries and the prize pool climb in real time.</p>
            </div>
            <div className="lp-step reveal d2">
              <div className="lp-step-n">03</div>
              <div className="lp-step-ico"><IconTrophy /></div>
              <h3>Draw &amp; Pay Instantly</h3>
              <p>At draw time a verifiable on-chain algorithm picks the winners — and pays them in USDT the same second. No delays, no disputes, no bank.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ── FEATURES ── */}
      <section className="lp-features" id="features">
        <div className="lp-wrap">
          <div className="lp-tag reveal">Platform Features</div>
          <h2 className="reveal d1">Everything you need to run<br/>a lottery <em>of your own</em></h2>
          <div className="lp-fgrid">
            {[
              { icon: <IconUsers />, title: 'You Host, We Secure', body: 'The first platform that hands the lottery to its people. You create it, you run it, you earn from it — we just keep the blockchain rails fair and safe.' },
              { icon: <IconShield />, title: 'Provably Fair Draws', body: 'Every winner is chosen by cryptographic randomness anchored to the TRON blockchain. Zero manipulation — auditable by anyone, forever.' },
              { icon: <IconDollar />, title: 'Instant USDT, In & Out', body: 'Deposits and prize payouts settle directly on-chain in USDT (TRC-20), in seconds. No banks, no conversions, no waiting around.' },
              { icon: <IconWallet />, title: 'Dedicated On-Chain Wallet', body: 'Every lottery gets its own TRON wallet the instant it’s created. Funds stay isolated, traceable, and fully on-chain — never pooled, never hidden.' },
              { icon: <IconClock />, title: 'Live & Transparent', body: 'Tickets, participants, and prize pools update in real time and are tokenized on-chain. Anyone can verify every number, any time.' },
              { icon: <IconCheck />, title: 'Free to Start, Pro to Scale', body: 'Host up to 5 lotteries a month for free. Go Pro for 20 USDT/month and run unlimited — no bank account ever required.' },
            ].map((f, i) => (
              <div key={i} className={`lp-fcard reveal d${i % 3 + 1}`}>
                <div className="lp-fcard-ico">{f.icon}</div>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── NUMBERS (real, live) ── */}
      <section className="lp-numbers" id="numbers">
        <div className="lp-wrap">
          <div className="reveal" style={{ textAlign: 'center', marginBottom: '2.6rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '.55rem', fontSize: '.74rem', letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--lp-muted)', fontWeight: 600 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--lp-green-lite)', boxShadow: '0 0 0 4px rgba(116,186,149,0.22)', display: 'inline-block' }} />
            Real numbers — live from the blockchain
          </div>
          <div className="lp-ngrid">
            <div className="lp-nitem reveal">
              <div className="lp-nbig"><span className="cnt" data-t={stats?.creators ?? 0}>0</span></div>
              <div className="lp-nlabel">Creators</div>
            </div>
            <div className="lp-nitem reveal d1">
              <div className="lp-nbig"><span className="cnt" data-t={stats?.tickets ?? 0}>0</span></div>
              <div className="lp-nlabel">Tickets Sold</div>
            </div>
            <div className="lp-nitem reveal d2">
              <div className="lp-nbig"><span className="cnt" data-t={stats?.winners ?? 0}>0</span></div>
              <div className="lp-nlabel">Winners Paid</div>
            </div>
            <div className="lp-nitem reveal d3">
              <div className="lp-nbig">$<span className="cnt" data-t={stats?.prizesPaid ?? 0}>0</span></div>
              <div className="lp-nlabel">USDT in Prizes</div>
            </div>
          </div>
        </div>
      </section>

      {/* ── THE DIFFERENCE ── */}
      <section className="lp-features">
        <div className="lp-wrap">
          <div className="lp-tag reveal">Why MY CLOVER</div>
          <h2 className="reveal d1">A <em>first</em> of its kind</h2>
          <div className="lp-fgrid">
            <div className="lp-fcard reveal d1">
              <div className="lp-fcard-ico"><IconUsers /></div>
              <h3>The people host — not us</h3>
              <p>MY CLOVER is the first platform where the community runs the lotteries. You launch them, you set the rules, you keep the rewards. We never operate a single draw — we just secure the rails.</p>
            </div>
            <div className="lp-fcard reveal d2">
              <div className="lp-fcard-ico"><IconDollar /></div>
              <h3>Crypto-native, bank-free</h3>
              <p>The first lottery platform built entirely on crypto. Every deposit and payout settles instantly in USDT on the TRON blockchain. No bank account, no borders — anyone, anywhere can earn.</p>
            </div>
            <div className="lp-fcard reveal d3">
              <div className="lp-fcard-ico"><IconShield /></div>
              <h3>Transparent by default</h3>
              <p>Tickets, prize pools, and payouts are fully tokenized and verifiable on-chain. Nothing is pooled in the dark. Transparency isn&apos;t a promise here — it&apos;s written into every transaction.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ── DOWNLOAD / MOBILE APP ── */}
      <section className="lp-download" id="download">
        <div className="lp-wrap">
          <div className="lp-dl-panel reveal">
            <div className="lp-dl-glow" aria-hidden="true"></div>

            <div className="lp-dl-copy">
              <div className="lp-dl-eyebrow">
                <span className="lp-eyebrow-dot"></span>
                Mobile App · Coming Soon
              </div>
              <h2>Carry your luck<br /><em>in your pocket</em></h2>
              <p>
                The full MY CLOVER experience — host lotteries, buy tickets, and get paid in
                USDT — on iPhone and Android. Instant on-chain payouts, real-time draws and your
                own dedicated wallet, wherever you go.
              </p>
              <ul className="lp-dl-feats">
                <li><span className="lp-dl-check"><IconCheck /></span> Instant USDT, in &amp; out</li>
                <li><span className="lp-dl-check"><IconCheck /></span> Real-time draws &amp; alerts</li>
                <li><span className="lp-dl-check"><IconCheck /></span> Your wallet, fully on-chain</li>
              </ul>
              <div className="lp-dl-badges">
                <a href="#" className="lp-store lp-mag" aria-label="Download on the App Store — coming soon">
                  <span className="lp-store-ico"><AppleLogo /></span>
                  <span className="lp-store-t"><small>Download on the</small><strong>App Store</strong></span>
                  <span className="lp-store-soon">Soon</span>
                </a>
                <a href="#" className="lp-store lp-mag" aria-label="Get it on Google Play — coming soon">
                  <span className="lp-store-ico"><GooglePlayLogo /></span>
                  <span className="lp-store-t"><small>Get it on</small><strong>Google Play</strong></span>
                  <span className="lp-store-soon">Soon</span>
                </a>
              </div>
              <p className="lp-dl-note">iOS &amp; Android · launching soon — download links land right here.</p>
            </div>

            <div className="lp-dl-visual">
              <div className="lp-dl-phones">
                <img src="/images/iPhone-14-PRO-localhost%20(2).png" alt="" className="lp-dl-phone lp-dl-phone-back" />
                <img src="/images/iPhone-14-PRO-MAX-localhost.png" alt="MY CLOVER mobile app" className="lp-dl-phone lp-dl-phone-front" />
                <div className="lp-dl-chip lp-dl-chip-1"><img src="/icons/usdt.png" alt="" /> +50 USDT</div>
                <div className="lp-dl-chip lp-dl-chip-2"><LottieIcon src="/lottie/winners.json" loop style={{ width: 24, height: 24 }} /> You won!</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="lp-cta">
        <div className="lp-wrap">
          <div className="lp-cta-in">
            <div className="lp-cta-mark"><img src="/logo-green.png" alt="" width={70} height={70} /></div>
            <h2 className="reveal">Be one of the <em>first</em><br/>to host your own lottery</h2>
            <p className="reveal d1">
              MY CLOVER puts the lottery in your hands — fully on-chain, fully yours.
              Start free; no bank account and no blockchain expertise required.
            </p>
            <div className="lp-cta-row reveal d2">
              <a href={createHref} className="lp-btn-fill lp-mag" style={{ padding: '.95rem 2.4rem', fontSize: '.98rem' }}>
                {authed ? 'Create a Lottery' : 'Create Your First Lottery'}
              </a>
              <a href={accountLink.href} className="lp-btn-outline">{accountLink.label}</a>
            </div>
          </div>
        </div>
      </section>

      {/* ── FOOTER ── */}
      <footer>
        <a href="/" className="lp-footer-logo">
          <img src="/logo-black.png" alt="" className="lp-footer-mark" width={30} height={30} />
          <span className="lp-footer-logo-name">MY CLOVER</span>
        </a>
        <ul className="lp-footer-links">
          <li><a href="#features">Features</a></li>
          <li><a href="#how">How It Works</a></li>
          <li><a href="#numbers">Stats</a></li>
          <li><a href="#download">Get the App</a></li>
          <li><a href="#">Terms</a></li>
          <li><a href="#">Privacy</a></li>
        </ul>
        <p className="lp-footer-copy">© 2026 MY CLOVER · myclover.win</p>
      </footer>

    </div>
  )
}
