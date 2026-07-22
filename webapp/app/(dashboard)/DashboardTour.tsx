'use client'

/**
 * Clover Guide — first-time dashboard onboarding tour.
 *
 * On a brand-new user's first /dashboard visit this walks them through:
 *   0. a warm welcome,
 *   1. a two-factor-auth step — a nudge to enable it, or a celebration if they
 *      already turned it on during /onboarding,
 *   2. (Phase 1, desktop only) a spotlight walkthrough of every sidebar menu
 *      section — the coach explains each item without navigating, so nothing
 *      remounts and the tour state is never lost,
 *   3. a short "you're all set" finish with confetti.
 *
 * The spotlight targets the sidebar's data-tour anchors, which live in the
 * persistent (dashboard) layout, so it never moves the user off the page. On
 * mobile the sidebar is display:none (a bottom nav takes over), so the menu
 * steps are skipped and mobile falls back to welcome → 2FA → done. Mobile menu
 * parity is Phase 2.
 *
 * Shown exactly once: gated on users.dashboard_tour_completed_at (NULL = unseen),
 * with a localStorage guard so it never re-flashes before the server write lands.
 * The completion write goes through the service-role /api/account/tour-complete
 * endpoint — there is no client UPDATE grant on that column.
 *
 * i18n: copy is inline en/fa for now (the two fully-shipped locales). Phase 3
 * migrates this to a next-intl `tour` namespace across all 22 messages/*.json.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import './dashboard-tour.css'

const LS_GUARD = 'myclover:dash-tour-done'

// SSR-safe layout effect (chosen once at module load, so it's not a conditional hook).
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

type MenuStep = { tour: string; title: string; body: string; hint?: string }

type Copy = {
  skip: string
  stepOf: (n: number, total: number) => string
  next: string
  back: string
  welcome: { eyebrow: string; title: string; body: string; start: string; skip: string }
  twofa: {
    eyebrow: string; title: string; body: string
    bullets: string[]; enable: string; later: string; note: string
  }
  secured: { eyebrow: string; title: string; body: string; cont: string }
  done: { eyebrow: string; title: string; body: string; explore: string }
  menu: MenuStep[]
}

const COPY: Record<'en' | 'fa', Copy> = {
  en: {
    skip: 'Close',
    stepOf: (n, total) => `Step ${n} of ${total} · Menu`,
    next: 'Next',
    back: 'Back',
    welcome: {
      eyebrow: 'Welcome',
      title: 'Welcome to MY CLOVER 🍀',
      body: "Let's take a quick minute to set up your account — starting with keeping it safe.",
      start: "Let's go",
      skip: 'Skip',
    },
    twofa: {
      eyebrow: 'Security first',
      title: 'Lock your vault before anything else',
      body: "Two-factor authentication means that even if someone learns your password, they can't get in without your phone.",
      bullets: [
        'Protects your balance and prizes from unauthorized access',
        'Just scan one code with an authenticator app',
        'You get 10 recovery codes in case you lose your phone',
      ],
      enable: 'Enable 2FA now',
      later: 'Maybe later',
      note: 'Not required — but strongly recommended.',
    },
    secured: {
      eyebrow: "You're covered",
      title: 'Your account is already secured ✓',
      body: "Two-factor authentication is on — nice. That's the most important step already done.",
      cont: 'Continue',
    },
    done: {
      eyebrow: 'All set',
      title: "You're ready 🍀",
      body: 'That’s it. You can reopen this guide anytime from your account settings.',
      explore: 'Explore my dashboard',
    },
    menu: [
      { tour: 'home', title: 'Overview', body: 'Your account at a glance — balance, tickets, and recent activity.' },
      { tour: 'create', title: 'Create a lottery', body: 'Launch a transparent, provably-fair lottery of your own.', hint: 'Hosting requires becoming a creator first.' },
      { tour: 'invite', title: 'Invite', body: 'Invite other creators with your personal link and grow your network.' },
      { tour: 'plans', title: 'Plans', body: 'Upgrade how many lotteries you can host at once.' },
      { tour: 'manage', title: 'My lotteries', body: "The lotteries you've created — sales, entrants, and draw time." },
      { tour: 'tickets', title: 'My tickets', body: "Every ticket you've bought, with its 16-digit code and receipt." },
      { tour: 'lotteries', title: 'Lotteries', body: 'Discover every active lottery and join in.' },
      { tour: 'wallet', title: 'Wallet', body: 'Deposit, withdraw, and see your TRX transaction history.' },
      { tour: 'account', title: 'Account', body: 'Profile, security (2FA), and device management all live here.', hint: 'Where you just set up 2FA.' },
      { tour: 'support', title: 'Support', body: 'Stuck? Open a ticket — our team is right here.' },
    ],
  },
  fa: {
    skip: 'بستن',
    stepOf: (n, total) => `قدم ${n} از ${total} · منو`,
    next: 'بعدی',
    back: 'قبلی',
    welcome: {
      eyebrow: 'خوش آمدی',
      title: 'به مای‌کلاور خوش اومدی 🍀',
      body: 'بذار یک دقیقه حسابت رو با هم آماده کنیم — از همه مهم‌تر، امن‌کردنش.',
      start: 'بزن بریم',
      skip: 'بعداً',
    },
    twofa: {
      eyebrow: 'اول امنیت',
      title: 'قبل از هر چیز، گاوصندوقت رو قفل کن',
      body: 'ورود دو‌مرحله‌ای یعنی حتی اگه کسی رمزت رو بدونه، بدون گوشیِ تو نمی‌تونه وارد بشه.',
      bullets: [
        'محافظت از موجودی و جایزه‌هات در برابر دسترسی غیرمجاز',
        'فقط با اسکن یک کد در اپِ Authenticator گوشیت',
        '۱۰ کد بازیابی می‌گیری که اگه گوشیت گم شد، قفل نشی',
      ],
      enable: 'همین حالا فعالش کن',
      later: 'بعداً یادم بنداز',
      note: 'اجباری نیست — ولی جدی توصیه‌اش می‌کنیم.',
    },
    secured: {
      eyebrow: 'حواسمون بهت هست',
      title: 'حسابت از قبل امنه ✓',
      body: 'ورود دو‌مرحله‌ای فعاله. عالیه — مهم‌ترین قدم انجام شده.',
      cont: 'ادامه',
    },
    done: {
      eyebrow: 'تمام!',
      title: 'آماده‌ای 🍀',
      body: 'همین! هر وقت خواستی از تنظیماتِ حساب دوباره این راهنما رو ببین.',
      explore: 'بریم سراغ داشبورد',
    },
    menu: [
      { tour: 'home', title: 'نمای کلی', body: 'خلاصه‌ی حساب: موجودی، بلیط‌ها و آخرین فعالیت‌هات یک‌جا.' },
      { tour: 'create', title: 'ساخت قرعه‌کشی', body: 'قرعه‌کشیِ شفاف و منصفانه‌ی خودت رو بساز و منتشر کن.', hint: 'برای میزبانی اول باید سازنده بشی.' },
      { tour: 'invite', title: 'دعوت', body: 'سازنده‌های دیگه رو با لینکِ اختصاصیت دعوت کن و شبکه‌ات رو بساز.' },
      { tour: 'plans', title: 'پکیج‌ها', body: 'سهمیه‌ی تعداد قرعه‌کشی‌هایی که می‌تونی هم‌زمان میزبانی کنی رو ارتقا بده.' },
      { tour: 'manage', title: 'قرعه‌کشی‌های من', body: 'قرعه‌کشی‌هایی که ساختی — وضعیتِ فروش، شرکت‌کننده‌ها و زمانِ قرعه.' },
      { tour: 'tickets', title: 'بلیط‌های من', body: 'همه‌ی بلیط‌هایی که خریدی، با کدِ ۱۶‌رقمی و رسید.' },
      { tour: 'lotteries', title: 'قرعه‌کشی‌ها', body: 'همه‌ی قرعه‌کشی‌های فعال رو کشف کن و توشون شرکت کن.' },
      { tour: 'wallet', title: 'کیف پول', body: 'واریز، برداشت و تاریخچه‌ی تراکنش‌های TRX.' },
      { tour: 'account', title: 'حساب کاربری', body: 'پروفایل، امنیت (۲FA) و مدیریتِ دستگاه‌ها همه اینجاست.', hint: 'همون‌جایی که ۲FA رو تنظیم کردی.' },
      { tour: 'support', title: 'پشتیبانی', body: 'هر وقت گیر کردی، تیکت بزن — تیمِ ما همین‌جاست.' },
    ],
  },
}

const CONFETTI = Array.from({ length: 26 }, (_, k) => ({
  left: 6 + ((k * 3.6) % 86),
  bg: ['#C79226', '#E8C578', '#1C3F2A', '#2E6B50', '#F6F4ED'][k % 5],
  dur: 2.4 + (k % 6) * 0.28,
  delay: (k % 9) * 0.06,
  rot: (k * 37) % 360,
}))

function CloverMascot({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="18" cy="18" r="9.5" fill="var(--accent)" />
      <circle cx="30" cy="18" r="9.5" fill="var(--accent-hover)" />
      <circle cx="18" cy="30" r="9.5" fill="var(--accent-hover)" />
      <circle cx="30" cy="30" r="9.5" fill="var(--accent)" />
      <path d="M24 30 C24 36 22 40 20 45" stroke="var(--gold)" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      <circle cx="20" cy="16" r="1.7" fill="#fff" />
      <circle cx="27" cy="16" r="1.7" fill="#fff" />
    </svg>
  )
}

function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
      <path d="M12 2l7 4v5c0 5-3.4 8.5-7 10-3.6-1.5-7-5-7-10V6l7-4z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  )
}

type CoachPos = { left: number; top: number; arrowTop: number; onRight: boolean }

export default function DashboardTour() {
  const pathname = usePathname()
  const locale = useLocale()
  const t = COPY[locale === 'fa' ? 'fa' : 'en']
  const dir = locale === 'fa' ? 'rtl' : 'ltr'

  const [phase, setPhase] = useState<'loading' | 'run' | 'off'>('loading')
  const [step, setStep] = useState(0)
  const [has2fa, setHas2fa] = useState(false)
  const done = useRef(false)

  // Menu steps only on desktop (the sidebar is display:none ≤900px). Fixed once.
  const isDesktop = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 901px)').matches,
    [],
  )
  const menu = t.menu
  // Flow: welcome(0) · twofa(1) · [menu 2..] · done(last)
  const menuCount = isDesktop ? menu.length : 0
  const doneStep = 2 + menuCount
  const totalSteps = doneStep + 1

  // Decide whether to run: first-time user, landing on the dashboard.
  useEffect(() => {
    let alive = true
    ;(async () => {
      if (pathname !== '/dashboard') { setPhase('off'); return }
      try { if (localStorage.getItem(LS_GUARD)) { setPhase('off'); return } } catch {}
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!alive) return
      if (!user) { setPhase('off'); return }
      const { data } = await supabase
        .from('users')
        .select('dashboard_tour_completed_at')
        .eq('id', user.id)
        .single()
      if (!alive) return
      if (data?.dashboard_tour_completed_at) { setPhase('off'); return }
      try {
        const { data: factors } = await supabase.auth.mfa.listFactors()
        if (alive && factors?.totp?.length) setHas2fa(true)
      } catch {}
      if (alive) setPhase('run')
    })()
    return () => { alive = false }
  }, [pathname])

  const markDone = useCallback(() => {
    if (done.current) return
    done.current = true
    try { localStorage.setItem(LS_GUARD, '1') } catch {}
    fetch('/api/account/tour-complete', { method: 'POST' }).catch(() => {})
  }, [])

  const complete = useCallback(() => { markDone(); setPhase('off') }, [markDone])

  const goEnable2fa = useCallback(() => {
    markDone()
    window.location.assign('/dashboard?tab=account#two-factor-auth')
  }, [markDone])

  const next = useCallback(() => setStep(s => Math.min(s + 1, doneStep)), [doneStep])
  const back = useCallback(() => setStep(s => Math.max(s - 1, 0)), [])

  // Esc closes the tour.
  useEffect(() => {
    if (phase !== 'run') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') complete()
      else if (e.key === 'ArrowRight') next()
      else if (e.key === 'ArrowLeft') back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, complete, next, back])

  const menuIndex = step >= 2 && step < doneStep ? step - 2 : -1
  const isMenuStep = menuIndex >= 0
  const activeMenu = isMenuStep ? menu[menuIndex] : null

  // ── spotlight + coach positioning (menu steps only) ──────────────────────────
  const [spot, setSpot] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [coachPos, setCoachPos] = useState<CoachPos | null>(null)
  const coachRef = useRef<HTMLDivElement>(null)

  useIsoLayoutEffect(() => {
    if (phase !== 'run') return
    if (!isMenuStep || !activeMenu) {
      document.body.classList.remove('clvt-touring')
      setSpot(null)
      setCoachPos(null)
      return
    }
    document.body.classList.add('clvt-touring') // force the hover-rail sidebar open (no transition)

    const layout = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${activeMenu.tour}"]`)
      if (!el) { setSpot(null); setCoachPos(null); return }
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) { setSpot(null); setCoachPos(null); return }
      const pad = 6
      const s = { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 }
      setSpot(s)

      const coach = coachRef.current
      const cw = coach?.offsetWidth ?? 322
      const ch = coach?.offsetHeight ?? 200
      const vw = window.innerWidth
      const vh = window.innerHeight
      let left = s.x + s.w + 18
      let onRight = true
      if (left + cw > vw - 12) { left = s.x - cw - 18; onRight = false }
      left = Math.max(12, Math.min(left, vw - cw - 12))
      let top = s.y + s.h / 2 - ch / 2
      top = Math.max(12, Math.min(top, vh - ch - 12))
      const arrowTop = Math.max(16, Math.min(ch - 16, s.y + s.h / 2 - top))
      setCoachPos({ left, top, arrowTop, onRight })
    }

    layout()
    // second pass once the coach has its real dimensions for this step's content
    const raf = requestAnimationFrame(layout)
    window.addEventListener('resize', layout)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', layout) }
  }, [phase, isMenuStep, activeMenu, menuIndex])

  // Cleanup the body class if we unmount mid-tour.
  useEffect(() => () => { document.body.classList.remove('clvt-touring') }, [])

  if (phase !== 'run' || typeof document === 'undefined') return null

  // ── centered cards (welcome / 2FA / done) ────────────────────────────────────
  const centeredCard = (): React.ReactNode => {
    if (step === 0) {
      return (
        <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
          <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
          <CloverMascot className="clvt-mascot" />
          <div className="clvt-eyebrow">{t.welcome.eyebrow}</div>
          <h2 className="clvt-title">{t.welcome.title}</h2>
          <p className="clvt-body">{t.welcome.body}</p>
          <div className="clvt-actions">
            <button className="clvt-btn clvt-btn-ghost" onClick={complete}>{t.welcome.skip}</button>
            <button className="clvt-btn clvt-btn-primary" onClick={next}>{t.welcome.start}</button>
          </div>
        </div>
      )
    }
    if (step === 1 && has2fa) {
      return (
        <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
          <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
          <div className="clvt-badge ok"><ShieldIcon /></div>
          <div className="clvt-eyebrow">{t.secured.eyebrow}</div>
          <h2 className="clvt-title">{t.secured.title}</h2>
          <p className="clvt-body">{t.secured.body}</p>
          <div className="clvt-actions">
            <button className="clvt-btn clvt-btn-primary" onClick={next}>{t.secured.cont}</button>
          </div>
        </div>
      )
    }
    if (step === 1) {
      return (
        <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
          <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
          <div className="clvt-badge">
            <ShieldIcon />
            <svg className="clvt-spark" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2l1.6 6.4L20 10l-6.4 1.6L12 18l-1.6-6.4L4 10l6.4-1.6z" />
            </svg>
          </div>
          <div className="clvt-eyebrow">{t.twofa.eyebrow}</div>
          <h2 className="clvt-title">{t.twofa.title}</h2>
          <p className="clvt-body">{t.twofa.body}</p>
          <ul className="clvt-bullets">
            {t.twofa.bullets.map((b, k) => (
              <li key={k}><span className="clvt-tick">✓</span><span>{b}</span></li>
            ))}
          </ul>
          <div className="clvt-actions">
            <button className="clvt-btn clvt-btn-ghost" onClick={next}>{t.twofa.later}</button>
            <button className="clvt-btn clvt-btn-primary" onClick={goEnable2fa}>{t.twofa.enable}</button>
          </div>
          <div className="clvt-note">{t.twofa.note}</div>
        </div>
      )
    }
    // done
    return (
      <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <CloverMascot className="clvt-mascot" />
        <div className="clvt-eyebrow">{t.done.eyebrow}</div>
        <h2 className="clvt-title">{t.done.title}</h2>
        <p className="clvt-body">{t.done.body}</p>
        <div className="clvt-actions">
          <button className="clvt-btn clvt-btn-primary" onClick={complete}>{t.done.explore}</button>
        </div>
      </div>
    )
  }

  // ── menu coach (spotlight walkthrough) ───────────────────────────────────────
  const menuCoach = (): React.ReactNode => {
    if (!activeMenu) return null
    return (
      <div
        className="clvt-coach"
        ref={coachRef}
        role="dialog"
        aria-live="polite"
        dir={dir}
        style={coachPos ? { left: coachPos.left, top: coachPos.top, visibility: 'visible' } : { visibility: 'hidden' }}
      >
        {coachPos && (
          <span
            className={`clvt-arrow ${coachPos.onRight ? 'left' : 'right'}`}
            style={{ top: coachPos.arrowTop }}
          />
        )}
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <div className="clvt-coach-in">
          <div className="clvt-coach-top">
            <CloverMascot className="clvt-mascot-sm" />
            <div className="clvt-coach-head">
              <div className="clvt-eyebrow">{t.stepOf(menuIndex + 1, menuCount)}</div>
              <h3 className="clvt-coach-title">{activeMenu.title}</h3>
            </div>
          </div>
          <p className="clvt-coach-body">{activeMenu.body}</p>
          {activeMenu.hint && <div className="clvt-hint">💡 {activeMenu.hint}</div>}
        </div>
        <div className="clvt-coach-foot">
          <div className="clvt-vine" aria-hidden="true">
            {menu.map((_, n) => (
              <span key={n} className={`clvt-leaf${n < menuIndex ? ' done' : ''}${n === menuIndex ? ' cur' : ''}`} />
            ))}
          </div>
          <button className="clvt-btn clvt-btn-ghost clvt-btn-sm" onClick={back}>{t.back}</button>
          <button className="clvt-btn clvt-btn-primary clvt-btn-sm" onClick={next}>{t.next}</button>
        </div>
      </div>
    )
  }

  return createPortal(
    <div className="clvt-root">
      {isMenuStep ? (
        <>
          <div className="clvt-blocker" />
          {spot && <div className="clvt-spot" style={{ left: spot.x, top: spot.y, width: spot.w, height: spot.h }} />}
          {menuCoach()}
        </>
      ) : (
        <>
          <div className="clvt-scrim" />
          {step === doneStep && (
            <div className="clvt-confetti" aria-hidden="true">
              {CONFETTI.map((p, k) => (
                <i key={k} style={{ left: `${p.left}%`, background: p.bg, animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s`, transform: `rotate(${p.rot}deg)` }} />
              ))}
            </div>
          )}
          {centeredCard()}
        </>
      )}
    </div>,
    document.body,
  )
}
