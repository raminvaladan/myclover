'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import PasswordInput from '@/components/PasswordInput'

type Phase = 'checking' | 'ready' | 'invalid' | 'done'

export default function ResetPasswordPage() {
  const t = useTranslations('passwordReset')
  const tr = useTranslations('register')
  const tc = useTranslations('common')
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>('checking')
  const [serverError, setServerError] = useState('')

  // The recovery link carries a PKCE ?code that @supabase/ssr auto-exchanges in
  // the browser (detectSessionInUrl), firing PASSWORD_RECOVERY. We enable the form
  // once a recovery/valid session exists, and fall back to "expired" otherwise.
  useEffect(() => {
    const supabase = createClient()
    let settled = false
    const ok = () => { settled = true; setPhase('ready') }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' || (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION'))) ok()
    })
    supabase.auth.getSession().then(({ data }) => { if (data.session) ok() })

    const timer = setTimeout(() => { if (!settled) setPhase('invalid') }, 4000)
    return () => { subscription.unsubscribe(); clearTimeout(timer) }
  }, [])

  const schema = z.object({
    password: z.string()
      .min(8, tr('validation.passwordMin'))
      .regex(/[A-Z]/, tr('validation.passwordUpper'))
      .regex(/[a-z]/, tr('validation.passwordLower'))
      .regex(/[0-9]/, tr('validation.passwordNumber'))
      .regex(/[^a-zA-Z0-9]/, tr('validation.passwordSpecial')),
    confirmPassword: z.string().min(1, tr('validation.passwordMatch')),
  }).refine((d) => d.password === d.confirmPassword, {
    message: tr('validation.passwordMatch'),
    path: ['confirmPassword'],
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  })

  const onSubmit = async (data: FormData) => {
    setServerError('')
    const { error } = await createClient().auth.updateUser({ password: data.password })
    if (error) {
      setServerError(t('updateError'))
      return
    }
    setPhase('done')
    setTimeout(() => router.push('/dashboard'), 1400)
  }

  if (phase === 'checking') {
    return <div className="au-wrap" style={{ alignItems: 'center' }}><div className="au-spinner" /></div>
  }

  if (phase === 'invalid') {
    return (
      <div className="au-wrap">
        <div className="au-head">
          <h1 className="au-title">{t('expiredTitle')}</h1>
          <p className="au-sub">{t('expiredSub')}</p>
        </div>
        <p className="au-foot">
          <Link href="/forgot-password" className="au-link">{t('requestNew')}</Link>
        </p>
      </div>
    )
  }

  if (phase === 'done') {
    return (
      <div className="au-wrap">
        <div className="au-card au-success">
          <img src="/logo-green.png" alt="" className="au-success-mark" width={60} height={60} />
          <p className="au-success-title">{t('updatedTitle')}</p>
          <p className="au-success-sub">{t('updatedSub')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">{t.rich('newTitle', { em: (chunks) => <em>{chunks}</em> })}</h1>
        <p className="au-sub">{t('newSubtitle')}</p>
      </div>

      <div className="au-card">
        <form onSubmit={handleSubmit(onSubmit)} className="au-form">
          {serverError && (
            <div className="au-alert au-alert--err">{serverError}</div>
          )}

          <div className="au-field">
            <label className="au-label">{t('newPasswordLabel')}</label>
            <PasswordInput {...register('password')} placeholder={tr('passwordPlaceholder')}
              autoComplete="new-password" invalid={!!errors.password}
              showLabel={tc('showPassword')} hideLabel={tc('hidePassword')} />
            {errors.password && <p className="au-err">{errors.password.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">{tr('confirmPasswordLabel')}</label>
            <PasswordInput {...register('confirmPassword')} placeholder={tr('passwordPlaceholder')}
              autoComplete="new-password" invalid={!!errors.confirmPassword}
              showLabel={tc('showPassword')} hideLabel={tc('hidePassword')} />
            {errors.confirmPassword && <p className="au-err">{errors.confirmPassword.message}</p>}
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? t('updating') : t('updateBtn')}
          </button>
        </form>
      </div>
    </div>
  )
}
