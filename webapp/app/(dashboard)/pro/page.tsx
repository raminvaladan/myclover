'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'

interface SubStatus {
  plan: 'free' | 'pro'
  is_pro: boolean
  subscription: { expires_at: string; started_at: string } | null
  lottery_count_this_month: number
  lottery_limit: number | null
  can_create_lottery: boolean
  lotteries_remaining: number | null
}

const SERIF = 'var(--font-cormorant), "Cormorant Garamond", Georgia, serif'

// crisp marks for the plan feature lists
function Check({ color }: { color: string }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }} aria-hidden>
      <path d="M5 12.5l4.2 4.2L19 7" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
function Cross() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }} aria-hidden>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="#B9B2A4" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

// Feature/benefit/step copy is keyed; labels resolve via t() inside the component
// (see the `pro` namespace in messages/*.json).
const FREE_FEATURES = [
  { key: 'features.fiveMonth', ok: true },
  { key: 'features.allFeatures', ok: true },
  { key: 'features.wallet', ok: true },
  { key: 'features.unlimited', ok: false },
  { key: 'features.priority', ok: false },
]
const PRO_FEATURES = ['features.unlimited', 'features.allFeatures', 'features.wallet', 'features.extend', 'features.priority']
const BENEFITS = [
  { lottie: 'lottery_time.json', titleKey: 'benefits.unlimitedTitle', descKey: 'benefits.unlimitedDesc' },
  { lottie: 'rewards.json', titleKey: 'benefits.premiumTitle', descKey: 'benefits.premiumDesc' },
  { lottie: 'message.json', titleKey: 'benefits.supportTitle', descKey: 'benefits.supportDesc' },
  { lottie: 'calendar.json', titleKey: 'benefits.extendTitle', descKey: 'benefits.extendDesc' },
]
const STEPS = ['how.step1', 'how.step2', 'how.step3', 'how.step4']

