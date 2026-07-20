import { defineRouting } from 'next-intl/routing'
import { ENABLED_LOCALES, DEFAULT_LOCALE } from './config'

// SEO Phase 5 — URL-based locales for PUBLIC pages only.
//
// Design (docs/seo-implementation-plan.md § Phase 5), decided and not to be relitigated:
//   • localePrefix: 'as-needed' — the default locale (en) stays UNPREFIXED, so every existing URL
//     survives verbatim (/browse stays /browse); the other 21 locales get a /{locale} prefix
//     (/fa/browse, /de/…). Public pages only.
//   • localeDetection: false — NEVER auto-redirect '/' based on the NEXT_LOCALE cookie or the
//     Accept-Language header. Google explicitly warns against Accept-Language redirects for crawlers;
//     instead we serve the default and let the visitor switch (the LocaleSwitcher navigates to the
//     prefixed URL *and* sets the cookie — Phase 5a-2/5d). A crawler always sees the same default page.
//
// Only the public [locale] segment (app/[locale]/…) is routed through this. The authed app stays
// cookie-based and unprefixed — it is noindex, so a URL locale buys nothing there. proxy.ts runs this
// middleware ONLY for the localized public paths; i18n/request.ts resolves the locale from the URL
// segment there and from the cookie everywhere else.
export const routing = defineRouting({
  locales: ENABLED_LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  localePrefix: 'as-needed',
  localeDetection: false,
})
