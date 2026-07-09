'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'

interface SentInvite {
  id: string
  invitee_email: string
  invitee_username: string | null
  mode: 'free' | 'paid'
  status: 'pending' | 'accepted' | 'paid' | 'expired' | 'cancelled'
  price_sun: number | null
  created_at: string
  expires_at: string
}
interface InviteContext {
  is_creator: boolean
  established: boolean
  monthly_quota: number
  invites_used: number
  invites_remaining: number
  expiry_days: number
  fee_percent: number
  native_symbol: string
  native_decimals: number
  sent: SentInvite[]
}

export default function CreatorInvitesPage() {
  const router = useRouter()
  const t = useTranslations('creatorAccess')

  const [ctx, setCtx] = useState<InviteContext | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [cancelId, setCancelId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')

  const [email, setEmail] = useState('')
  const [refCode, setRefCode] = useState('')
  const [mode, setMode] = useState<'free' | 'paid'>('free')
  const [price, setPrice] = useState('')

  const fetchCtx = useCallback(async (): Promise<InviteContext> => {
    const res = await fetch('/api/creator/invites/context', { cache: 'no-store' })
    const j = await res.json()
    if (!res.ok) throw new Error((j as { message?: string }).message || t('errors.generic'))
    return j as InviteContext
  }, [t])

  useEffect(() => {
    fetchCtx()
      .then((j) => { if (!j.is_creator) router.replace('/become-creator'); else setCtx(j) })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [fetchCtx, router])

  const sym = ctx?.native_symbol || 'TRX'
  const dec = ctx?.native_decimals ?? 6
  const priceOf = (sun: number | null) => (sun == null ? '' : (sun / 10 ** dec).toLocaleString(undefined, { maximumFractionDigits: 6 }))

  const reload = async () => { try { setCtx(await fetchCtx()) } catch { /* keep prior */ } }

  const send = async () => {
    setError(''); setOk('')
    if (!email.trim() || !refCode.trim()) { setError(t('invites.errFields')); return }
    if (mode === 'paid' && (!price || Number(price) <= 0)) { setError(t('invites.errPrice')); return }
    setBusy(true)
    try {
      const res = await fetch('/api/creator/invites', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invitee_email: email.trim(),
          invitee_referral_code: refCode.trim(),
          mode,
          price_trx: mode === 'paid' ? Number(price) : undefined,
        }),
      })
      const j = await res.json()
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      setOk(mode === 'free' ? t('invites.successFree') : t('invites.successPaid'))
      setEmail(''); setRefCode(''); setPrice('')
      await reload()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const cancel = async (id: string) => {
    setError(''); setOk(''); setCancelId(id)
    try {
      const res = await fetch(`/api/creator/invites/${id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      await reload()
    } catch (e) { setError((e as Error).message) }
    finally { setCancelId(null) }
  }

  if (loading) {
    return <div className="ci-root"><div className="ci-loading"><LottieIcon src="/lottie/loading_crypto.json" style={{ width: 84, height: 84 }} /></div></div>
  }

  const remaining = ctx?.invites_remaining ?? 0
  const exhausted = remaining <= 0
  const feeBlocked = (ctx?.fee_percent ?? 0) > 0 // paid invites are 100%-to-creator only in v1

  return (
    <div className="ci-root">
      <div className="ci-header">
        <button onClick={() => router.back()} className="ci-back">{t('back')}</button>
        <h1 className="ci-title">{t('invites.title')}</h1>
      </div>

      <div className="ci-wrap">
        {error && <div className="ci-banner err"><p>{error}</p></div>}
        {ok && <div className="ci-banner ok"><p>{ok}</p></div>}

        {/* quota */}
        <div className="ci-quota">
          <LottieIcon src="/lottie/social.json" style={{ width: 54, height: 54 }} />
          <div className="ci-quota-txt">
            <div className="ci-quota-big">{remaining}<span>/{ctx?.monthly_quota ?? 5}</span></div>
            <div className="ci-quota-sub">{t('invites.quotaLeft')}</div>
          </div>
        </div>

        {!ctx?.established && (
          <div className="ci-note warn">{t('invites.notEstablished')}</div>
        )}

        {/* send form */}
        <div className="ci-card">
          <h3 className="ci-card-h">{t('invites.formTitle')}</h3>
          <p className="ci-card-sub">{t('invites.formSubtitle')}</p>

          <div className="ci-field">
            <label>{t('invites.emailLabel')}</label>
            <input className="ci-input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('invites.emailPlaceholder')} inputMode="email" />
          </div>
          <div className="ci-field">
            <label>{t('invites.refLabel')}</label>
            <input className="ci-input" value={refCode} onChange={(e) => setRefCode(e.target.value)} placeholder={t('invites.refPlaceholder')} />
            <p className="ci-hint">{t('invites.refHint')}</p>
          </div>

          <div className="ci-field">
            <label>{t('invites.modeLabel')}</label>
            <div className="ci-modes">
              <button type="button" className={`ci-mode ${mode === 'free' ? 'on' : ''}`} onClick={() => setMode('free')}>
                <b>{t('invites.modeFree')}</b><span>{t('invites.modeFreeHint')}</span>
              </button>
              <button type="button" className={`ci-mode ${mode === 'paid' ? 'on' : ''}`} onClick={() => setMode('paid')} disabled={feeBlocked}>
                <b>{t('invites.modePaid')}</b><span>{feeBlocked ? t('invites.paidDisabled') : t('invites.modePaidHint')}</span>
              </button>
            </div>
          </div>

          {mode === 'paid' && !feeBlocked && (
            <div className="ci-field">
              <label>{t('invites.priceLabel', { symbol: sym })}</label>
              <input className="ci-input" value={price} inputMode="decimal"
                onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} placeholder={t('invites.pricePlaceholder')} />
              <p className="ci-hint">{t('invites.priceHint')}</p>
            </div>
          )}

          <button onClick={send} disabled={busy || exhausted} className="ci-btn-primary">
            {busy ? t('invites.sending') : exhausted ? t('invites.quotaExhausted') : t('invites.send')}
          </button>
        </div>

        {/* sent list */}
        <div className="ci-card">
          <h3 className="ci-card-h">{t('invites.sentTitle')}</h3>
          {(ctx?.sent?.length ?? 0) === 0 ? (
            <div className="ci-empty">{t('invites.empty')}</div>
          ) : (
            <div className="ci-list">
              {ctx!.sent.map((s) => (
                <div className="ci-row" key={s.id}>
                  <div className="ci-row-main">
                    <div className="ci-row-top">
                      <span className="ci-who">{s.invitee_username ? `@${s.invitee_username}` : s.invitee_email}</span>
                      <span className={`ci-badge ${s.mode}`}>{s.mode === 'paid' ? t('invites.paid') : t('invites.free')}</span>
                      <span className={`ci-status ${s.status}`}>{t(`invites.status_${s.status}`)}</span>
                    </div>
                    <div className="ci-row-sub">
                      {s.mode === 'paid' && s.price_sun != null && <span>{priceOf(s.price_sun)} {sym}</span>}
                      {s.invitee_username && <span className="ci-row-email">{s.invitee_email}</span>}
                    </div>
                  </div>
                  {s.status === 'pending' && (
                    <button className="ci-cancel" disabled={cancelId === s.id} onClick={() => cancel(s.id)}>
                      {cancelId === s.id ? t('invites.cancelling') : t('invites.cancel')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <style>{`
        .ci-root { min-height: 100vh; background: var(--bg-primary); padding-bottom: 40px; }
        .ci-loading { display: flex; align-items: center; justify-content: center; min-height: 60vh; }
        .ci-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border); }
        .ci-back { font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer; background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s; }
        .ci-back:hover { background: var(--accent-glow); color: var(--accent); }
        .ci-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 1.5rem; font-weight: 600; color: var(--accent); }
        .ci-wrap { max-width: 600px; margin: 0 auto; padding: 22px 16px 8px; display: flex; flex-direction: column; gap: 16px; }

        .ci-banner { border-radius: 14px; padding: 12px 16px; animation: ciIn .25s ease-out; }
        .ci-banner.err { background: rgba(192,73,47,.08); border: 1px solid rgba(192,73,47,.28); }
        .ci-banner.err p { color: var(--error); font-size: 13.5px; }
        .ci-banner.ok { background: rgba(46,107,80,.08); border: 1px solid rgba(46,107,80,.28); }
        .ci-banner.ok p { color: var(--success); font-size: 13.5px; }
        @keyframes ciIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }

        .ci-quota { display: flex; align-items: center; gap: 14px; padding: 16px 18px; border-radius: 18px; background: linear-gradient(135deg, rgba(28,63,42,.06), var(--bg-card)); border: 1px solid var(--border); }
        .ci-quota-txt { display: flex; flex-direction: column; }
        .ci-quota-big { font-size: 26px; font-weight: 800; color: var(--accent); line-height: 1; }
        .ci-quota-big span { font-size: 15px; font-weight: 600; color: var(--text-secondary); }
        .ci-quota-sub { font-size: 12.5px; color: var(--text-secondary); margin-top: 3px; }

        .ci-note { border-radius: 12px; padding: 10px 14px; font-size: 12.5px; line-height: 1.5; }
        .ci-note.warn { background: rgba(199,146,38,.08); border: 1px solid rgba(199,146,38,.28); color: var(--text-primary); }

        .ci-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 15px; box-shadow: 0 6px 30px rgba(28,63,42,.05); }
        .ci-card-h { font-size: 16px; font-weight: 700; color: var(--text-primary); }
        .ci-card-sub { font-size: 12.5px; color: var(--text-secondary); line-height: 1.5; margin-top: -8px; }

        .ci-field { display: flex; flex-direction: column; gap: 7px; }
        .ci-field > label { font-size: 12.5px; font-weight: 600; color: var(--text-secondary); }
        .ci-input { background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary); border-radius: 12px; padding: 11px 14px; width: 100%; outline: none; font-size: 14px; transition: border-color .18s, box-shadow .18s; }
        .ci-input:focus { border-color: var(--border-focus); box-shadow: 0 0 0 3px var(--accent-glow); }
        .ci-hint { font-size: 11.5px; line-height: 1.5; color: var(--text-secondary); margin-top: -2px; }

        .ci-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .ci-mode { display: flex; flex-direction: column; gap: 3px; text-align: left; padding: 12px 14px; border-radius: 14px; border: 1.5px solid var(--border); background: var(--bg-input); cursor: pointer; transition: border-color .15s, background .15s; }
        .ci-mode:hover:not(:disabled) { border-color: var(--accent-hover); }
        .ci-mode.on { border-color: transparent; background: linear-gradient(180deg, rgba(46,107,80,.08), var(--bg-card)); box-shadow: 0 0 0 2px var(--accent-hover); }
        .ci-mode:disabled { opacity: .5; cursor: not-allowed; }
        .ci-mode b { font-size: 14px; color: var(--text-primary); }
        .ci-mode span { font-size: 11.5px; color: var(--text-secondary); line-height: 1.4; }

        .ci-btn-primary { position: relative; overflow: hidden; width: 100%; padding: 13px; border-radius: 14px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 18px rgba(28,63,42,.24); transition: transform .14s, box-shadow .18s, opacity .18s; }
        .ci-btn-primary:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(28,63,42,.3); }
        .ci-btn-primary:disabled { opacity: .55; cursor: not-allowed; }

        .ci-empty { font-size: 13px; color: var(--text-secondary); text-align: center; padding: 8px 0; }
        .ci-list { display: flex; flex-direction: column; gap: 1px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); }
        .ci-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; background: var(--bg-card); }
        .ci-row-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
        .ci-row-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .ci-who { font-size: 13.5px; font-weight: 700; color: var(--text-primary); }
        .ci-badge { font-size: 10px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; padding: 2px 7px; border-radius: 20px; }
        .ci-badge.free { background: var(--accent-glow); color: var(--accent); }
        .ci-badge.paid { background: rgba(199,146,38,.14); color: #9a6b1a; }
        .ci-status { font-size: 11px; font-weight: 600; }
        .ci-status.pending { color: #9a6b1a; }
        .ci-status.paid, .ci-status.accepted { color: var(--success); }
        .ci-status.expired, .ci-status.cancelled { color: var(--text-secondary); }
        .ci-row-sub { display: flex; gap: 10px; font-size: 12px; color: var(--text-secondary); }
        .ci-row-email { opacity: .8; }
        .ci-cancel { flex-shrink: 0; font-size: 12px; font-weight: 600; color: var(--error); background: none; border: 1px solid rgba(192,73,47,.3); border-radius: 9px; padding: 6px 12px; cursor: pointer; transition: background .15s; }
        .ci-cancel:hover:not(:disabled) { background: rgba(192,73,47,.08); }
        .ci-cancel:disabled { opacity: .5; cursor: not-allowed; }

        @media (max-width: 480px) { .ci-modes { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  )
}
