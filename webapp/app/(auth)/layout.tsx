import type { Metadata } from 'next'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import LocaleSwitcher from '@/components/LocaleSwitcher'
import './auth.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.
// The showcase aside reuses the fully-translated `landing` namespace (all 22 locales),
// so it adds no new i18n keys.

// Auth doorways (login/register/forgot/reset/onboarding) are functional pages, not
// content. Keep them crawlable so Google can follow links inward, but out of the
// index — this applies to every route in the (auth) group.
export const metadata: Metadata = {
  robots: { index: false, follow: true },
}

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('landing')

  return (
    <div className="au">
      <div className="au-topbar">
        <LocaleSwitcher />
      </div>

      <div className="au-aurora" aria-hidden="true">
        <span className="au-blob au-blob-1" />
        <span className="au-blob au-blob-2" />
      </div>
      <div className="au-grain" aria-hidden="true" />

      <div className="au-split">
        {/* ── left: brand showcase ── */}
        <aside className="au-aside">
          <span className="au-orb" aria-hidden="true" />

          <Link href="/" className="au-brand">
            <img src="/logo-green.png" alt="" className="au-brand-mark" width={34} height={34} />
            <span className="au-brand-name">MY CLOVER</span>
          </Link>

          <span className="au-aside-eyebrow">
            <span className="au-live-dot" aria-hidden="true" />
            {t('hero.eyebrow')}
          </span>

          <h2 className="au-aside-title">
            <span className="au-aside-line"><span>{t('hero.title1')}</span></span>
            <span className="au-aside-line"><span>{t('hero.title2')}</span></span>
            <span className="au-aside-line"><em>{t('hero.title3')}</em></span>
          </h2>

          <ul className="au-feats">
            <li className="au-feat">
              <span className="au-feat-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </span>
              {t('features.hostTitle')}
            </li>
            <li className="au-feat">
              <span className="au-feat-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2l2.4 5.2L20 8l-4 4 1 6-5-2.8L7 18l1-6-4-4 5.6-.8z" />
                </svg>
              </span>
              {t('features.fairTitle')}
            </li>
            <li className="au-feat">
              <span className="au-feat-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
              </span>
              {t('features.instantTitle')}
            </li>
          </ul>

          <span className="au-aside-spacer" aria-hidden="true" />

          <div className="au-tron">
            <span className="au-tron-ico" aria-hidden="true">
              <img src="/icons/tron.png" alt="" width={34} height={34} />
            </span>
            <span className="au-tron-txt">
              <b>{t('badges.tronTitle')}</b>
              <small>{t('badges.tronSub')}</small>
            </span>
          </div>
        </aside>

        {/* ── right: form ── */}
        <main className="au-main">
          <Link href="/" className="au-brand-mobile">
            <img src="/logo-green.png" alt="" width={32} height={32} />
            <span>MY CLOVER</span>
          </Link>
          {children}
        </main>
      </div>
    </div>
  )
}
