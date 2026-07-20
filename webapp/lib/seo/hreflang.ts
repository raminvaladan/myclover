import type { Metadata } from 'next'
import { SITE_URL } from '@/lib/site'
import { ENABLED_LOCALES, localePrefix } from '@/i18n/config'

/**
 * Canonical + hreflang alternates for a PUBLIC page (SEO Phase 5b).
 *
 * `path` is the locale-AGNOSTIC path: '' for the landing, '/browse', `/lottery/${id}`, … — a leading
 * slash and NO locale prefix. Produces:
 *   - canonical: the CURRENT locale's own URL (self-canonical — each locale variant is its own page).
 *   - languages: every enabled locale → its URL (en stays unprefixed under localePrefix:'as-needed'),
 *     plus `x-default` → the en URL. This is the hreflang cluster that ties the 22 locale variants
 *     together so Google serves the right language and consolidates ranking signals across them.
 *
 * Next emits these as <link rel="canonical"> + <link rel="alternate" hreflang="…"> in <head>.
 */
/**
 * The hreflang → URL map for a locale-agnostic `path`: every enabled locale (en unprefixed) plus
 * `x-default` → the en URL. Shared by the page <head> alternates (localizedAlternates) and the
 * sitemap per-URL alternates (app/sitemap.ts, SEO Phase 5c), so the two never drift.
 */
export function hreflangLanguages(path: string): Record<string, string> {
  const languages: Record<string, string> = {}
  for (const l of ENABLED_LOCALES) {
    languages[l] = `${SITE_URL}${localePrefix(l)}${path}`
  }
  // x-default points at the unprefixed default (en) — the page served when no locale matches.
  languages['x-default'] = `${SITE_URL}${path}`
  return languages
}

export function localizedAlternates(locale: string, path: string): NonNullable<Metadata['alternates']> {
  return {
    canonical: `${SITE_URL}${localePrefix(locale)}${path}`,
    languages: hreflangLanguages(path),
  }
}
