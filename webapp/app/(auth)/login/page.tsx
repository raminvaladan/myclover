'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'
import PasswordInput from '@/components/PasswordInput'

export default function LoginPage() {
  const t = useTranslations('login')
  const tc = useTranslations('common')
  const router = useRouter()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')

  const schema = z.object({
    email: z.string().email(t('validation.email')),
    password: z.string().min(1, t('validation.passwordRequired')),
  })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  })

  const onSubmit = async (data: FormData) => {
    setServerError('')
    const supabase = createClient()

    // Step 1: Supabase login
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    })

    if (signInError) {
      setServerError(t('errorInvalid'))
      return
    }

    // Step 2: profile از NestJS بگیر — اگه fail شد مهم نیست، session داریم
    try {
      const res = await authApi.me()
      setUser(res.data)
    } catch {
      // NestJS در دسترس نیست یا خطا داد — session هنوز valid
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
