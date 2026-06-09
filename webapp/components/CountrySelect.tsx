'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocale, useTranslations } from 'next-intl'
import { COUNTRY_CODES, countryName, flagClass } from '@/lib/countries'
// flag-icons CSS is imported once globally in app/layout.tsx (covers auth + admin).

interface CountrySelectProps {
  /** Selected ISO 3166-1 alpha-2 code, or '' when nothing is chosen. */
  value: string
  onChange: (code: string) => void
  /** Trigger text shown when nothing is selected. */
  placeholder: string
  /** Accessible name for the control + listbox. */
  ariaLabel: string
  invalid?: boolean
  id?: string
}

/**
 * Country picker — a custom, theme-matched dropdown (not a native <select>, which
 * can't render flag images in its option list). Mirrors LocaleSwitcher: a button
 * trigger styled like the auth inputs, a panel portaled to <body> (so the auth card's
 * overflow can't clip it), type-to-filter search over the localised name + English
 * name + code, and full keyboard control. Country names come from Intl.DisplayNames
 * (localised into the active app language) and flags from flag-icons.
 */
export default function CountrySelect({
  value, onChange, placeholder, ariaLabel, invalid, id,
}: CountrySelectProps) {
  const locale = useLocale()
  const t = useTranslations('common')

  // Localise + sort the list once per locale.
  const countries = useMemo(() => {
    const list = COUNTRY_CODES.map((code) => ({
      code,
      name: countryName(code, locale),
      en: countryName(code, 'en'),
    }))
    return list.sort((a, b) => a.name.localeCompare(b.name, locale))
  }, [locale])

  const current = countries.find((c) => c.code === value) ?? null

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
    if (!q) return countries
    return countries.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.en.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q),
    )
  }, [query, countries])

  function reposition() {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return
    const width = r.width
    let left = r.left
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) // clamp to viewport
    setPos({ top: Math.round(r.bottom + 8), left: Math.round(left), width })
  }

  function openMenu() {
    reposition()
    setQuery('')
    setHi(Math.max(0, filtered.findIndex((c) => c.code === value)))
    setOpen(true)
  }

  function choose(code: string) {
    onChange(code)
    setOpen(false)
    btnRef.current?.focus()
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
    else if (e.key === 'Enter') { e.preventDefault(); const c = filtered[hi]; if (c) choose(c.code) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current?.focus() }
  }

  return (
    <div ref={wrapRef} className="cs" data-open={open}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`cs-trigger${invalid ? ' cs-trigger--err' : ''}${current ? '' : ' is-empty'}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {current ? (
          <>
            <span className={`cs-flag ${flagClass(current.code)}`} aria-hidden="true" />
            <span className="cs-cur">{current.name}</span>
          </>
        ) : (
          <span className="cs-ph">{placeholder}</span>
        )}
        <svg className="cs-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && pos && createPortal(
        <div
          ref={panelRef}
          className="cs-panel"
          role="listbox"
          aria-label={ariaLabel}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          <div className="cs-head">
            <div className="cs-search">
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

          <div className="cs-list">
            {filtered.map((c, i) => {
              const active = c.code === value
              return (
                <button
                  key={c.code}
                  type="button"
                  data-idx={i}
                  role="option"
                  aria-selected={active}
                  className={`cs-opt${active ? ' is-active' : ''}${i === hi ? ' is-hi' : ''}`}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => choose(c.code)}
                >
                  <span className={`cs-flag ${flagClass(c.code)}`} aria-hidden="true" />
                  <span className="cs-name">{c.name}</span>
                  {active && (
                    <svg className="cs-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              )
            })}
            {filtered.length === 0 && (
              <div className="cs-empty" aria-live="polite">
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
