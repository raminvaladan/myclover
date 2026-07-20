// Central i18n configuration for the webapp.
// Full plan + locale matrix: docs/i18n-plan.md
//
// NOTE: the app renders LTR-only — full RTL layout mirroring was dropped (too much
// UI rework). RTL-script locales (fa/ar/he) are translated in place; the `dir` field
// below is kept as script metadata only and is NOT applied to <html> (layout.tsx
// hardcodes dir="ltr"). Persian font is selected by `lang` in globals.css.
// A locale becomes *selectable* once listed in ENABLED_LOCALES AND it has a
// complete messages/<code>.json file.

export type Dir = 'ltr' | 'rtl'

export interface LocaleMeta {
  code: string
  /** Native name shown in the language switcher. */
  label: string
  dir: Dir
}

export const ALL_LOCALES: LocaleMeta[] = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'fa', label: 'فارسی', dir: 'rtl' },
  { code: 'ar', label: 'العربية', dir: 'rtl' },
  { code: 'he', label: 'עברית', dir: 'rtl' },
  { code: 'de', label: 'Deutsch', dir: 'ltr' },
  { code: 'fr', label: 'Français', dir: 'ltr' },
  { code: 'it', label: 'Italiano', dir: 'ltr' },
  { code: 'es', label: 'Español', dir: 'ltr' },
  { code: 'pt-BR', label: 'Português (BR)', dir: 'ltr' },
  { code: 'pt-PT', label: 'Português (PT)', dir: 'ltr' },
  { code: 'ro', label: 'Română', dir: 'ltr' },
  { code: 'tr', label: 'Türkçe', dir: 'ltr' },
  { code: 'vi', label: 'Tiếng Việt', dir: 'ltr' },
  { code: 'ru', label: 'Русский', dir: 'ltr' },
  { code: 'uk', label: 'Українська', dir: 'ltr' },
  { code: 'bg', label: 'Български', dir: 'ltr' },
  { code: 'el', label: 'Ελληνικά', dir: 'ltr' },
  { code: 'zh-CN', label: '简体中文', dir: 'ltr' },
  { code: 'zh-SG', label: '华语（新加坡）', dir: 'ltr' },
  { code: 'zh-TW', label: '繁體中文', dir: 'ltr' },
  { code: 'ja', label: '日本語', dir: 'ltr' },
  { code: 'ko', label: '한국어', dir: 'ltr' },
  { code: 'th', label: 'ไทย', dir: 'ltr' },
  { code: 'hi', label: 'हिन्दी', dir: 'ltr' },
  { code: 'hy', label: 'Հայերեն', dir: 'ltr' },
  { code: 'ka', label: 'ქართული', dir: 'ltr' },
]

// Shipped locales (have a complete messages file). Phase 0 ships en + fa;
// more are added per docs/i18n-plan.md Phase 6 (batch 1: ar + he; batch 2: de + fr;
// batch 3: it + ro; batch 4: tr + es; batch 5: pt-BR + pt-PT; batch 6: ru + uk;
// batch 7: bg + el; batch 8: zh-CN + zh-SG; batch 9: ja + ko). bg/ru/uk reuse Geist's
// cyrillic subset; el loads Noto Sans (greek); zh-CN + zh-SG (Simplified Chinese — Singapore
// variant in place of Taiwan) load Noto Sans SC; ja loads Noto Sans JP, ko loads Noto Sans KR
// (both variable CJK fonts — Kana/Kanji/Hangul via unicode-range). batch 10: th + hi — th loads
// Noto Sans Thai (subset 'thai'), hi loads Noto Sans Devanagari (subset 'devanagari'); both are
// variable fonts with NAMED script subsets (unlike CJK). zh-TW (Traditional) is deferred for a
// later batch. Note: vi (Vietnamese) was swapped out of batch 4 because Geist has no `vietnamese`
// subset — deferred until a vi-capable font is wired.
export const ENABLED_LOCALES = ['en', 'fa', 'ar', 'he', 'de', 'fr', 'it', 'ro', 'tr', 'es', 'pt-BR', 'pt-PT', 'ru', 'uk', 'bg', 'el', 'zh-CN', 'zh-SG', 'ja', 'ko', 'th', 'hi'] as const
export type EnabledLocale = (typeof ENABLED_LOCALES)[number]

export const DEFAULT_LOCALE: EnabledLocale = 'en'

/** Cookie that stores the user's chosen locale (no URL prefix — see plan). */
export const LOCALE_COOKIE = 'NEXT_LOCALE'

const META_BY_CODE = new Map(ALL_LOCALES.map((l) => [l.code, l]))

export function localeMeta(code: string): LocaleMeta {
  return META_BY_CODE.get(code) ?? META_BY_CODE.get(DEFAULT_LOCALE)!
}

export function dirFor(code: string): Dir {
  return localeMeta(code).dir
}

export function isEnabled(code: string | undefined | null): code is EnabledLocale {
  return !!code && (ENABLED_LOCALES as readonly string[]).includes(code)
}

// URL prefix for a locale: '' for the default (en is unprefixed under localePrefix:'as-needed'),
// '/<code>' otherwise. Use it to build locale-sticky links to PUBLIC pages by hand — a plain
// `<a href={`${localePrefix(locale)}/lottery/${id}`}>` or `router.push(`${lp}/u/${name}`)` keeps the
// visitor on their locale. Do NOT prefix /login, /register or authed routes: those stay unprefixed +
// cookie-based (they live outside app/[locale]/), so `${lp}/login` would 404. (SEO Phase 5a-2.)
export function localePrefix(locale: string): string {
  return locale === DEFAULT_LOCALE ? '' : `/${locale}`
}

export function enabledLocaleMetas(): LocaleMeta[] {
  return ENABLED_LOCALES.map((c) => localeMeta(c))
}
