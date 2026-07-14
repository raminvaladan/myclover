'use client'

import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'
import CountrySelect from '@/components/CountrySelect'
import PasswordInput from '@/components/PasswordInput'

function RegisterForm() {
  const t = useTranslations('register')
  const tc = useTranslations('common')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')
  const [success, setSuccess] = useState(false)

  const schema = z.object({
    email: z.string().email(t('validation.email')),
    username: z.string().min(3, t('validation.usernameMin')).max(30).regex(/^[a-zA-Z0-9_]+$/, t('validation.usernameChars')),
    name: z.string().min(2, t('validation.nameMin')).max(60),
    country: z.string().min(2, t('validation.country')),
    password: z.string()
      .min(8, t('validation.passwordMin'))
      .regex(/[A-Z]/, t('validation.passwordUpper'))
      .regex(/[a-z]/, t('validation.passwordLower'))
      .regex(/[0-9]/, t('validation.passwordNumber'))
      .regex(/[^a-zA-Z0-9]/, t('validation.passwordSpecial')),
    confirmPassword: z.string().min(1, t('validation.passwordMatch')),
    referral_code: z.string().optional(),
  }).refine((d) => d.password === d.confirmPassword, {
    message: t('validation.passwordMatch'),
    path: ['confirmPassword'],
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, control, setValue, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { country: '' },
  })

  // referral code از URL
  useEffect(() => {
    const ref = searchParams.get('ref')
    if (ref) setValue('referral_code', ref)
  }, [searchParams, setValue])

  const onSubmit = async (data: FormData) => {
    setServerError('')
    const supabase = createClient()

    try {
      // Step 1: Supabase signup — username/country/display_name flow into public.users
      // via the handle_new_auth_user trigger.
      const { error: signUpError } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: { data: { username: data.username, role: 'user', country: data.country, display_name: data.name } },
      })

      if (signUpError) {
        if (signUpError.message.toLowerCase().includes('already registered')) {
          setServerError(t('errorEmailTaken'))
        } else {
          setServerError(signUpError.message)
        }
        return
      }

      // Step 2: auto-login تا session بگیریم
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
