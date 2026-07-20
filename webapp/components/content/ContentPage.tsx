'use client'

// Shared chrome for the public explainer pages /how-it-works and /faq (SEO Phase 7). Mirrors the
// legal pages exactly (same legal.css) — brand top bar, hero, a sticky scroll-spy table of contents,
// the document body, and a footer — so the two content families read as one system. The prose itself
// is passed in as `children` by each page (server-rendered, English; the page lives under [locale]
// only for the canonical/hreflang cluster, just like /terms and /privacy).

import { useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import LocaleSwitcher from '@/components/LocaleSwitcher'

type TocItem = { id: string; title: string }

export default function ContentPage({
  current,
  title,
  titleEm,
  lede,
  updated,
  toc,
  children,
}: {
  current: 'how' | 'faq'
  title: string
  titleEm?: string
  lede: string
  updated?: string
  toc: TocItem[]
  children: React.ReactNode
}) {
  const [active, setActive] = useState(toc[0]?.id ?? '')
  // Locale prefix keeps the chrome links (home / how-it-works / faq / browse) on the visitor's locale.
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
        <nav className="legal-switch" aria-label="Guides">
          <a href={`${lp}/how-it-works`} className={current === 'how' ? 'is-current' : ''}>How it works</a>
          <a href={`${lp}/faq`} className={current === 'faq' ? 'is-current' : ''}>FAQ</a>
        </nav>
        <LocaleSwitcher urlMode />
      </header>

      <div className="legal-shell">
        <div className="legal-hero">
          <div className="legal-eyebrow"><span className="dot" />Guide</div>
          <h1>{title} {titleEm ? <em>{titleEm}</em> : null}</h1>
          <p className="legal-lede">{lede}</p>
          {updated ? <div className="legal-meta">Last updated: {updated}</div> : null}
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
            <a href={`${lp}/how-it-works`}>How it works</a>
            <a href={`${lp}/faq`}>FAQ</a>
            <a href={`${lp}/browse`}>Browse</a>
            <a href="mailto:support@myclover.win">Contact</a>
          </nav>
          <p className="legal-copy">© 2026 MY CLOVER · myclover.win</p>
        </footer>
      </div>
    </div>
  )
}
