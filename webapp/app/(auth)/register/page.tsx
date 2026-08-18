'use client'

import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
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
import PasswordInput from '@/components/PasswordInput'
import GoogleSignInButton from '@/components/GoogleSignInButton'
import BirthDatePicker, { isAdult, parseISODate, ageFrom, MIN_AGE } from '@/components/BirthDatePicker'

function RegisterForm() {
  const t = useTranslations('register')
  const tc = useTranslations('common')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')
  const [success, setSuccess] = useState(false)
  // Email-confirmation notice (only shown when Supabase "Confirm email" is on)
  const [pendingEmail, setPendingEmail] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  const schema = z.object({
    email: z.string().email(t('validation.email')),
    username: z.string().min(3, t('validation.usernameMin')).max(30).regex(/^[a-zA-Z0-9_]+$/, t('validation.usernameChars')),
    name: z.string().min(2, t('validation.nameMin')).max(60),
    // Validated as the RULE, not as a length. The picker cannot emit anything else, but the
    // database now REFUSES a completed account without a valid country — and GoTrue reports any
    // trigger failure as its own generic "Database error saving new user", so a malformed value
    // that got this far would surface as an unexplained failure instead of a named field.
    country: z.string().regex(/^[A-Z]{2}$/, t('validation.country')),
    // The 18+ gate the Terms have always claimed. Two refinements, deliberately: "you left it
    // blank" and "you are too young" are different answers and the user is owed the right one.
    date_of_birth: z.string()
      .refine((v) => parseISODate(v) !== null, t('validation.dobRequired'))
      .refine((v) => isAdult(v), t('validation.dobUnderage')),
    password: z.string()
      .min(8, t('validation.passwordMin'))
      .regex(/[A-Z]/, t('validation.passwordUpper'))
      .regex(/[a-z]/, t('validation.passwordLower'))
      .regex(/[0-9]/, t('validation.passwordNumber'))
      .regex(/[^a-zA-Z0-9]/, t('validation.passwordSpecial')),
    confirmPassword: z.string().min(1, t('validation.passwordMatch')),
    referral_code: z.string().optional(),
    // Consent is a record, not a formality — the same flag is stamped into
    // users.terms_accepted_at, so an account can always answer "when did they agree?".
    terms_accepted: z.boolean().refine((v) => v === true, t('validation.agreeRequired')),
  }).refine((d) => d.password === d.confirmPassword, {
    message: t('validation.passwordMatch'),
    path: ['confirmPassword'],
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, control, setValue, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { country: '', date_of_birth: '', terms_accepted: false },
  })

  // The consent links must land on the reader's own language, and the auth pages are
  // cookie-routed rather than locale-prefixed, so the prefix is built here.
  const lp = localePrefix(useLocale())

  // referral code از URL
  useEffect(() => {
    const ref = searchParams.get('ref')
    if (ref) setValue('referral_code', ref)
  }, [searchParams, setValue])

  // resend cooldown ticker
  useEffect(() => {
    if (cooldown <= 0) return
    const id = setInterval(() => setCooldown((c) => (c > 0 ? c - 1 : 0)), 1000)
    return () => clearInterval(id)
  }, [cooldown])

  // Where Supabase redirects after the user clicks the confirmation link. The
  // account is confirmed server-side by Supabase's verify endpoint regardless, so
  // landing on /login (rather than exchanging a PKCE code) works across devices —
  // register on desktop, open the email on your phone.
  const confirmRedirect = () =>
    typeof window !== 'undefined' ? `${window.location.origin}/login?confirmed=1` : undefined

  const resend = async () => {
    if (!pendingEmail || resending || cooldown > 0) return
    setResending(true)
    setResent(false)
    const { error } = await createClient().auth.resend({
      type: 'signup',
      email: pendingEmail,
      options: { emailRedirectTo: confirmRedirect() },
    })
    setResending(false)
    if (!error) { setResent(true); setCooldown(45) }
  }

  const onSubmit = async (data: FormData) => {
    setServerError('')
    const supabase = createClient()

    try {
      // Step 1: Supabase signup — username/country/display_name/date_of_birth flow into
      // public.users via the handle_new_auth_user trigger, which re-checks the age itself.
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          data: {
            username: data.username,
            role: 'user',
            country: data.country,
            display_name: data.name,
            date_of_birth: data.date_of_birth,
            terms_accepted: true,
          },
          emailRedirectTo: confirmRedirect(),
        },
      })

      if (signUpError) {
        if (signUpError.message.toLowerCase().includes('already registered')) {
          setServerError(t('errorEmailTaken'))
        } else if (signUpError.message.includes('CLOVER_AGE_GATE')) {
          // The database refused it. Only reachable by a client that skipped this form, but the
          // raw trigger text must never be what the user reads.
          setServerError(t('validation.dobUnderage'))
        } else {
          setServerError(signUpError.message)
        }
        return
      }

      // "Confirm email" ON → Supabase returns a user but NO session. Show the
      // "check your inbox" notice instead of auto-login (which would fail with
      // "email not confirmed"). When it's OFF, a session exists → go to dashboard.
      if (!signUpData.session) {
        setPendingEmail(data.email)
        return
      }

      // Step 2: auto-login تا session بگیریم (فقط وقتی تأیید ایمیل خاموش است)
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      })

      if (signInError) {
        setServerError(t('errorCreatedSignIn'))
        router.push('/login')
        return
      }

      // Step 3: profile از .NET بگیر (Trigger قبلاً public.users رو ساخته)
      try {
        const res = await authApi.me()
        setUser(res.data)
      } catch {
        // اگه backend در دسترس نبود، بدون profile هم dashboard نشون بده
      }

      setSuccess(true)
      setTimeout(() => router.push('/dashboard'), 1200)

    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } }; message?: string }
      setServerError(e?.response?.data?.message || e?.message || t('errorGeneric'))
    }
  }

  // Email-confirmation required → tell the user to open their inbox.
  if (pendingEmail) {
    return (
      <div className="au-wrap">
        <div className="au-card au-notice">
          <span className="au-notice-ico" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
              <path d="M3 6.5l9 6 9-6" />
            </svg>
          </span>
          <p className="au-success-title">{t('confirmTitle')}</p>
          <p className="au-success-sub">{t('confirmSub')}</p>
          <span className="au-notice-email">{pendingEmail}</span>
          <p className="au-notice-hint">{t('confirmHint')}</p>
          {resent && <p className="au-notice-ok">{t('resent')}</p>}
          <button type="button" className="au-btn au-btn--ghost au-notice-resend"
            onClick={resend} disabled={resending || cooldown > 0}>
            {resending ? t('resending') : cooldown > 0 ? t('resendIn', { s: cooldown }) : t('resend')}
          </button>
        </div>
        <p className="au-foot">
          {t('haveConfirmed')}{' '}
          <Link href="/login" className="au-link">{t('signIn')}</Link>
        </p>
      </div>
    )
  }

  if (success) {
    return (
      <div className="au-wrap">
        <div className="au-card au-success">
          <img src="/logo-green.png" alt="" className="au-success-mark" width={60} height={60} />
          <p className="au-success-title">{t('successTitle')}</p>
          <p className="au-success-sub">{t('successSub')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">{t.rich('title', { em: (chunks) => <em>{chunks}</em> })}</h1>
        <p className="au-sub">{t('subtitle')}</p>
      </div>

      <div className="au-card">
        <GoogleSignInButton />

        <form onSubmit={handleSubmit(onSubmit)} className="au-form">

          {serverError && (
            <div className="au-alert au-alert--err">{serverError}</div>
          )}

          <div className="au-field">
            <label className="au-label">{t('emailLabel')}</label>
            <input {...register('email')} type="email" placeholder={t('emailPlaceholder')}
              className={`au-input ${errors.email ? 'au-input--err' : ''}`} />
            {errors.email && <p className="au-err">{errors.email.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{t('usernameLabel')}</label>
            <input {...register('username')} placeholder={t('usernamePlaceholder')}
              className={`au-input ${errors.username ? 'au-input--err' : ''}`} />
            {errors.username && <p className="au-err">{errors.username.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{t('nameLabel')}</label>
            <input {...register('name')} placeholder={t('namePlaceholder')} autoComplete="name"
              className={`au-input ${errors.name ? 'au-input--err' : ''}`} />
            {errors.name && <p className="au-err">{errors.name.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label" htmlFor="dob-picker">{t('dobLabel')}</label>
            {/* The picker and its verdict share the Controller's render, which is what makes the
                warning appear the moment a date is picked instead of on submit — being told you
                are too young only AFTER choosing a password is a worse way to find out. (Reading
                the value here rather than through `watch()` also keeps React Compiler able to
                memoize this component; `useForm().watch` opts the whole form out.) */}
            <Controller
              control={control}
              name="date_of_birth"
              render={({ field }) => {
                // '' until the user picks a date, so no "today" is ever computed during SSR and
                // there is nothing for hydration to disagree about.
                const age = ageFrom(field.value || '')
                const underage = age !== null && age < MIN_AGE
                return (
                  <>
                    <BirthDatePicker
                      id="dob-picker"
                      value={field.value || ''}
                      onChange={field.onChange}
                      ariaLabel={t('dobLabel')}
                      invalid={!!errors.date_of_birth || underage}
                    />
                    {underage ? (
                      <div className="au-alert au-alert--err au-alert--inline" role="alert">
                        {t('validation.dobUnderage')}
                      </div>
                    ) : errors.date_of_birth ? (
                      <p className="au-err">{errors.date_of_birth.message}</p>
                    ) : (
                      <p className="au-hint">{t('dobHint')}</p>
                    )}
                  </>
                )
              }}
            />
          </div>

          <div className="au-field">
            <label className="au-label" htmlFor="country-select">{t('countryLabel')}</label>
            <Controller
              control={control}
              name="country"
              render={({ field }) => (
                <CountrySelect
                  id="country-select"
                  value={field.value || ''}
                  onChange={field.onChange}
                  placeholder={t('countryPlaceholder')}
                  ariaLabel={t('countryLabel')}
                  invalid={!!errors.country}
                />
              )}
            />
            {errors.country && <p className="au-err">{errors.country.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{t('passwordLabel')}</label>
            <PasswordInput {...register('password')} placeholder={t('passwordPlaceholder')}
              autoComplete="new-password" invalid={!!errors.password}
              showLabel={tc('showPassword')} hideLabel={tc('hidePassword')} />
            {errors.password && <p className="au-err">{errors.password.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{t('confirmPasswordLabel')}</label>
            <PasswordInput {...register('confirmPassword')} placeholder={t('passwordPlaceholder')}
              autoComplete="new-password" invalid={!!errors.confirmPassword}
              showLabel={tc('showPassword')} hideLabel={tc('hidePassword')} />
            {errors.confirmPassword && <p className="au-err">{errors.confirmPassword.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{t('referralLabel')} <span className="au-opt">{t('optional')}</span></label>
            <input {...register('referral_code')} placeholder={t('referralPlaceholder')} className="au-input" />
          </div>

          {/* Consent sits last, immediately above the button it gates — the reader agrees to
              something they have just finished reading the form for, not something from three
              fields ago. The two links open in a new tab so a half-filled form is never lost. */}
          <div className="au-consent-wrap">
            <label className={`au-consent${errors.terms_accepted ? ' is-err' : ''}`}>
              <input type="checkbox" className="au-consent-input" {...register('terms_accepted')} />
              <span className="au-consent-box" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.4l4.6 4.6L19 7.4" />
                </svg>
              </span>
              {/* An <a> is interactive content, so per the HTML spec a click on one of these does
                  NOT activate the surrounding label — the links open without toggling the box. */}
              <span className="au-consent-txt">
                {t.rich('agreeLabel', {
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
            {isSubmitting ? t('submitting') : t('submit')}
          </button>
        </form>
      </div>

      <p className="au-foot">
        {t('haveAccount')}{' '}
        <Link href="/login" className="au-link">{t('signIn')}</Link>
      </p>
    </div>
  )
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="au-wrap" style={{ alignItems: 'center' }}><div className="au-spinner" /></div>}>
      <RegisterForm />
    </Suspense>
  )
}
