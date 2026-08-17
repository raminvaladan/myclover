'use client'

import { useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { COUNTRY_CODES, countryName, flagClass } from '@/lib/countries'
import { normalizeCoverage } from '@/lib/marketplace/products'
import { labelStyle, hintStyle, errorStyle, fieldStyle } from './formStyles'

/**
 * MY CLOVER — where a product can be shipped (marketplace M2).
 *
 * ── Why this control is not a nice-to-have ──────────────────────────────────────────────────────
 * P2 gates ticket purchase on the ticket OWNER's country being inside this coverage (the owner, not
 * the payer — a gift is bought by one person for another). So what a seller picks here decides who
 * is allowed to enter their lottery at all. Two consequences shaped the UI:
 *
 *   1. **Empty coverage is refused, loudly.** A product that ships nowhere has no possible
 *      legitimate winner. The schema refuses it (`products_coverage_not_empty`); this says so first,
 *      in the seller's own language, instead of letting them meet a 500 on submit.
 *   2. **Worldwide DOMINATES, and the list is kept.** Turning worldwide on does not clear the
 *      countries — toggling it back restores them. That is only safe because `productShipsTo()`
 *      never reads both at once.
 *
 * Country names come from `Intl.DisplayNames` (so the list is in the app's active language for
 * free) and flags from the self-hosted flag-icons sprite, matching `CountrySelect`.
 */
export default function ShippingCoverage({
  shipsWorldwide, shipsTo, onChange, disabled, showError,
}: {
  shipsWorldwide: boolean
  shipsTo: string[]
  onChange: (next: { shipsWorldwide: boolean; shipsTo: string[] }) => void
  disabled?: boolean
  /** Render the "ships nowhere" message. The parent owns when to start nagging. */
  showError?: boolean
}) {
  const t = useTranslations('marketplace')
  const locale = useLocale()
  const [query, setQuery] = useState('')

  // Localise + sort once per locale, exactly as CountrySelect does.
  const countries = useMemo(() => {
    const list = COUNTRY_CODES.map((code) => ({
      code, name: countryName(code, locale), en: countryName(code, 'en'),
    }))
    return list.sort((a, b) => a.name.localeCompare(b.name, locale))
  }, [locale])

  const selected = useMemo(() => new Set(normalizeCoverage(shipsTo)), [shipsTo])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return countries
    return countries.filter(
      (c) => c.name.toLowerCase().includes(q) || c.en.toLowerCase().includes(q) || c.code.toLowerCase() === q,
    )
  }, [countries, query])

  const toggle = (code: string) => {
    const next = new Set(selected)
    if (next.has(code)) next.delete(code)
    else next.add(code)
    onChange({ shipsWorldwide, shipsTo: normalizeCoverage([...next]) })
  }

  const empty = !shipsWorldwide && selected.size === 0

  return (
    <div>
      <label style={labelStyle}>{t('coverage.label')}</label>

      {/* Worldwide — a real checkbox, so the label click, the keyboard and a screen reader all work
          without a single line of handler code. */}
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: disabled ? 'default' : 'pointer' }}>
        <input
          type="checkbox"
          checked={shipsWorldwide}
          disabled={disabled}
          onChange={(e) => onChange({ shipsWorldwide: e.target.checked, shipsTo })}
          style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
        />
        <span style={{ fontSize: 14, color: 'var(--text-primary)' }}>{t('coverage.worldwide')}</span>
      </label>
      <p style={hintStyle}>{t('coverage.worldwideHint')}</p>

      {!shipsWorldwide && (
        <div style={{ marginTop: 14 }}>
          {/* Selected chips first: the answer to "where does this ship?" should be readable without
              scrolling a 240-row list looking for ticks. */}
          {selected.size > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {[...selected].map((code) => (
                <button
                  key={code}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggle(code)}
                  aria-label={t('coverage.remove', { country: countryName(code, locale) })}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5,
                    background: 'var(--bg-input)', border: '1px solid var(--border)',
                    color: 'var(--text-primary)', borderRadius: 999, padding: '5px 10px',
                    cursor: disabled ? 'default' : 'pointer',
                  }}
                >
                  <span className={flagClass(code)} style={{ width: 16, height: 12, flexShrink: 0 }} />
                  {countryName(code, locale)}
                  <span aria-hidden="true" style={{ opacity: .6 }}>✕</span>
                </button>
              ))}
            </div>
          )}

          <input
            type="text"
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('coverage.searchPlaceholder')}
            aria-label={t('coverage.searchPlaceholder')}
            style={fieldStyle}
          />

          <div
            role="group"
            aria-label={t('coverage.label')}
            style={{
              marginTop: 8, maxHeight: 220, overflowY: 'auto',
              border: '1px solid var(--border)', borderRadius: 12, padding: 6,
            }}
          >
            {filtered.length === 0 && (
              <p style={{ ...hintStyle, margin: '8px 10px' }}>{t('coverage.noResults')}</p>
            )}
            {filtered.map((c) => (
              <label
                key={c.code}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px',
                  borderRadius: 8, cursor: disabled ? 'default' : 'pointer', fontSize: 14,
                  color: 'var(--text-primary)',
                }}
              >
                <input
                  type="checkbox"
                  checked={selected.has(c.code)}
                  disabled={disabled}
                  onChange={() => toggle(c.code)}
                  style={{ width: 15, height: 15, accentColor: 'var(--accent)' }}
                />
                <span className={flagClass(c.code)} style={{ width: 18, height: 13, flexShrink: 0 }} />
                <span>{c.name}</span>
              </label>
            ))}
          </div>

          <p style={hintStyle}>{t('coverage.selected', { count: selected.size })}</p>
        </div>
      )}

      {showError && empty && <p style={errorStyle}>{t('errors.coverage')}</p>}
    </div>
  )
}
