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

function LoginForm() {
  const t = useTranslations('login')
  const tc = useTranslations('common')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')
  // Shown once the user lands back here after clicking the email confirmation link.
  const confirmed = searchParams.get('confirmed') === '1'
  // Set when a sign-in is blocked because the email isn't verified yet.
  const [needsConfirm, setNeedsConfirm] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)
  const [cooldown, setCooldown] = useState(0)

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

    // Step 2: profile از .NET بگیر — اگه fail شد مهم نیست، session داریم
    try {
      const res = await authApi.me()
      setUser(res.data)
    } catch {
      // backend در دسترس نیست یا خطا داد — session هنوز valid
    }

    router.push('/dashboard')
  }

  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">{t.rich('title', { em: (chunks) => <em>{chunks}</em> })}</h1>
        <p className="au-sub">{t('subtitle')}</p>
      </div>

      <div className="au-card">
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
