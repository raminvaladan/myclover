'use client'

import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'
import PasswordInput from '@/components/PasswordInput'
import GoogleSignInButton from '@/components/GoogleSignInButton'

function LoginForm() {
  const t = useTranslations('login')
  const tc = useTranslations('common')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')
  // Shown once the user lands back here after clicking the email confirmation link.
  const confirmed = searchParams.get('confirmed') === '1'
  // Set when a Google sign-in bounced back from /auth/callback after failing.
  const oauthErr = searchParams.get('oauth_error') === '1'
  // Set when a sign-in is blocked because the email isn't verified yet.
  const [needsConfirm, setNeedsConfirm] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  // ── second-factor step ──────────────────────────────────────────────────────
  // Shown after a correct password when the account has a verified TOTP factor.
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null)
  const [mfaCode, setMfaCode] = useState('')
  const [mfaErr, setMfaErr] = useState('')
  const [mfaBusy, setMfaBusy] = useState(false)
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [recoveryCode, setRecoveryCode] = useState('')
  // Kept only to re-establish a clean session after a recovery-code reset.
  const [pendingCreds, setPendingCreds] = useState<{ email: string; password: string } | null>(null)

  const schema = z.object({
    email: z.string().email(t('validation.email')),
    password: z.string().min(1, t('validation.passwordRequired')),
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  })

  // resend cooldown ticker
  useEffect(() => {
    if (cooldown <= 0) return
    const id = setInterval(() => setCooldown((c) => (c > 0 ? c - 1 : 0)), 1000)
    return () => clearInterval(id)
  }, [cooldown])

  // If the visitor already has a usable session, don't strand them on the sign-in
  // form. A fully-authenticated session goes straight to the dashboard; one that
  // still owes a second factor is left for the form flow to finish. This backs up
  // the middleware guard and also catches a session that only resolved after this
  // page had rendered — the case that makes the form look "stuck" (you fail a
  // sign-in, then any navigation drops you into the app).
  const [checkingSession, setCheckingSession] = useState(true)
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const supabase = createClient()
        const { data: { session } } = await supabase.auth.getSession()
        if (!alive) return
        if (!session) { setCheckingSession(false); return }
        // Validate it (getUser refreshes/verifies) so a stale stored token can't
        // bounce us into a /login ⇄ /dashboard loop with the middleware.
        const { data: { user } } = await supabase.auth.getUser()
        if (!alive) return
        if (!user) { setCheckingSession(false); return }
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
        if (!alive) return
        if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
          setCheckingSession(false) // still owes 2FA — show the form so they can finish
        } else {
          router.replace('/dashboard') // already signed in — hold the spinner through the redirect
        }
      } catch {
        if (alive) setCheckingSession(false) // never strand the user on a spinner
      }
    })()
    return () => { alive = false }
  }, [])

  const resend = async () => {
    if (!needsConfirm || resending || cooldown > 0) return
    setResending(true)
    setResent(false)
    const emailRedirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/login?confirmed=1` : undefined
    const { error } = await createClient().auth.resend({
      type: 'signup',
      email: needsConfirm,
      options: { emailRedirectTo },
    })
    setResending(false)
    if (!error) { setResent(true); setCooldown(45) }
  }

  // finish a fully-authenticated sign-in (profile fetch is best-effort)
  const finishLogin = async () => {
    try {
      const res = await authApi.me()
      setUser(res.data)
    } catch {
      // backend unreachable or errored — the Supabase session is still valid
    }
    router.push('/dashboard')
  }

  const onSubmit = async (data: FormData) => {
    setServerError('')
    setNeedsConfirm(null)
    setResent(false)
    const supabase = createClient()

    // Step 1: Supabase login
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    })

    if (signInError) {
      const code = (signInError as { code?: string }).code
      if (code === 'email_not_confirmed' || signInError.message.toLowerCase().includes('not confirmed')) {
        setNeedsConfirm(data.email)
        return
      }
      setServerError(t('errorInvalid'))
      return
    }

    // Step 2: does this account require a second factor for this session?
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
      const { data: factors } = await supabase.auth.mfa.listFactors()
      const totp = factors?.totp?.[0]
      if (totp) {
        setPendingCreds({ email: data.email, password: data.password })
        setMfaFactorId(totp.id)
        setMfaCode(''); setMfaErr(''); setRecoveryMode(false); setRecoveryCode('')
        return // hold here until the code is entered
      }
    }

    // Step 3: fully authenticated
    await finishLogin()
  }

  // verify the 6-digit TOTP code (fresh challenge each attempt)
  const submitMfaCode = async () => {
    const clean = mfaCode.replace(/\D/g, '')
    if (clean.length !== 6 || !mfaFactorId) { setMfaErr(t('mfa.invalid')); return }
    setMfaBusy(true); setMfaErr('')
    try {
      const supabase = createClient()
      const { data: challenge, error: cErr } = await supabase.auth.mfa.challenge({ factorId: mfaFactorId })
      if (cErr || !challenge) { setMfaErr(t('mfa.invalid')); return }
      const { error: vErr } = await supabase.auth.mfa.verify({ factorId: mfaFactorId, challengeId: challenge.id, code: clean })
      if (vErr) { setMfaErr(t('mfa.invalid')); return }
      await finishLogin()
    } finally {
      setMfaBusy(false)
    }
  }

  // consume a recovery code → resets 2FA → re-establish a clean session
  const submitRecovery = async () => {
    const code = recoveryCode.trim()
    if (!code || !pendingCreds) { setMfaErr(t('recovery.invalid')); return }
    setMfaBusy(true); setMfaErr('')
    try {
      const res = await fetch('/api/account/2fa/recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (!res.ok) { setMfaErr(t('recovery.invalid')); return }
      // Deleting the factor invalidated the current session — sign in fresh.
      // 2FA is now off, so this session is complete (no second factor).
      const supabase = createClient()
      const { error } = await supabase.auth.signInWithPassword(pendingCreds)
      if (error) {
        // couldn't auto re-auth — send them back to a clean password prompt
        setMfaFactorId(null); setPendingCreds(null)
        setServerError(t('recovery.resetSignIn'))
        return
      }
      router.push('/dashboard?mfa_reset=1')
    } finally {
      setMfaBusy(false)
    }
  }

  const backToPassword = () => {
    setMfaFactorId(null); setPendingCreds(null)
    setMfaCode(''); setMfaErr(''); setRecoveryMode(false); setRecoveryCode('')
  }

  // Hold a spinner while we check for an existing session (avoids flashing the
  // form — or a stale error — to someone who is already signed in).
  if (checkingSession) {
    return (
      <div className="au-wrap" style={{ alignItems: 'center' }}>
        <div className="au-spinner" />
      </div>
    )
  }

  // ── second-factor screen ────────────────────────────────────────────────────
  if (mfaFactorId) {
    return (
      <div className="au-wrap">
        <div className="au-head">
          <h1 className="au-title">{recoveryMode ? t('recovery.title') : t('mfa.title')}</h1>
          <p className="au-sub">{recoveryMode ? t('recovery.subtitle') : t('mfa.subtitle')}</p>
        </div>

        <div className="au-card">
          <div className="au-form">
            {mfaErr && <div className="au-alert au-alert--err">{mfaErr}</div>}

            {!recoveryMode ? (
              <>
                <div className="au-field">
                  <label className="au-label">{t('mfa.codeLabel')}</label>
                  <input
                    value={mfaCode}
                    onChange={(e) => { setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setMfaErr('') }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !mfaBusy) submitMfaCode() }}
                    inputMode="numeric" autoComplete="one-time-code" autoFocus
                    placeholder="000000" maxLength={6}
                    className="au-input" style={{ textAlign: 'center', letterSpacing: '0.4em', fontFamily: 'monospace', fontSize: 20 }} />
                </div>
                <button type="button" className="au-btn" disabled={mfaBusy || mfaCode.length !== 6} onClick={submitMfaCode}>
                  {mfaBusy ? t('mfa.verifying') : t('mfa.verify')}
                </button>
                <button type="button" className="au-inline-link" style={{ marginTop: 14 }}
                  onClick={() => { setRecoveryMode(true); setMfaErr('') }}>
                  {t('mfa.useRecovery')}
                </button>
              </>
            ) : (
              <>
                <div className="au-field">
                  <label className="au-label">{t('recovery.label')}</label>
                  <input
                    value={recoveryCode}
                    onChange={(e) => { setRecoveryCode(e.target.value); setMfaErr('') }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !mfaBusy) submitRecovery() }}
                    autoFocus autoComplete="one-time-code" placeholder="XXXXX-XXXXX"
                    className="au-input" style={{ textAlign: 'center', letterSpacing: '0.15em', fontFamily: 'monospace' }} />
                </div>
                <button type="button" className="au-btn" disabled={mfaBusy || !recoveryCode.trim()} onClick={submitRecovery}>
                  {mfaBusy ? t('mfa.verifying') : t('recovery.submit')}
                </button>
                <button type="button" className="au-inline-link" style={{ marginTop: 14 }}
                  onClick={() => { setRecoveryMode(false); setMfaErr('') }}>
                  {t('recovery.useAuth')}
                </button>
              </>
            )}

            <button type="button" className="au-link-sm" style={{ marginTop: 18, background: 'none', border: 'none', cursor: 'pointer' }}
              onClick={backToPassword}>
              ← {t('mfa.back')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── password screen ─────────────────────────────────────────────────────────
  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">{t.rich('title', { em: (chunks) => <em>{chunks}</em> })}</h1>
        <p className="au-sub">{t('subtitle')}</p>
      </div>

      <div className="au-card">
        {oauthErr && !serverError && (
          <div className="au-alert au-alert--err" style={{ marginBottom: '1.05rem' }}>{tc('oauthError')}</div>
        )}

        <GoogleSignInButton />

        <form onSubmit={handleSubmit(onSubmit)} className="au-form">

          {confirmed && !needsConfirm && !serverError && (
            <div className="au-alert au-alert--ok">{t('confirmedBanner')}</div>
          )}

          {needsConfirm && (
            <div className="au-alert au-alert--warn">
              <span>{t('needsConfirm')}</span>
              <div className="au-alert-actions">
                {resent
                  ? <span className="au-notice-ok">{t('resent')}</span>
                  : (
                    <button type="button" className="au-inline-link"
                      onClick={resend} disabled={resending || cooldown > 0}>
                      {resending ? t('resending') : cooldown > 0 ? t('resendIn', { s: cooldown }) : t('resend')}
                    </button>
                  )}
              </div>
            </div>
          )}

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
            <div className="au-label-row">
              <label className="au-label">{t('passwordLabel')}</label>
              <Link href="/forgot-password" className="au-link-sm">{t('forgot')}</Link>
            </div>
            <PasswordInput {...register('password')} placeholder={t('passwordPlaceholder')}
              invalid={!!errors.password}
              showLabel={tc('showPassword')} hideLabel={tc('hidePassword')} />
            {errors.password && <p className="au-err">{errors.password.message}</p>}
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? t('submitting') : t('submit')}
          </button>
        </form>
      </div>

      <p className="au-foot">
        {t('noAccount')}{' '}
        <Link href="/register" className="au-link">{t('createOne')}</Link>
      </p>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="au-wrap" style={{ alignItems: 'center' }}><div className="au-spinner" /></div>}>
      <LoginForm />
    </Suspense>
  )
}
