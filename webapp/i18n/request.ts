import { cookies } from 'next/headers'
import { getRequestConfig } from 'next-intl/server'
import { DEFAULT_LOCALE, LOCALE_COOKIE, isEnabled } from './config'

// Locale resolution for BOTH routing modes (SEO Phase 5):
//   • PUBLIC pages under app/[locale]/…  → the locale comes from the URL segment, which next-intl
//     hands us as `requestLocale` (driven by the routing middleware composed into proxy.ts).
//   • The authed app (cookie-based, unprefixed) → `requestLocale` is undefined, so fall back to the
//     NEXT_LOCALE cookie, then the default. This preserves the exact pre-Phase-5 behavior everywhere
//     outside the [locale] segment.
export default getRequestConfig(async ({ requestLocale }) => {
  const fromUrl = await requestLocale
  let locale = isEnabled(fromUrl) ? fromUrl : undefined

  if (!locale) {
    const cookieStore = await cookies()
    const fromCookie = cookieStore.get(LOCALE_COOKIE)?.value
    locale = isEnabled(fromCookie) ? fromCookie : DEFAULT_LOCALE
  }

  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  }
})