export default function ProPage() {
  const router = useRouter()
  const t = useTranslations('pro')
  const locale = useLocale()
  const [status, setStatus] = useState<SubStatus | null>(null)
  const [now] = useState(() => Date.now()) // captured once at mount — keeps render pure
  const [loading, setLoading] = useState(true)
  const [purchasing, setPurchasing] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/subscription')
      .then(r => r.json())
      .then(d => {
        if (d.error === 'Unauthorized') { router.push('/login'); return }
        setStatus(d)
      })
      .catch(() => router.push('/login'))
      .finally(() => setLoading(false))
  }, [router])

  const handlePurchase = async () => {
    setPurchasing(true)
    setError('')
    try {
      const res = await fetch('/api/subscription', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || t('errors.purchaseFailed'))

      // Phase 3d: the Pro payment runs on the queue. The response is "processing" with a
      // reserved subscription id — the button keeps showing "Processing…" while we poll
      // until it activates (or is released on a payment failure).
      if (data?.status === 'processing' && data?.subscription_id) {
        await pollPurchaseStatus(data.subscription_id)
      } else if (data?.expires_at) {
        activate(data.expires_at) // back-compat: a fully-synchronous activation
        setPurchasing(false)
      } else {
        setPurchasing(false)
      }
    } catch (e: unknown) {
      setError((e as Error).message || t('errors.generic'))
      setPurchasing(false)
    }
  }

  // flip the UI to Pro once the worker confirms the on-chain payment
  const activate = (expiresAt: string) => {
    setSuccess(true)
    setStatus(prev => prev ? {
      ...prev,
      is_pro: true,
      plan: 'pro',
      subscription: { expires_at: expiresAt, started_at: new Date().toISOString() },
      can_create_lottery: true,
      lotteries_remaining: null,
      lottery_limit: null,
    } : prev)
  }

  // Poll the purchase status every 3s (≤90s): active → success, gone → failed, timeout →
  // stop the spinner (the worker may still finish; a reload reflects the final state).
  const pollPurchaseStatus = async (subscriptionId: string) => {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 3000))
      try {
        const r = await fetch(`/api/subscription/purchase-status/${subscriptionId}`)
        if (!r.ok) continue
        const s = await r.json()
        if (s.status === 'active') { activate(s.expires_at); setPurchasing(false); return }
        if (s.status === 'gone') { setError(t('errors.purchaseFailed')); setPurchasing(false); return }
      } catch { /* transient — keep polling */ }
    }
    setPurchasing(false)
  }

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString(locale === 'en' ? 'en-US' : locale, { year: 'numeric', month: 'long', day: 'numeric' })
  const daysLeft = (expires: string) => {
    const diff = new Date(expires).getTime() - now
    return Math.max(0, Math.ceil(diff / 86400000))
  }

  const isPro = !!status?.is_pro
  const limit = status?.lottery_limit ?? 5
  const used = status?.lottery_count_this_month ?? 0
  const remaining = status?.lotteries_remaining ?? Math.max(0, (limit || 5) - used)
  const usagePct = Math.min(100, Math.round((used / (limit || 5)) * 100))

  // fraction of the 30-day Pro cycle still remaining → gold bar fill
  const cyclePct = (() => {
    if (!status?.subscription) return 0
    const start = new Date(status.subscription.started_at).getTime()
    const end = new Date(status.subscription.expires_at).getTime()
    if (!end || end <= start) return 100
    const frac = (end - now) / (end - start)
    return Math.max(0, Math.min(1, frac)) * 100
  })()

  if (loading) return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <LottieIcon src="/lottie/loading.json" style={{ width: 72, height: 72 }} />
    </div>
  )

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', paddingBottom: 72 }}>

      {/* ── header ── */}
      <header className="sticky top-0 z-30 flex items-center gap-3 px-4 sm:px-6 py-3"
        style={{ background: 'rgba(246,244,237,0.82)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => router.back()} aria-label={t('back')}
          className="inline-flex items-center justify-center rounded-xl transition-opacity hover:opacity-75"
          style={{ width: 40, height: 40, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <span style={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.4rem', color: 'var(--accent)', letterSpacing: '.01em' }}>{t('title')}</span>
      </header>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-9">

        {/* ════════ HERO ════════ */}
        <section className="rounded-3xl p-7 sm:p-9 relative overflow-hidden"
          style={{ background: 'linear-gradient(135deg,#1C3F2A 0%,#22513A 55%,#2E6B50 100%)', boxShadow: '0 26px 64px -30px rgba(28,63,42,0.75)' }}>
          <div aria-hidden className="absolute pointer-events-none" style={{ top: 0, right: 0, width: 380, height: 380, background: 'radial-gradient(circle, rgba(232,197,120,0.24) 0%, transparent 68%)', transform: 'translate(30%,-36%)' }} />
          <div aria-hidden className="absolute pointer-events-none" style={{ bottom: 0, left: 0, width: 320, height: 320, background: 'radial-gradient(circle, rgba(116,186,149,0.18) 0%, transparent 70%)', transform: 'translate(-32%,40%)' }} />

          <div className="relative flex flex-col sm:flex-row sm:items-center gap-6">
            <div className="flex-shrink-0">
              <LottieIcon src="/lottie/king.json" style={{ width: 104, height: 104 }} />
            </div>

            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-semibold mb-1.5" style={{ color: 'rgba(232,197,120,0.92)', letterSpacing: '0.24em' }}>{t('hero.eyebrow')}</p>
              <h1 style={{ fontFamily: SERIF, fontWeight: 700, color: '#fff', fontSize: 'clamp(30px,5vw,46px)', lineHeight: 1.05, letterSpacing: '.01em' }}>
                {isPro ? t('hero.titlePro') : t('hero.titleFree')}
              </h1>
              <p className="mt-2 text-sm sm:text-[15px]" style={{ color: 'rgba(255,255,255,0.72)', maxWidth: 520, lineHeight: 1.6 }}>
                {isPro ? t('hero.subPro') : t('hero.subFree')}
              </p>

              {isPro ? (
                <div className="mt-5" style={{ maxWidth: 460 }}>
                  <div className="flex items-center gap-2.5 flex-wrap mb-2.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full"
                      style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', letterSpacing: '.06em' }}>
                      <span style={{ width: 6, height: 6, borderRadius: 999, background: '#1C3F2A', display: 'inline-block' }} /> {t('hero.active')}
                    </span>
                    <span className="text-[13px]" style={{ color: 'rgba(255,255,255,0.82)' }}>
                      {t.rich('hero.expires', { date: formatDate(status!.subscription!.expires_at), days: daysLeft(status!.subscription!.expires_at), b: (c) => <b style={{ color: '#E8C578' }}>{c}</b> })}
                    </span>
                  </div>
                  <div style={{ height: 8, borderRadius: 999, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${cyclePct}%`, borderRadius: 999, background: 'linear-gradient(90deg,#C79226,#E8C578)', transition: 'width .6s ease' }} />
                  </div>
                </div>
              ) : (
                <div className="mt-5" style={{ maxWidth: 460 }}>
                  <div className="flex items-center justify-between mb-2 text-[13px]">
                    <span style={{ color: 'rgba(255,255,255,0.82)' }}>{t.rich('hero.usedOfFree', { used, limit: limit || 5, b: (c) => <b style={{ color: '#fff' }}>{c}</b> })}</span>
                    <span style={{ color: remaining > 0 ? '#E8C578' : '#ffc2b8', fontWeight: 600 }}>{t('hero.leftThisMonth', { remaining })}</span>
                  </div>
                  <div style={{ height: 8, borderRadius: 999, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${usagePct}%`, borderRadius: 999, background: remaining > 0 ? 'linear-gradient(90deg,#74BA95,#E8C578)' : 'linear-gradient(90deg,#C0492F,#E8896F)', transition: 'width .6s ease' }} />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ════════ PLANS ════════ */}
        <section>
          <div className="mb-4">
            <h2 style={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.7rem', color: 'var(--text-primary)' }}>{t('plans.heading')}</h2>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('plans.subheading')}</p>
          </div>

          <div className="grid md:grid-cols-2 gap-5 items-stretch">
            {/* FREE */}
            <div className="rounded-2xl p-6 flex flex-col" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-bold" style={{ color: 'var(--text-secondary)', letterSpacing: '.16em' }}>{t('plans.free')}</span>
                {!isPro && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.2)' }}>{t('plans.yourPlan')}</span>}
              </div>
              <div className="flex items-baseline gap-1.5 mb-5">
                <span style={{ fontFamily: SERIF, fontWeight: 700, fontSize: 42, color: 'var(--text-primary)', lineHeight: 1 }}>$0</span>
                <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('plans.perForever')}</span>
              </div>
              <div className="space-y-2.5 flex-1">
                {FREE_FEATURES.map(f => (
                  <div key={f.key} className="flex items-center gap-2.5">
                    {f.ok ? <Check color="#2E6B50" /> : <Cross />}
                    <span className="text-[13.5px]" style={{ color: f.ok ? 'var(--text-primary)' : 'var(--text-secondary)' }}>{t(f.key)}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* PRO — elevated */}
            <div className="rounded-2xl p-6 flex flex-col relative" style={{ overflow: 'visible', background: 'linear-gradient(165deg,#FFFDF7 0%,#FBF2D9 100%)', border: '1.5px solid rgba(199,146,38,0.45)', boxShadow: '0 26px 60px -32px rgba(199,146,38,0.6)' }}>
              <div aria-hidden className="absolute pointer-events-none" style={{ top: 0, right: 0, width: 180, height: 180, borderRadius: '50%', background: 'radial-gradient(circle, rgba(199,146,38,0.16) 0%, transparent 70%)', transform: 'translate(26%,-26%)' }} />
              <div className="absolute left-1/2" style={{ top: -13, transform: 'translateX(-50%)' }}>
                <span className="text-[10.5px] font-extrabold" style={{ background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', letterSpacing: '.14em', padding: '5px 14px', borderRadius: 999, boxShadow: '0 10px 22px -10px rgba(199,146,38,0.8)', whiteSpace: 'nowrap' }}>{t('plans.recommended')}</span>
              </div>

              <div className="flex items-center justify-between mb-1 relative">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold" style={{ color: 'var(--gold)', letterSpacing: '.16em' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/icons/gem.png" alt="" width={16} height={16} style={{ display: 'block' }} /> {t('plans.pro')}
                </span>
                {isPro && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: 'rgba(199,146,38,0.16)', color: '#9A6F12', border: '1px solid rgba(199,146,38,0.35)' }}>{t('plans.yourPlan')}</span>}
              </div>
              <div className="flex items-baseline gap-1.5 mb-5 relative">
                <span style={{ fontFamily: SERIF, fontWeight: 700, fontSize: 42, color: 'var(--text-primary)', lineHeight: 1 }}>20</span>
                <span className="font-bold text-base" style={{ color: 'var(--gold)' }}>USDT</span>
                <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('plans.per30days')}</span>
              </div>
              <div className="space-y-2.5 flex-1 relative">
                {PRO_FEATURES.map(fk => (
                  <div key={fk} className="flex items-center gap-2.5">
                    <span className="inline-flex items-center justify-center rounded-full" style={{ width: 18, height: 18, background: 'rgba(199,146,38,0.16)', flexShrink: 0 }}>
                      <Check color="#C79226" />
                    </span>
                    <span className="text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>{t(fk)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ════════ CTA ════════ */}
        <section>
          {success ? (
            <div className="rounded-2xl p-5 flex items-center gap-4" style={{ background: 'linear-gradient(135deg,rgba(46,107,80,0.12),rgba(116,186,149,0.08))', border: '1px solid rgba(46,107,80,0.3)' }}>
              <LottieIcon src="/lottie/Success.json" style={{ width: 54, height: 54, flexShrink: 0 }} loop={false} />
              <div>
                <div className="font-bold text-[15px]" style={{ color: 'var(--success)' }}>{t('cta.successTitle')}</div>
                <div className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>{t('cta.successBody', { date: formatDate(status?.subscription?.expires_at ?? '') })}</div>
              </div>
            </div>
          ) : isPro ? (
            <div className="rounded-2xl p-5 flex items-center gap-4" style={{ background: 'linear-gradient(135deg,rgba(199,146,38,0.1),rgba(232,197,120,0.05))', border: '1px solid rgba(199,146,38,0.3)' }}>
              <span className="inline-flex items-center justify-center rounded-full flex-shrink-0" style={{ width: 46, height: 46, background: 'rgba(199,146,38,0.16)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/icons/gem.png" alt="" width={24} height={24} style={{ display: 'block' }} />
              </span>
              <div>
                <div className="font-bold text-[15px]" style={{ color: '#9A6F12' }}>{t('cta.proTitle')}</div>
                <div className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>{t('cta.proBody')}</div>
              </div>
            </div>
          ) : (
            <>
              <button onClick={handlePurchase} disabled={purchasing}
                className="w-full rounded-2xl transition-transform hover:-translate-y-0.5 inline-flex items-center justify-center gap-2"
                style={{ padding: '17px', border: 'none', background: purchasing ? '#B9B2A4' : 'linear-gradient(135deg,#C79226 0%,#E8C578 100%)', color: '#1C3F2A', fontWeight: 800, fontSize: 16.5, cursor: purchasing ? 'not-allowed' : 'pointer', boxShadow: purchasing ? 'none' : '0 18px 40px -16px rgba(199,146,38,0.75)' }}>
                {purchasing ? t('cta.processing') : (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/icons/gem.png" alt="" width={20} height={20} style={{ display: 'block' }} />
                    {isPro ? t('cta.extend') : t('cta.get')}
                  </>
                )}
              </button>

              <div className="flex items-center justify-center gap-x-5 gap-y-1.5 flex-wrap mt-3.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                <span className="inline-flex items-center gap-1.5">{t('cta.instant')}</span>
                <span className="inline-flex items-center gap-1.5">{t('cta.fromWallet')}</span>
                <span className="inline-flex items-center gap-1.5">{t('cta.noRenew')}</span>
              </div>

              {error && (
                <div className="rounded-xl px-4 py-3 mt-4 text-sm flex items-center gap-2" style={{ background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.28)', color: 'var(--error)' }}>
                  <span>⚠️</span>{error}
                </div>
              )}

              <button onClick={() => router.push('/dashboard?tab=wallet')}
                className="w-full mt-3 rounded-xl py-3 text-[13.5px] inline-flex items-center justify-center gap-2 transition-opacity hover:opacity-75"
                style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/icons/wallet.png" alt="" width={17} height={17} style={{ display: 'block', opacity: 0.7 }} />
                {t('cta.needUsdt')}
              </button>
            </>
          )}
        </section>

        {/* ════════ BENEFITS ════════ */}
        <section>
          <h2 className="mb-4" style={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.7rem', color: 'var(--text-primary)' }}>{t('benefits.heading')}</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {BENEFITS.map(b => (
              <div key={b.titleKey} className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <div className="flex items-center justify-center mb-3" style={{ width: 52, height: 52, borderRadius: 16, background: 'rgba(199,146,38,0.08)', border: '1px solid rgba(199,146,38,0.18)' }}>
                  <LottieIcon src={`/lottie/${b.lottie}`} style={{ width: 36, height: 36 }} />
                </div>
                <div className="font-bold text-[14px] mb-1" style={{ color: 'var(--text-primary)' }}>{t(b.titleKey)}</div>
                <div className="text-[12.5px]" style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>{t(b.descKey)}</div>
              </div>
            ))}
          </div>
        </section>

        {/* ════════ HOW IT WORKS ════════ */}
        <section className="rounded-2xl p-6" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
          <h3 className="mb-4" style={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.3rem', color: 'var(--accent)' }}>{t('how.heading')}</h3>
          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3.5">
            {STEPS.map((s, i) => (
              <div key={i} className="flex items-start gap-3">
                <span className="inline-flex items-center justify-center flex-shrink-0 font-bold" style={{ width: 24, height: 24, borderRadius: 999, background: 'linear-gradient(135deg,#C79226,#E8C578)', color: '#1C3F2A', fontSize: 12 }}>{i + 1}</span>
                <span className="text-[13.5px]" style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>{t(s)}</span>
              </div>
            ))}
          </div>
        </section>

      </div>
    </div>
  )
}
