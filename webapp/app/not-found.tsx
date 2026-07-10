'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import { createClient } from '@/lib/supabase/client'

/**
 * 404 — the root not-found boundary, so it catches every unmatched URL (and any notFound()
 * thrown deeper, since no route group declares a nearer one).
 *
 * The clover is a hero above the copy, NOT the middle 0 of "404": its artwork bounces between
 * 63px and 125px tall over the loop while staying ~68px wide, so standing it inside a letterform
 * makes the word visibly wobble and spreads the digits apart. As a mascot the motion reads as
 * intentional. "404" itself is a static serif glyph.
 *
 * The quick links are auth-aware: /lotteries and /dashboard are protected in proxy.ts, so
 * offering them to a signed-out visitor would just bounce them to /login. Auth resolves after
 * mount and the row swaps in — `null` means "not known yet", which renders no links at all
 * rather than the wrong ones.
 */
export default function NotFound() {
  const t = useTranslations('notFound')
  const router = useRouter()
  const pathname = usePathname()
  // One client-only bootstrap, resolved from a promise callback rather than the effect body
  // (a synchronous setState there cascades renders — react-hooks/set-state-in-effect).
  // `null` = not known yet, which renders neither the back button nor the wrong quick links.
  const [env, setEnv] = useState<{ signedIn: boolean; canGoBack: boolean } | null>(null)

  useEffect(() => {
    // Landing straight on a bad URL (typed, or an external link) leaves nothing to go back to,
    // so router.back() would be a dead button. Only offer it when this tab has history.
    const canGoBack = window.history.length > 1
    createClient().auth.getUser()
      .then(({ data }) => setEnv({ signedIn: !!data.user, canGoBack }))
      .catch(() => setEnv({ signedIn: false, canGoBack }))
  }, [])

  return (
    <div className="nf-root">
      <div className="nf-wrap">
        <div className="nf-hero">
          <div className="nf-halo" aria-hidden />
          <LottieIcon src="/lottie/clover_loading.json" style={{ width: 132, height: 132 }} />
        </div>

        <div className="nf-code">404</div>

        <h1 className="nf-title">{t('title')}</h1>
        <p className="nf-body">{t('body')}</p>

        {pathname && (
          <div className="nf-path">
            <span className="nf-path-label">{t('pathLabel')}</span>
            <code className="nf-path-value">{pathname}</code>
          </div>
        )}

        <div className="nf-actions">
          <Link href="/" className="nf-btn primary">{t('home')}</Link>
          {env?.canGoBack && (
            <button type="button" className="nf-btn ghost" onClick={() => router.back()}>{t('back')}</button>
          )}
        </div>

        {env && (
          <div className="nf-quick">
            <span className="nf-quick-h">{t('quickTitle')}</span>
            <div className="nf-quick-links">
              {env.signedIn ? (
                <>
                  <Link href="/dashboard" className="nf-link">{t('dashboard')}</Link>
                  <Link href="/lotteries" className="nf-link">{t('lotteries')}</Link>
                </>
              ) : (
                <Link href="/login" className="nf-link">{t('signIn')}</Link>
              )}
            </div>
          </div>
        )}
      </div>

      <style>{`
        .nf-root {
          min-height: 100vh; display: flex; align-items: center; justify-content: center;
          padding: 32px 20px; background: var(--bg-primary);
          background-image: radial-gradient(circle at 50% 38%, rgba(46,107,80,.07), transparent 62%);
        }
        .nf-wrap {
          width: 100%; max-width: 560px; display: flex; flex-direction: column; align-items: center;
          text-align: center; gap: 14px; animation: nfIn .4s cubic-bezier(.2,.7,.2,1);
        }
        @keyframes nfIn { from { opacity: 0; transform: translateY(14px) } to { opacity: 1; transform: none } }
        @media (prefers-reduced-motion: reduce) { .nf-wrap { animation: none } }

        /* the clover bounces inside its own box, so give it a fixed slot and a soft halo to sit on */
        .nf-hero { position: relative; display: flex; align-items: center; justify-content: center; height: 132px; }
        .nf-halo {
          position: absolute; width: 132px; height: 132px; border-radius: 50%;
          background: radial-gradient(circle, rgba(46,107,80,.10), transparent 68%);
        }

        .nf-code {
          font-family: var(--font-cormorant), 'Cormorant Garamond', serif;
          font-size: clamp(56px, 12vw, 88px); font-weight: 600; line-height: 1;
          color: var(--accent); letter-spacing: .06em;
          /* the clover's stem trails into the bottom of its slot — pull the number up to close the gap */
          margin: -18px 0 -2px;
        }

        .nf-title {
          font-family: var(--font-cormorant), serif; font-size: clamp(1.6rem, 5vw, 2.1rem);
          font-weight: 600; color: var(--text-primary); line-height: 1.25;
        }
        .nf-body { font-size: 14.5px; line-height: 1.65; color: var(--text-secondary); max-width: 430px; }

        .nf-path {
          display: flex; align-items: center; gap: 9px; flex-wrap: wrap; justify-content: center;
          max-width: 100%; margin-top: 2px; padding: 8px 14px; border-radius: 12px;
          background: var(--bg-card); border: 1px dashed var(--border);
        }
        .nf-path-label { font-size: 11px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--text-secondary); }
        .nf-path-value {
          font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 12.5px; color: var(--accent);
          max-width: 100%; overflow-wrap: anywhere;
        }

        .nf-actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; margin-top: 10px; }
        .nf-btn {
          display: inline-flex; align-items: center; justify-content: center; min-width: 148px;
          padding: 12px 22px; border-radius: 13px; font-size: 14px; font-weight: 700;
          cursor: pointer; text-decoration: none; border: 1px solid transparent;
          transition: transform .14s, box-shadow .18s, background .15s;
        }
        .nf-btn.primary { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; box-shadow: 0 6px 18px rgba(28,63,42,.24); }
        .nf-btn.primary:hover { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(28,63,42,.3); }
        .nf-btn.ghost { background: var(--bg-card); color: var(--accent); border-color: var(--accent-hover); }
        .nf-btn.ghost:hover { background: var(--accent-glow); }

        .nf-quick { display: flex; flex-direction: column; align-items: center; gap: 8px; margin-top: 14px; }
        .nf-quick-h { font-size: 11.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-secondary); }
        .nf-quick-links { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
        .nf-link {
          font-size: 13px; font-weight: 600; color: var(--accent); text-decoration: none;
          padding: 7px 14px; border-radius: 20px; background: var(--accent-glow); transition: background .15s;
        }
        .nf-link:hover { background: rgba(28,63,42,.16); }
      `}</style>
    </div>
  )
}
