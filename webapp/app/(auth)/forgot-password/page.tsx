'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

export default function ForgotPasswordPage() {
  const t = useTranslations('passwordReset')
  const tl = useTranslations('login')
  const [sent, setSent] = useState(false)
  const [sentTo, setSentTo] = useState('')
  const [serverError, setServerError] = useState('')

  const schema = z.object({ email: z.string().email(tl('validation.email')) })
  type FormData = z.infer<typeof schema>

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
  })

  const onSubmit = async (data: FormData) => {
    setServerError('')
    const supabase = createClient()
    const { error } = await supabase.auth.resetPasswordForEmail(data.email, {
      redirectTo: `${window.location.origin}/reset-password`,
    })
    if (error) {
      setServerError(t('sendError'))
      return
    }
    setSentTo(data.email)
    setSent(true)
  }

  if (sent) {
    return (
      <div className="au-wrap">
        <div className="au-card au-success">
          <img src="/logo-green.png" alt="" className="au-success-mark" width={60} height={60} />
          <p className="au-success-title">{t('sentTitle')}</p>
          <p className="au-success-sub">{t('sentSub', { email: sentTo })}</p>
        </div>
        <p className="au-foot">
          <Link href="/login" className="au-link">{t('backToLogin')}</Link>
        </p>
      </div>
    )
  }

  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">{t.rich('forgotTitle', { em: (chunks) => <em>{chunks}</em> })}</h1>
        <p className="au-sub">{t('forgotSubtitle')}</p>
      </div>

      <div className="au-card">
        <form onSubmit={handleSubmit(onSubmit)} className="au-form">
          {serverError && (
            <div className="au-alert au-alert--err">{serverError}</div>
          )}

          <div className="au-field">
            <label className="au-label">{tl('emailLabel')}</label>
            <input {...register('email')} type="email" placeholder={tl('emailPlaceholder')}
              className={`au-input ${errors.email ? 'au-input--err' : ''}`} />
            {errors.email && <p className="au-err">{errors.email.message}</p>}
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? t('sending') : t('sendLink')}
          </button>
        </form>
      </div>

      <p className="au-foot">
        <Link href="/login" className="au-link">{t('backToLogin')}</Link>
      </p>
    </div>
  )
}
