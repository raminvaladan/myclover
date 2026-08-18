'use client'

import { useEffect, useState, Suspense, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'
import CountrySelect from '@/components/CountrySelect'
import TwoFactorAuth from '@/components/dashboard/TwoFactorAuth'
import BirthDatePicker, { isAdult, parseISODate, ageFrom, MIN_AGE } from '@/components/BirthDatePicker'

/**
 * Post-signup onboarding — shown to OAuth (Google) users, whose accounts land
 * with an email-derived username, the Google display name, and no country (see
 * the handle_new_auth_user trigger). The middleware routes anyone whose
 * users.onboarded_at is NULL here.
 *
 *   Step 1 (required) — name, username, country  → POST /api/onboarding stamps
 *                       onboarded_at, which lets the middleware stop redirecting.
 *   Step 2 (optional) — a nudge to enable two-factor auth, reusing the same
 *                       <TwoFactorAuth> control as the account page.
 *
 * Field labels/placeholders/validation are borrowed from the fully-translated
 * `register` namespace; only the wizard shell copy lives in `onboarding`.
 */
function OnboardingWizard() {
  const t = useTranslations('onboarding')
  const tr = useTranslations('register')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()

  // Where to land once onboarding is finished (same-origin relative path only).
  const rawNext = searchParams.get('next') || '/dashboard'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

  const [step, setStep] = useState<1 | 2>(1)
  const [loading, setLoading] = useState(true)
  const [serverError, setServerError] = useState('')
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const flash = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok }); window.setTimeout(() => setToast(null), 2600)
  }, [])

  const schema = z.object({
    name: z.string().min(2, tr('validation.nameMin')).max(30),
    username: z.string()
      .min(3, tr('validation.usernameMin'))
      .max(20, tr('validation.usernameChars'))
      .regex(/^[a-zA-Z0-9_]+$/, tr('validation.usernameChars')),
    // Validated as the RULE, not as a length. The picker cannot emit anything else, but the
    // database now REFUSES a completed account without a valid country — and GoTrue reports any
    // trigger failure as its own generic "Database error saving new user", so a malformed value
    // that got this far would surface as an unexplained failure instead of a named field.
    country: z.string().regex(/^[A-Z]{2}$/, tr('validation.country')),
    // The register form asks for this too. An OAuth signup skips that form entirely, so without
    // it here the 18+ gate would have a Google-shaped hole straight through it.
    date_of_birth: z.string()
      .refine((v) => parseISODate(v) !== null, tr('validation.dobRequired'))
      .refine((v) => isAdult(v), tr('validation.dobUnderage')),
    // Same reason as the date of birth: a Google signup finishes registering HERE, so this is
    // the only place that path can be asked to accept anything.
    terms_accepted: z.boolean().refine((v) => v === true, tr('validation.agreeRequired')),
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, control, reset, setError, formState: { errors, isSubmitting } } =
    useForm<FormData>({
      resolver: zodResolver(schema),
      defaultValues: { name: '', username: '', country: '', date_of_birth: '', terms_accepted: false },
    })

  const lp = localePrefix(useLocale())

  // Prefill from the freshly-created row. If the user is already onboarded (came
  // here by hand), send them on; if not signed in, the middleware would normally
  // catch it, but guard anyway.
  useEffect(() => {
    let alive = true
    ;(async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.replace('/login'); return }
      const { data: me } = await supabase
        .from('users')
        .select('username, display_name, country, onboarded_at')
        .eq('id', user.id)
        .single()
      if (!alive) return
      if (me?.onboarded_at) { router.replace(next); return }
      reset({
        name: me?.display_name ?? '',
        username: me?.username ?? '',
        country: me?.country ?? '',
      })
      setLoading(false)
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onSubmit = async (data: FormData) => {
    setServerError('')
    try {
      const res = await fetch('/api/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          display_name: data.name,
          username: data.username,
          country: data.country,
          date_of_birth: data.date_of_birth,
          terms_accepted: true,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.status === 409) { setError('username', { message: t('usernameTaken') }); return }
      if (res.status === 422) { setError('date_of_birth', { message: tr('validation.dobUnderage') }); return }
      if (!res.ok) { setServerError(t('errGeneric')); return }
      if (json.alreadyOnboarded) { router.replace(next); return }
      // Refresh the cached profile so the dashboard shows the chosen name at once.
      try { const me = await authApi.me(); setUser(me.data) } catch { /* best-effort */ }
      setStep(2)
    } catch {
      setServerError(t('errGeneric'))
    }
  }

  const finish = () => router.replace(next)

  // ── loading ───────────────────────────────────────────────────────────────
  if (loading) {
    return <div className="au-wrap" style={{ alignItems: 'center' }}><div className="au-spinner" /></div>
  }

  // ── step 2: secure your account (optional) ──────────────────────────────────
  if (step === 2) {
    return (
      <div className="au-wrap">
        <div className="au-head">
          <span className="au-steps" aria-hidden="true">
            <span className="au-step is-done" /><span className="au-step is-active" />
          </span>
          <h1 className="au-title">{t('securityTitle')}</h1>
          <p className="au-sub">{t('securitySubtitle')}</p>
        </div>

        <div className="au-card">
          <div className="au-2fa-badge">
            <span className="au-reco">{t('recommended')}</span>
          </div>
          {/* Reuse the account 2FA control; .au-2fa remaps the app theme tokens
              it reads onto the dark auth palette so it blends in. */}
          <div className="au-2fa">
            <TwoFactorAuth onToast={flash} />
          </div>
          <button type="button" className="au-btn" style={{ marginTop: 18 }} onClick={finish}>
            {t('finish')}
          </button>
        </div>

        {toast && (
          <div className={`au-toast ${toast.ok ? 'au-toast--ok' : 'au-toast--err'}`} role="status">{toast.msg}</div>
        )}
      </div>
    )
  }

  // ── step 1: complete your profile (required) ────────────────────────────────
  return (
    <div className="au-wrap">
      <div className="au-head">
        <span className="au-steps" aria-hidden="true">
          <span className="au-step is-active" /><span className="au-step" />
        </span>
        <h1 className="au-title">{t('profileTitle')}</h1>
        <p className="au-sub">{t('profileSubtitle')}</p>
      </div>

      <div className="au-card">
        <form onSubmit={handleSubmit(onSubmit)} className="au-form">
          {serverError && <div className="au-alert au-alert--err">{serverError}</div>}

          <div className="au-field">
            <label className="au-label">{tr('nameLabel')}</label>
            <input {...register('name')} placeholder={tr('namePlaceholder')} autoComplete="name" maxLength={30}
              className={`au-input ${errors.name ? 'au-input--err' : ''}`} />
            {errors.name && <p className="au-err">{errors.name.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{tr('usernameLabel')}</label>
            <input {...register('username')} placeholder={tr('usernamePlaceholder')} maxLength={20}
              className={`au-input ${errors.username ? 'au-input--err' : ''}`} />
            {errors.username && <p className="au-err">{errors.username.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label" htmlFor="onb-dob">{tr('dobLabel')}</label>
            <Controller
              control={control}
              name="date_of_birth"
              render={({ field }) => {
                const age = ageFrom(field.value || '')
                const underage = age !== null && age < MIN_AGE
                return (
                  <>
                    <BirthDatePicker
                      id="onb-dob"
                      value={field.value || ''}
                      onChange={field.onChange}
                      ariaLabel={tr('dobLabel')}
                      invalid={!!errors.date_of_birth || underage}
                    />
                    {underage ? (
                      <div className="au-alert au-alert--err au-alert--inline" role="alert">
                        {tr('validation.dobUnderage')}
                      </div>
                    ) : errors.date_of_birth ? (
                      <p className="au-err">{errors.date_of_birth.message}</p>
                    ) : (
                      <p className="au-hint">{tr('dobHint')}</p>
                    )}
                  </>
                )
              }}
            />
          </div>

          <div className="au-field">
            <label className="au-label" htmlFor="onb-country">{tr('countryLabel')}</label>
            <Controller
              control={control}
              name="country"
              render={({ field }) => (
                <CountrySelect
                  id="onb-country"
                  value={field.value || ''}
                  onChange={field.onChange}
                  placeholder={tr('countryPlaceholder')}
                  ariaLabel={tr('countryLabel')}
                  invalid={!!errors.country}
                />
              )}
            />
            {errors.country && <p className="au-err">{errors.country.message}</p>}
          </div>

          <div className="au-consent-wrap">
            <label className={`au-consent${errors.terms_accepted ? ' is-err' : ''}`}>
              <input type="checkbox" className="au-consent-input" {...register('terms_accepted')} />
              <span className="au-consent-box" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.4l4.6 4.6L19 7.4" />
                </svg>
              </span>
              <span className="au-consent-txt">
                {tr.rich('agreeLabel', {
                  terms: (c) => (
                    <a href={`${lp}/terms`} target="_blank" rel="noopener noreferrer" className="au-link">{c}</a>
                  ),
                  privacy: (c) => (
                    <a href={`${lp}/privacy`} target="_blank" rel="noopener noreferrer" className="au-link">{c}</a>
                  ),
                })}
              </span>
            </label>
            {errors.terms_accepted && <p className="au-err">{errors.terms_accepted.message}</p>}
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? t('saving') : t('continue')}
          </button>
        </form>
      </div>
    </div>
  )
}

export default function OnboardingPage() {
  return (
    <Suspense fallback={<div className="au-wrap" style={{ alignItems: 'center' }}><div className="au-spinner" /></div>}>
      <OnboardingWizard />
    </Suspense>
  )
}
