'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// "Continue with Google" block shown above the email/password form on the login
// and register pages. Kicks off the Supabase OAuth (PKCE) flow; the browser is
// redirected to Google and comes back to /auth/callback, which finalises the
// session. Shared by both pages so the markup + behaviour stay identical.
export default function GoogleSignInButton({ next = '/dashboard' }: { next?: string }) {
  const t = useTranslations('common')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const signIn = async () => {
    setBusy(true)
    setFailed(false)
    const supabase = createClient()
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        // Always let the user pick which Google account to use.
        queryParams: { prompt: 'select_account' },
      },
    })
    // On success the browser navigates to Google before this resolves; an error
    // here means the redirect never started, so surface it and re-enable.
    if (error) {
      setBusy(false)
      setFailed(true)
    }
  }

  return (
    <div className="au-oauth">
      {failed && <div className="au-alert au-alert--err">{t('oauthError')}</div>}
      <button type="button" className="au-gbtn" onClick={signIn} disabled={busy} aria-busy={busy}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M23.06 12.25c0-.86-.08-1.5-.24-2.16H12.24v3.9h6.13c-.12.98-.79 2.46-2.27 3.45l-.02.14 3.29 2.55.23.02c2.09-1.93 3.3-4.78 3.3-8.15z" />
          <path fill="#34A853" d="M12.24 24c3 0 5.52-.99 7.36-2.69l-3.5-2.71c-.94.65-2.2 1.1-3.86 1.1-2.95 0-5.45-1.95-6.34-4.64l-.13.01-3.42 2.64-.05.13C4.02 21.35 7.85 24 12.24 24z" />
          <path fill="#FBBC05" d="M5.9 14.36c-.24-.7-.37-1.45-.37-2.22 0-.77.13-1.52.36-2.22l-.01-.15L2.42 7.1l-.11.05C1.48 8.8 1 10.65 1 12.14c0 1.49.48 3.34 1.31 4.99l3.59-2.77z" />
          <path fill="#EA4335" d="M12.24 5.28c2.09 0 3.5.9 4.31 1.66l3.15-3.08C17.75 1.98 15.24 1 12.24 1 7.85 1 4.02 3.65 2.31 7.14l3.58 2.78c.9-2.69 3.39-4.64 6.35-4.64z" />
        </svg>
        {t('continueWithGoogle')}
      </button>
      <div className="au-or"><span>{t('or')}</span></div>
    </div>
  )
}
