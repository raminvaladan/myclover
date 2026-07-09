'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'

type Period = 'monthly' | 'yearly'

interface Plan {
  code: string
  name: string
  monthly_lottery_cap: number | null
  price_usd_monthly: number
  yearly_discount_percent: number
  price_usd_yearly: number
}
interface CurrentSub {
  plan_code: string
  plan_name: string
  billing_period: Period
  monthly_lottery_cap: number | null
  started_at: string
  expires_at: string
}
interface PendingSub {
  id: string
  plan_code: string
  billing_period: Period
  price_sun: number | null
  created_at: string
  payment_attempted_at: string | null
}
interface PlansData {
  native_symbol: string
  native_decimals: number
  usd_per_native: number | null
  is_creator: boolean
  starter: { code: string; name: string; monthly_lottery_cap: number | null }
  plans: Plan[]
  current: CurrentSub | null
  pending: PendingSub | null
}

const POPULAR = 'p200' // highlight the "Pro" tier

export default function CreatorPlansPage() {
  const router = useRouter()
  const t = useTranslations('creatorAccess')

  const [data, setData] = useState<PlansData | null>(null)
  const [nowMs, setNowMs] = useState(0) // stamped at fetch time (never Date.now() during render)
  const [loading, setLoading] = useState(true)
  const [period, setPeriod] = useState<Period>('monthly')
  const [busyCode, setBusyCode] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')
  const pollRef = useRef<number | null>(null)

  const fetchPlans = useCallback(async (): Promise<PlansData> => {
    const res = await fetch('/api/creator/plans', { cache: 'no-store' })
    const j = await res.json()
    if (!res.ok) throw new Error((j as { message?: string }).message || t('errors.generic'))
    return j as PlansData
  }, [t])

  useEffect(() => {
    fetchPlans()
      .then((j) => { if (!j.is_creator) router.replace('/become-creator'); else { setData(j); setNowMs(Date.now()) } })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
    return () => { if (pollRef.current) window.clearInterval(pollRef.current) }
  }, [fetchPlans, router])

  const reload = async () => { try { setData(await fetchPlans()) } catch { /* keep prior */ } }

  const sym = data?.native_symbol || 'TRX'
  const rate = data?.usd_per_native ?? null
  const estimate = (usd: number): string | null =>
    rate && rate > 0 ? (usd / rate).toLocaleString(undefined, { maximumFractionDigits: 2 }) : null

  // Poll after a purchase until the pending row clears (worker finalized → plan active).
  const startPolling = useCallback(() => {
    if (pollRef.current) window.clearInterval(pollRef.current)
    let tries = 0
    setProcessing(true)
    pollRef.current = window.setInterval(async () => {
      tries++
      try {
        const j = await fetchPlans()
        setData(j)
        if (!j.pending) {
          window.clearInterval(pollRef.current!); pollRef.current = null
          setProcessing(false)
          if (j.current) setOk(t('plans.successActivated', { plan: j.current.plan_name }))
        }
      } catch { /* keep polling */ }
      if (tries >= 14 && pollRef.current) {
        window.clearInterval(pollRef.current); pollRef.current = null
        setProcessing(false) // pending card (with cancel) stays visible
      }
    }, 3500)
  }, [fetchPlans, t])

  const purchase = async (code: string) => {
    setError(''); setOk(''); setBusyCode(code)
    try {
      const res = await fetch('/api/creator/plans/purchase', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_code: code, billing_period: period }),
      })
      const j = await res.json()
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      await reload()
      startPolling()
    } catch (e) { setError((e as Error).message) }
    finally { setBusyCode(null) }
  }

  const cancelPending = async () => {
    setError(''); setOk(''); setCancelling(true)
    try {
      const res = await fetch('/api/creator/plans/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null }
      setProcessing(false)
      await reload()
    } catch (e) { setError((e as Error).message) }
    finally { setCancelling(false) }
  }

  if (loading) {
    return <div className="cp-root"><div className="cp-loading"><LottieIcon src="/lottie/loading_crypto.json" style={{ width: 84, height: 84 }} /></div></div>
  }

  const current = data?.current ?? null
  const pending = data?.pending ?? null
  const capText = (cap: number | null) => cap == null ? t('plans.capUnlimited') : t('plans.capMonthly', { count: cap })
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - nowMs) / 86_400_000))

  return (
    <div className="cp-root">
      <div className="cp-header">
        <button onClick={() => router.back()} className="cp-back">{t('back')}</button>
        <h1 className="cp-title">{t('plans.title')}</h1>
      </div>

      <div className="cp-wrap">
        {error && <div className="cp-banner err"><p>{error}</p></div>}
        {ok && <div className="cp-banner ok"><p>{ok}</p></div>}

        <p className="cp-sub">{t('plans.subtitle', { symbol: sym })}</p>

        {/* current plan */}
        <div className="cp-current">
          <div className="cp-current-left">
            <span className="cp-current-lbl">{t('plans.currentTitle')}</span>
            <div className="cp-current-plan">
              {current ? current.plan_name : (data?.starter.name || t('plans.starterName'))}
            </div>
            <div className="cp-current-cap">{capText(current ? current.monthly_lottery_cap : (data?.starter.monthly_lottery_cap ?? 5))}</div>
          </div>
          {current && (
            <div className="cp-current-right">
              <span className="cp-current-badge">{current.billing_period === 'yearly' ? t('plans.billingYearly') : t('plans.billingMonthly')}</span>
              <span className="cp-current-exp">{t('plans.expiresOn', { date: fmtDate(current.expires_at), days: daysLeft(current.expires_at) })}</span>
            </div>
          )}
        </div>

        {/* pending purchase */}
        {pending && (
          <div className="cp-pending">
            <div className="cp-pending-row">
              <LottieIcon src="/lottie/loading.json" style={{ width: 34, height: 34 }} />
              <div className="cp-pending-txt">
                <div className="cp-pending-h">{processing ? t('plans.processingTitle') : t('plans.pendingTitle')}</div>
                <div className="cp-pending-b">{processing ? t('plans.processingBody') : t('plans.pendingBody', { plan: pending.plan_code })}</div>
              </div>
            </div>
            {!pending.payment_attempted_at && (
              <div className="cp-pending-foot">
                <span>{t('plans.pendingStuck')}</span>
                <button className="cp-cancel" disabled={cancelling} onClick={cancelPending}>
                  {cancelling ? t('plans.cancelling') : t('plans.cancel')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* billing toggle */}
        <div className="cp-toggle">
          <button className={`cp-toggle-btn ${period === 'monthly' ? 'on' : ''}`} onClick={() => setPeriod('monthly')}>
            {t('plans.billingMonthly')}
          </button>
          <button className={`cp-toggle-btn ${period === 'yearly' ? 'on' : ''}`} onClick={() => setPeriod('yearly')}>
            {t('plans.billingYearly')}
          </button>
        </div>

        {/* plan grid */}
        <div className="cp-grid">
          {(data?.plans ?? []).map((p) => {
            const usd = period === 'yearly' ? p.price_usd_yearly : p.price_usd_monthly
            const est = estimate(usd)
            const isCurrent = current?.plan_code === p.code
            const popular = p.code === POPULAR
            const busy = busyCode === p.code
            return (
              <div key={p.code} className={`cp-card ${popular ? 'pop' : ''} ${isCurrent ? 'cur' : ''}`}>
                {popular && <span className="cp-pop-badge">{t('plans.mostPopular')}</span>}
                <div className="cp-card-name">{p.name}</div>
                <div className="cp-card-cap">{capText(p.monthly_lottery_cap)}</div>

                <div className="cp-price">
                  <span className="cp-price-usd">${usd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  <span className="cp-price-per">{period === 'yearly' ? t('plans.perYear') : t('plans.perMonth')}</span>
                </div>
                {period === 'yearly' && p.yearly_discount_percent > 0 && (
                  <div className="cp-save">{t('plans.save', { percent: Math.round(p.yearly_discount_percent) })}</div>
                )}
                <div className="cp-est">{est ? t('plans.estimate', { amount: est, symbol: sym }) : t('plans.liveRateNote', { symbol: sym })}</div>

                {isCurrent ? (
                  <div className="cp-current-tag">{t('plans.current')}</div>
                ) : (
                  <button className="cp-choose" disabled={busy || processing || !!pending} onClick={() => purchase(p.code)}>
                    {busy ? t('plans.purchasing') : t('plans.choosePlan', { plan: p.name })}
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <p className="cp-foot">{t('plans.footnote')}</p>
      </div>

      <style>{`
        .cp-root { min-height: 100vh; background: var(--bg-primary); padding-bottom: 40px; }
        .cp-loading { display: flex; align-items: center; justify-content: center; min-height: 60vh; }
        .cp-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border); }
        .cp-back { font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer; background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s; }
        .cp-back:hover { background: var(--accent-glow); color: var(--accent); }
        .cp-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 1.5rem; font-weight: 600; color: var(--accent); }
        .cp-wrap { max-width: 760px; margin: 0 auto; padding: 22px 16px 8px; display: flex; flex-direction: column; gap: 16px; }
        .cp-sub { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin-top: -6px; }

        .cp-banner { border-radius: 14px; padding: 12px 16px; animation: cpIn .25s ease-out; }
        .cp-banner.err { background: rgba(192,73,47,.08); border: 1px solid rgba(192,73,47,.28); }
        .cp-banner.err p { color: var(--error); font-size: 13.5px; }
        .cp-banner.ok { background: rgba(46,107,80,.08); border: 1px solid rgba(46,107,80,.28); }
        .cp-banner.ok p { color: var(--success); font-size: 13.5px; }
        @keyframes cpIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }

        .cp-current { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 16px 18px; border-radius: 18px; background: linear-gradient(135deg, rgba(28,63,42,.06), var(--bg-card)); border: 1px solid var(--border); }
        .cp-current-lbl { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--text-secondary); }
        .cp-current-plan { font-size: 20px; font-weight: 800; color: var(--accent); line-height: 1.1; margin-top: 3px; }
        .cp-current-cap { font-size: 12.5px; color: var(--text-secondary); margin-top: 2px; }
        .cp-current-right { display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
        .cp-current-badge { font-size: 10px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; background: var(--accent-glow); color: var(--accent); }
        .cp-current-exp { font-size: 11.5px; color: var(--text-secondary); text-align: right; }

        .cp-pending { border-radius: 16px; padding: 14px 16px; background: rgba(199,146,38,.07); border: 1px solid rgba(199,146,38,.28); display: flex; flex-direction: column; gap: 10px; }
        .cp-pending-row { display: flex; align-items: center; gap: 12px; }
        .cp-pending-h { font-size: 14px; font-weight: 700; color: var(--text-primary); }
        .cp-pending-b { font-size: 12.5px; color: var(--text-secondary); line-height: 1.45; margin-top: 2px; }
        .cp-pending-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; border-top: 1px dashed rgba(199,146,38,.3); padding-top: 10px; }
        .cp-pending-foot > span { font-size: 12px; color: var(--text-secondary); }

        .cp-toggle { display: inline-flex; align-self: center; gap: 4px; padding: 4px; border-radius: 14px; background: var(--bg-input); border: 1px solid var(--border); }
        .cp-toggle-btn { font-size: 13px; font-weight: 600; padding: 8px 20px; border-radius: 10px; border: none; background: transparent; color: var(--text-secondary); cursor: pointer; transition: background .15s, color .15s; }
        .cp-toggle-btn.on { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; box-shadow: 0 4px 12px rgba(28,63,42,.22); }

        .cp-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
        .cp-card { position: relative; background: var(--bg-card); border: 1px solid var(--border); border-radius: 18px; padding: 20px 18px; display: flex; flex-direction: column; gap: 6px; box-shadow: 0 6px 26px rgba(28,63,42,.05); transition: border-color .15s, transform .15s; }
        .cp-card.pop { border-color: rgba(199,146,38,.5); box-shadow: 0 8px 30px rgba(199,146,38,.12); }
        .cp-card.cur { border-color: var(--accent-hover); }
        .cp-pop-badge { position: absolute; top: -10px; right: 14px; font-size: 10px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; padding: 3px 10px; border-radius: 20px; background: linear-gradient(135deg,#C79226,#E8C578); color: #3a2a07; }
        .cp-card-name { font-size: 17px; font-weight: 800; color: var(--text-primary); }
        .cp-card-cap { font-size: 12.5px; color: var(--text-secondary); }
        .cp-price { display: flex; align-items: baseline; gap: 6px; margin-top: 8px; }
        .cp-price-usd { font-size: 26px; font-weight: 800; color: var(--accent); line-height: 1; }
        .cp-price-per { font-size: 12px; color: var(--text-secondary); }
        .cp-save { font-size: 11px; font-weight: 700; color: var(--success); }
        .cp-est { font-size: 12px; color: var(--text-secondary); margin-top: 2px; min-height: 16px; }

        .cp-choose { margin-top: 12px; padding: 11px; border-radius: 12px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 13.5px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 16px rgba(28,63,42,.2); transition: transform .14s, box-shadow .18s, opacity .18s; }
        .cp-choose:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 24px rgba(28,63,42,.28); }
        .cp-choose:disabled { opacity: .5; cursor: not-allowed; }
        .cp-current-tag { margin-top: 12px; padding: 11px; border-radius: 12px; text-align: center; font-size: 13px; font-weight: 700; color: var(--accent); background: var(--accent-glow); border: 1px solid var(--accent-hover); }

        .cp-cancel { flex-shrink: 0; font-size: 12px; font-weight: 600; color: var(--error); background: none; border: 1px solid rgba(192,73,47,.3); border-radius: 9px; padding: 6px 12px; cursor: pointer; transition: background .15s; }
        .cp-cancel:hover:not(:disabled) { background: rgba(192,73,47,.08); }
        .cp-cancel:disabled { opacity: .5; cursor: not-allowed; }

        .cp-foot { font-size: 11.5px; line-height: 1.55; color: var(--text-secondary); text-align: center; margin-top: 4px; }

        @media (max-width: 560px) { .cp-grid { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  )
}
