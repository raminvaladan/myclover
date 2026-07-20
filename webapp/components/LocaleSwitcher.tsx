'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useRouter as useIntlRouter, usePathname as useIntlPathname } from '@/i18n/navigation'
import { enabledLocaleMetas, LOCALE_COOKIE } from '@/i18n/config'

// English names so the list stays searchable even when the UI is in a script the
// user can't read (type "japanese" or "ja" while stuck in 日本語). Not shown as a
// label when it would just repeat the native name (e.g. English/Deutsch).
const EN_NAME: Record<string, string> = {
  en: 'English', fa: 'Persian', ar: 'Arabic', he: 'Hebrew', de: 'German',
  fr: 'French', it: 'Italian', es: 'Spanish', 'pt-BR': 'Portuguese · Brazil',
  'pt-PT': 'Portuguese · Portugal', ro: 'Romanian', tr: 'Turkish', vi: 'Vietnamese',
  ru: 'Russian', uk: 'Ukrainian', bg: 'Bulgarian', el: 'Greek',
  'zh-CN': 'Chinese · China', 'zh-SG': 'Chinese · Singapore', 'zh-TW': 'Chinese · Taiwan',
  ja: 'Japanese', ko: 'Korean', th: 'Thai', hi: 'Hindi', hy: 'Armenian', ka: 'Georgian',
}

// Short tile text: region for compound codes (pt-BR → BR, zh-CN → CN), else the code.
function badge(code: string): string {
  return (code.includes('-') ? code.split('-')[1] : code).toUpperCase()
}

/**
 * Language picker — a custom, theme-matched dropdown (not a native <select>, which
 * can't style its option list). Trigger is a glassy pill; the panel is portaled to
 * <body> so no header/overflow can clip it, and offers type-to-filter search +
 * full keyboard control. Writes the chosen locale to a cookie and refreshes so the
 * server re-renders. Scales automatically as locales are enabled in i18n/config.ts.
 */
export default function LocaleSwitcher({ className, urlMode, dark }: { className?: string; urlMode?: boolean; dark?: boolean }) {
  const locale = useLocale()
  const t = useTranslations('common')
  const router = useRouter()
  const intlRouter = useIntlRouter()
  const intlPathname = useIntlPathname()
  const [pending, startTransition] = useTransition()
  const locales = enabledLocaleMetas()
  const current = locales.find((l) => l.code === locale) ?? locales[0]

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hi, setHi] = useState(0) // keyboard-highlighted index into `filtered`
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null)

  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return locales
    return locales.filter(
      (l) =>
        l.label.toLowerCase().includes(q) ||
        (EN_NAME[l.code] ?? '').toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q),
    )
  }, [query, locales])

  function reposition() {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const width = Math.max(256, r.width)
    let left = r.right - width // right-align to the trigger
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) // clamp to viewport
    setPos({ top: Math.round(r.bottom + 8), left: Math.round(left), width })
  }

  function openMenu() {
    reposition()
    setQuery('')
    setHi(Math.max(0, locales.findIndex((l) => l.code === locale)))
    setOpen(true)
  }

  function choose(code: string) {
    // Always set the cookie so the authed app (still cookie-based) stays in sync with the choice.
    document.cookie = `${LOCALE_COOKIE}=${code};path=/;max-age=31536000;samesite=lax`
    setOpen(false)
    if (code === locale) return
    startTransition(() => {
      // On public [locale] pages (urlMode), navigate to the same path under the new locale so the URL
      // carries the language (and en drops its prefix). Elsewhere (the cookie-based authed app) just
      // re-render — a URL navigation there would prefix a route that has no [locale] variant.
      if (urlMode) intlRouter.replace(intlPathname, { locale: code })
      else router.refresh()
    })
  }

  // While open: focus search, close on outside click / Escape, keep panel pinned.
  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    const onDown = (e: MouseEvent) => {
      const n = e.target as Node
      if (!wrapRef.current?.contains(n) && !panelRef.current?.contains(n)) setOpen(false)
    }
    const onMove = () => reposition()
    document.addEventListener('mousedown', onDown)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [open])

  // Keep the highlight in range and scrolled into view.
  useEffect(() => {
    setHi((i) => Math.min(i, Math.max(0, filtered.length - 1)))
  }, [filtered.length])
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>(`[data-idx="${hi}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [hi, open])

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(i + 1, filtered.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); const l = filtered[hi]; if (l) choose(l.code) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current?.focus() }
  }

  return (
    <div ref={wrapRef} className={`lc${dark ? ' lc--dark' : ''}${className ? ` ${className}` : ''}`} data-open={open} data-pending={pending}>
      <button
        ref={btnRef}
        type="button"
        className="lc-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('language')}
        disabled={pending}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <svg className="lc-globe" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
        </svg>
        <span className="lc-cur">{current?.label}</span>
        <svg className="lc-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && pos && createPortal(
        <div
          ref={panelRef}
          className={`lc-panel${dark ? ' lc-panel--dark' : ''}`}
          role="listbox"
          aria-label={t('language')}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          <div className="lc-head">
            <div className="lc-title"><span aria-hidden="true">🍀</span>{t('language')}</div>
            <div className="lc-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" /><path d="m21 21-4.35-4.35" />
              </svg>
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setHi(0) }}
                onKeyDown={onKey}
                placeholder={t('search')}
                aria-label={t('search')}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="lc-list">
            {filtered.map((l, i) => {
              const active = l.code === locale
              const en = EN_NAME[l.code]
              const showEn = en && en.toLowerCase() !== l.label.toLowerCase()
              return (
                <button
                  key={l.code}
                  type="button"
                  data-idx={i}
                  role="option"
                  aria-selected={active}
                  className={`lc-opt${active ? ' is-active' : ''}${i === hi ? ' is-hi' : ''}`}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => choose(l.code)}
                >
                  <span className="lc-badge">{badge(l.code)}</span>
                  <span className="lc-text">
                    <span className="lc-native">{l.label}</span>
                    {showEn && <span className="lc-en">{en}</span>}
                  </span>
                  {active && (
                    <svg className="lc-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              )
            })}
            {filtered.length === 0 && (
              <div className="lc-empty" aria-live="polite">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m21 21-4.35-4.35" />
                </svg>
                <span>“{query}”</span>
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
