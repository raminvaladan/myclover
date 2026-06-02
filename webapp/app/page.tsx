'use client'

import { useEffect, useState } from 'react'
import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import { createClient } from '@/lib/supabase/client'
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

// ─── MARQUEE ITEMS ────────────────────────────────────────
const marqueeItems = ['Transparent','Blockchain-Powered','Fair Draw Algorithm','USDT Rewards','Create in Minutes','TRON Network','Referral Bonuses','Real-time Tickets','Creator Dashboard']

// ─── MAIN COMPONENT ──────────────────────────────────────
export default function Home() {
  const [authed, setAuthed] = useState(false)
  useEffect(() => {
    let active = true
    createClient().auth.getUser().then(({ data }) => { if (active) setAuthed(!!data.user) }).catch(() => {})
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

    // Animated counters
    function runCounter(el: Element) {
      const target = parseInt(el.getAttribute('data-t') || '0')
      const duration = 1800
      const start = performance.now()
      const tick = (now: number) => {
        const p = Math.min((now - start) / duration, 1)
        const eased = 1 - Math.pow(1 - p, 3)
        el.textContent = Math.floor(eased * target).toLocaleString()
        if (p < 1) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }
    const co = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) { runCounter(e.target); co.unobserve(e.target) } })
    }, { threshold: 0.6 })
    document.querySelectorAll('.lp .cnt').forEach(el => co.observe(el))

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
            Blockchain-Powered Lottery Platform
          </div>
          <h1>
            <span className="lp-line"><span>Host</span></span>
            <span className="lp-line"><em>Lotteries.</em></span>
            <span className="lp-line"><span>Build Fortune.</span></span>
          </h1>
          <p className="lp-hero-sub">
            Create, share, and run transparent lotteries on the TRON blockchain.
            Instant USDT prizes, cryptographically fair draws, and a community
            that grows with every ticket.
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
              <div className="lp-stat-n">12,450</div>
              <div className="lp-stat-l">Active Creators</div>
            </div>
            <div>
              <div className="lp-stat-n">3,200+</div>
              <div className="lp-stat-l">Lotteries Hosted</div>
            </div>
            <div>
              <div className="lp-stat-n">$980K</div>
              <div className="lp-stat-l">Prizes Paid</div>
            </div>
          </div>
        </div>

        <div className="lp-hero-visual">
          <div className="lp-parallax" data-par="1">
            <div className="lp-clover-wrap">
              <div className="lp-clover-halo"></div>
              <div className="lp-clover-ring"></div>
              <img src="/logo-green.png" alt="" className="lp-clover-svg" />
              <div className="lp-fb lp-fb-1">
                <div className="lp-fb-icon lp-fi-gold">💎</div>
                <div className="lp-fb-t">
                  <strong>USDT Prizes</strong>
                  <small>TRC-20 · Instant payout</small>
                </div>
              </div>
              <div className="lp-fb lp-fb-2">
                <div className="lp-fb-icon lp-fi-green">🔗</div>
                <div className="lp-fb-t">
                  <strong>On-Chain Draw</strong>
                  <small>Fully verifiable</small>
                </div>
              </div>
              <div className="lp-fb lp-fb-3">
                <div className="lp-fb-icon lp-fi-green">✨</div>
                <div className="lp-fb-t">
                  <strong>Free to Start</strong>
                  <small>5 lotteries / month</small>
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
              <h2 className="reveal d1">Three steps to<br/>your <em>first lottery</em></h2>
            </div>
            <p className="reveal d2">
              No technical experience required. Create a lottery in minutes, share your link,
              and let the blockchain handle everything — fairly, transparently, and instantly.
            </p>
          </div>
          <div className="lp-steps">
            <div className="lp-step reveal">
              <div className="lp-step-n">01</div>
              <div className="lp-step-ico"><IconPlus /></div>
              <h3>Create Your Lottery</h3>
              <p>Set your ticket price, prize distribution, and draw date. Your lottery instantly gets a dedicated wallet address on the TRON blockchain.</p>
            </div>
            <div className="lp-step reveal d1">
              <div className="lp-step-n">02</div>
              <div className="lp-step-ico"><IconShare /></div>
              <h3>Share &amp; Sell Tickets</h3>
              <p>Post your lottery link anywhere. Participants buy tickets with USDT directly on-chain. Watch your ticket sales grow in real-time.</p>
            </div>
            <div className="lp-step reveal d2">
              <div className="lp-step-n">03</div>
              <div className="lp-step-ico"><IconTrophy /></div>
              <h3>Draw &amp; Reward</h3>
              <p>Our cryptographically secure algorithm selects winners on-chain at draw time. Prizes are automatically paid in USDT — no delays, no disputes.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ── FEATURES ── */}
      <section className="lp-features" id="features">
        <div className="lp-wrap">
          <div className="lp-tag reveal">Platform Features</div>
          <h2 className="reveal d1">Everything you need to run<br/>a <em>world-class</em> lottery</h2>
          <div className="lp-fgrid">
            {[
              { icon: <IconShield />, title: 'Provably Fair Draw', body: 'Every winner selected by cryptographic randomness anchored to the TRON blockchain. Zero manipulation. Fully auditable by anyone, forever.' },
              { icon: <IconGrid />, title: 'Creator Dashboard', body: 'A powerful yet simple interface for managing lotteries, tracking earnings, viewing participants, and accessing your full transaction history.' },
              { icon: <IconDollar />, title: 'USDT Instant Payouts', body: 'Prizes disbursed in USDT (TRC-20) directly to winners\' wallets. No banks. No conversion delays. Pure crypto simplicity at every step.' },
              { icon: <IconUsers />, title: 'Referral System', body: 'Participants earn bonus entries by referring friends. Bigger networks create bigger pools — and bigger prizes for everyone involved.' },
              { icon: <IconClock />, title: 'Real-time Ticket Sales', body: 'Watch your lottery fill up in real-time. Live counters, participant lists, and prize pool totals update as tickets are purchased on-chain.' },
              { icon: <IconCheck />, title: 'Pro Plan — Unlimited', body: 'Upgrade to Pro for just 20 USDT/month. Run unlimited lotteries, access priority support, and grow your creator community without boundaries.' },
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

      {/* ── NUMBERS ── */}
      <section className="lp-numbers" id="numbers">
        <div className="lp-wrap">
          <div className="lp-ngrid">
            <div className="lp-nitem reveal">
              <div className="lp-nbig"><span className="cnt" data-t="12450">0</span></div>
              <div className="lp-nlabel">Registered Creators</div>
            </div>
            <div className="lp-nitem reveal d1">
              <div className="lp-nbig"><span className="cnt" data-t="3200">0</span><span className="lp-nsuffix">+</span></div>
              <div className="lp-nlabel">Lotteries Hosted</div>
            </div>
            <div className="lp-nitem reveal d2">
              <div className="lp-nbig">$<span className="cnt" data-t="980">0</span><span className="lp-nsuffix">K</span></div>
              <div className="lp-nlabel">Total Prizes Paid</div>
            </div>
            <div className="lp-nitem reveal d3">
              <div className="lp-nbig"><span className="cnt" data-t="99">0</span><span className="lp-nsuffix">%</span></div>
              <div className="lp-nlabel">Draw Accuracy</div>
            </div>
          </div>
        </div>
      </section>

      {/* ── TESTIMONIALS ── */}
      <section className="lp-testi">
        <div className="lp-wrap">
          <div className="lp-tag reveal">What Creators Say</div>
          <h2 className="reveal d1">Communities built on <em>trust</em><br/>and transparency</h2>
          <div className="lp-tgrid">
            {[
              { quote: '"I ran my first lottery in under 10 minutes. The dashboard is elegant, the draw was instant, and my community loved every second of it."', name: 'Sara K.', role: 'Twitch Streamer · 24K Followers', initials: 'SK' },
              { quote: '"The blockchain verification is what sold me. My audience can verify every draw themselves. That level of transparency is unmatched."', name: 'Marcus R.', role: 'YouTube Creator · 180K Subscribers', initials: 'MR' },
              { quote: '"USDT payouts hit my wallet within seconds of the draw. No middlemen, no waiting, no friction. This is how crypto should work."', name: 'Aisha L.', role: 'Community Manager · 50K Members', initials: 'AL' },
            ].map((t, i) => (
              <div key={i} className={`lp-tcard reveal d${i + 1}`}>
                <div className="lp-stars">{'★★★★★'.split('').map((s, j) => <span key={j} className="lp-star">{s}</span>)}</div>
                <div className="lp-tcard-quote">{t.quote}</div>
                <div className="lp-tcard-author">
                  <div className="lp-tcard-av">{t.initials}</div>
                  <div>
                    <div className="lp-tcard-name">{t.name}</div>
                    <div className="lp-tcard-role">{t.role}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="lp-cta">
        <div className="lp-wrap">
          <div className="lp-cta-in">
            <div className="lp-cta-mark"><img src="/logo-green.png" alt="" width={70} height={70} /></div>
            <h2 className="reveal">Your <em>fortune</em><br/>starts with one lottery</h2>
            <p className="reveal d1">
              Join thousands of creators already building their communities on MY CLOVER.
              Start free — no credit card, no blockchain expertise required.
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
          <li><a href="#">Pricing</a></li>
          <li><a href="#">Terms</a></li>
          <li><a href="#">Privacy</a></li>
        </ul>
        <p className="lp-footer-copy">© 2026 MY CLOVER · myclover.win</p>
      </footer>

    </div>
  )
}
