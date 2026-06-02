'use client'

import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/client'
import { useAuthStore } from '@/store/auth.store'
import { authApi } from '@/lib/api'

const schema = z.object({
  username: z.string().min(3, 'At least 3 characters').max(30).regex(/^[a-zA-Z0-9_]+$/, 'Only letters, numbers, underscore'),
  email: z.string().email('Invalid email'),
  password: z.string()
    .min(8, 'At least 8 characters')
    .regex(/[A-Z]/, 'One uppercase letter')
    .regex(/[a-z]/, 'One lowercase letter')
    .regex(/[0-9]/, 'One number')
    .regex(/[^a-zA-Z0-9]/, 'One special character'),
  referral_code: z.string().optional(),
})

type FormData = z.infer<typeof schema>

function RegisterForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setUser } = useAuthStore()
  const [serverError, setServerError] = useState('')
  const [success, setSuccess] = useState(false)

  const { register, handleSubmit, setValue, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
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
      // Step 1: Supabase signup
      const { error: signUpError } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: { data: { username: data.username, role: 'user' } },
      })

      if (signUpError) {
        if (signUpError.message.toLowerCase().includes('already registered')) {
          setServerError('This email is already registered.')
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
        setServerError('Account created! Please sign in.')
        router.push('/login')
        return
      }

      // Step 3: profile از NestJS بگیر (Trigger قبلاً public.users رو ساخته)
      try {
        const res = await authApi.me()
        setUser(res.data)
      } catch {
        // اگه NestJS در دسترس نبود، بدون profile هم dashboard نشون بده
      }

      setSuccess(true)
      setTimeout(() => router.push('/dashboard'), 1200)

    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } }; message?: string }
      setServerError(e?.response?.data?.message || e?.message || 'Registration failed. Try again.')
    }
  }

  if (success) {
    return (
      <div className="au-wrap">
        <div className="au-card au-success">
          <img src="/logo-green.png" alt="" className="au-success-mark" width={64} height={64} />
          <p className="au-success-title">Welcome aboard!</p>
          <p className="au-success-sub">Taking you to your dashboard…</p>
        </div>
      </div>
    )
  }

  return (
    <div className="au-wrap">
      <div className="au-head">
        <h1 className="au-title">Create <em>account</em></h1>
        <p className="au-sub">Join MY CLOVER and start hosting</p>
      </div>

      <div className="au-card">
        <form onSubmit={handleSubmit(onSubmit)} className="au-form">

          {serverError && (
            <div className="au-alert au-alert--err">{serverError}</div>
          )}

          <div className="au-field">
            <label className="au-label">Username</label>
            <input {...register('username')} placeholder="your_username"
              className={`au-input ${errors.username ? 'au-input--err' : ''}`} />
            {errors.username && <p className="au-err">{errors.username.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">Email</label>
            <input {...register('email')} type="email" placeholder="you@example.com"
              className={`au-input ${errors.email ? 'au-input--err' : ''}`} />
            {errors.email && <p className="au-err">{errors.email.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">Password</label>
            <input {...register('password')} type="password" placeholder="••••••••"
              className={`au-input ${errors.password ? 'au-input--err' : ''}`} />
            {errors.password && <p className="au-err">{errors.password.message}</p>}
          </div>

          <div className="au-field">
            <label className="au-label">Referral code <span className="au-opt">(optional)</span></label>
            <input {...register('referral_code')} placeholder="e.g. ab3f92c1" className="au-input" />
          </div>

          <button type="submit" disabled={isSubmitting} className="au-btn">
            {isSubmitting ? 'Creating account…' : 'Create account'}
          </button>
        </form>
      </div>

      <p className="au-foot">
        Already have an account?{' '}
        <Link href="/login" className="au-link">Sign in</Link>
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

