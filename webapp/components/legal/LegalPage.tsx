'use client'

// Shared chrome for the /terms and /privacy pages: brand top bar, hero, a
// sticky table of contents with scroll-spy, the document body, and a footer.
// The legal copy itself is passed in as `children` by each page (server-rendered).

import { useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import LocaleSwitcher from '@/components/LocaleSwitcher'

type TocItem = { id: string; title: string }

export default function LegalPage({
  kind,
  title,
  titleEm,
  lede,
  updated,
  toc,
  children,
}: {
  kind: 'terms' | 'privacy'
  title: string
  titleEm?: string
  lede: string
  updated: string
  toc: TocItem[]
  children: React.ReactNode
}) {
  const [active, setActive] = useState(toc[0]?.id ?? '')
  // Locale prefix for the legal nav/footer links (SEO Phase 5a-2): keep terms↔privacy↔home on the
  // visitor's locale. (The inline prose cross-links inside each page's copy are left unprefixed —
  // low-traffic legal text; not worth threading the locale through the module-const sections.)
  const lp = localePrefix(useLocale())

  useEffect(() => {
    const els = toc
      .map((t) => document.getElementById(t.id))
      .filter((el): el is HTMLElement => el !== null)
    if (!els.length) return
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) setActive(visible[0].target.id)
      },
      { rootMargin: '-15% 0px -75% 0px', threshold: 0 },
    )
    els.forEach((el) => obs.observe(el))
    return () => obs.disconnect()
  }, [toc])

  return (
    <div className="legal">
      <header className="legal-topbar">
        <a href={`${lp}/`} className="legal-logo">
          <img src="/logo-green.png" alt="" width={26} height={26} />
          <span>MY CLOVER</span>
        </a>
        <nav className="legal-switch" aria-label="Legal pages">
          <a href={`${lp}/terms`} className={kind === 'terms' ? 'is-current' : ''}>Terms</a>
          <a href={`${lp}/privacy`} className={kind === 'privacy' ? 'is-current' : ''}>Privacy</a>
        </nav>
        <LocaleSwitcher urlMode />
      </header>

      <div className="legal-shell">
        <div className="legal-hero">
          <div className="legal-eyebrow"><span className="dot" />Legal</div>
          <h1>{title} {titleEm ? <em>{titleEm}</em> : null}</h1>
          <p className="legal-lede">{lede}</p>
          <div className="legal-meta">Last updated: {updated}</div>
        </div>

        <div className="legal-body">
          <nav className="legal-toc" aria-label="On this page">
            <p className="legal-toc-title">On this page</p>
            <ol>
              {toc.map((t) => (
                <li key={t.id}>
                  <a href={`#${t.id}`} className={active === t.id ? 'is-active' : ''}>
                    {t.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <article className="legal-doc">{children}</article>
        </div>

        <footer className="legal-footer">
          <nav>
            <a href={`${lp}/`}>Home</a>
            <a href={`${lp}/terms`}>Terms</a>
            <a href={`${lp}/privacy`}>Privacy</a>
            <a href="mailto:support@myclover.win">Contact</a>
          </nav>
          <p className="legal-copy">© 2026 MY CLOVER · myclover.win</p>
        </footer>
      </div>
    </div>
  )
}
