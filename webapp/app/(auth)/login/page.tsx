'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'

const schema = z.object({
  email: z.string().email('Invalid email'),
  password: z.string().min(1, 'Password is required'),
})

type FormData = z.infer<typeof schema>

export default function LoginPage() {
  const router = useRouter()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')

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
      setServerError('Invalid email or password.')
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
        <h1 className="au-title">Welcome <em>back</em></h1>
        <p className="au-sub">Sign in to your MY CLOVER account</p>
      </div>

      <div className="au-card">
        <form onSubmit={handleSubmit(onSubmit)} className="au-form">

          {serverError && (
            <div className="au-alert au-alert--err">{serverError}</div>
          )}

          <div className="au-field">
            <label className="au-label">Email</label>
            <input {...register('email')} type="email" placeholder="you@example.com"
              className={`au-input ${errors.email ? 'au-input--err' : ''}`} />
            {errors.email && <p className="au-err">{errors.email.message}</p>}
          </div>

          <div className="au-field">
            <div className="au-label-row">
              <label className="au-label">Password</label>
              <Link href="/forgot-password" className="au-link-sm">Forgot password?</Link>
            </div>
            <input {...register('password')} type="password" placeholder="••••••••"
              className={`au-input ${errors.password ? 'au-input--err' : ''}`} />
            {errors.password && <p className="au-err">{errors.password.message}</p>}
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>

      <p className="au-foot">
        Don&apos;t have an account?{' '}
        <Link href="/register" className="au-link">Create one</Link>
      </p>
    </div>
  )
}
