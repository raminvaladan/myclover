'use client'

/**
 * Clover Guide — first-time dashboard onboarding tour (Phase 0).
 *
 * On a brand-new user's first /dashboard visit this walks them through:
 *   0. a warm welcome,
 *   1. a two-factor-auth step — a nudge to enable it, or a celebration if they
 *      already turned it on during /onboarding,
 *   2. a short "you're all set" finish.
 *
 * Phase 1 will insert a spotlight walkthrough of every menu item between steps 1
 * and 2 (the .clvt-spot / .clvt-coach styles already ship in dashboard-tour.css).
 *
 * Shown exactly once: gated on users.dashboard_tour_completed_at (NULL = unseen),
 * with a localStorage guard so it never re-flashes before the server write lands.
 * The completion write goes through the service-role /api/account/tour-complete
 * endpoint — there is no client UPDATE grant on that column.
 *
 * i18n: copy is inline en/fa for now (the two fully-shipped locales). Phase 3
 * migrates this to a next-intl `tour` namespace across all 22 messages/*.json.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import './dashboard-tour.css'

const LS_GUARD = 'myclover:dash-tour-done'

type Copy = {
  skip: string
  welcome: { eyebrow: string; title: string; body: string; start: string; skip: string }
  twofa: {
    eyebrow: string; title: string; body: string
    bullets: string[]; enable: string; later: string; note: string
  }
  secured: { eyebrow: string; title: string; body: string; cont: string }
  done: { eyebrow: string; title: string; body: string; explore: string }
}

const COPY: Record<'en' | 'fa', Copy> = {
  en: {
    skip: 'Close',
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
  },
  fa: {
    skip: 'بستن',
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

export default function DashboardTour() {
  const pathname = usePathname()
  const locale = useLocale()
  const t = COPY[locale === 'fa' ? 'fa' : 'en']
  const dir = locale === 'fa' ? 'rtl' : 'ltr'

  const [phase, setPhase] = useState<'loading' | 'run' | 'off'>('loading')
  const [step, setStep] = useState(0) // 0 welcome · 1 twofa · 2 done
  const [has2fa, setHas2fa] = useState(false)
  const done = useRef(false)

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

  // Esc closes the tour.
  useEffect(() => {
    if (phase !== 'run') return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') complete() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, complete])

  if (phase !== 'run' || typeof document === 'undefined') return null

  const vine = (active: number) => (
    <div className="clvt-vine" aria-hidden="true">
      {[0, 1, 2].map(n => (
        <span key={n} className={`clvt-leaf${n < active ? ' done' : ''}${n === active ? ' cur' : ''}`} />
      ))}
    </div>
  )

  let card: React.ReactNode = null
  if (step === 0) {
    card = (
      <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <CloverMascot className="clvt-mascot" />
        <div className="clvt-eyebrow">{t.welcome.eyebrow}</div>
        <h2 className="clvt-title">{t.welcome.title}</h2>
        <p className="clvt-body">{t.welcome.body}</p>
        <div className="clvt-actions">
          <button className="clvt-btn clvt-btn-ghost" onClick={complete}>{t.welcome.skip}</button>
          <button className="clvt-btn clvt-btn-primary" onClick={() => setStep(1)}>{t.welcome.start}</button>
        </div>
        {vine(0)}
      </div>
    )
  } else if (step === 1 && has2fa) {
    card = (
      <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <div className="clvt-badge ok">
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
            <path d="M12 2l7 4v5c0 5-3.4 8.5-7 10-3.6-1.5-7-5-7-10V6l7-4z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
        </div>
        <div className="clvt-eyebrow">{t.secured.eyebrow}</div>
        <h2 className="clvt-title">{t.secured.title}</h2>
        <p className="clvt-body">{t.secured.body}</p>
        <div className="clvt-actions">
          <button className="clvt-btn clvt-btn-primary" onClick={() => setStep(2)}>{t.secured.cont}</button>
        </div>
        {vine(1)}
      </div>
    )
  } else if (step === 1) {
    card = (
      <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <div className="clvt-badge">
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2">
            <path d="M12 2l7 4v5c0 5-3.4 8.5-7 10-3.6-1.5-7-5-7-10V6l7-4z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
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
          <button className="clvt-btn clvt-btn-ghost" onClick={() => setStep(2)}>{t.twofa.later}</button>
          <button className="clvt-btn clvt-btn-primary" onClick={goEnable2fa}>{t.twofa.enable}</button>
        </div>
        <div className="clvt-note">{t.twofa.note}</div>
        {vine(1)}
      </div>
    )
  } else {
    card = (
      <div className="clvt-card" role="dialog" aria-modal="true" dir={dir}>
        <button className="clvt-skip" onClick={complete} aria-label={t.skip}>✕</button>
        <CloverMascot className="clvt-mascot" />
        <div className="clvt-eyebrow">{t.done.eyebrow}</div>
        <h2 className="clvt-title">{t.done.title}</h2>
        <p className="clvt-body">{t.done.body}</p>
        <div className="clvt-actions">
          <button className="clvt-btn clvt-btn-primary" onClick={complete}>{t.done.explore}</button>
        </div>
        {vine(2)}
      </div>
    )
  }

  return createPortal(
    <div className="clvt-root">
      <div className="clvt-scrim" />
      {step === 2 && (
        <div className="clvt-confetti" aria-hidden="true">
          {CONFETTI.map((p, k) => (
            <i key={k} style={{ left: `${p.left}%`, background: p.bg, animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s`, transform: `rotate(${p.rot}deg)` }} />
          ))}
        </div>
      )}
      {card}
    </div>,
    document.body,
  )
}
