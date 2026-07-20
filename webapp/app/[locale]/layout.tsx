import { notFound } from 'next/navigation'
import { NextIntlClientProvider } from 'next-intl'
import { getMessages } from 'next-intl/server'
import { isEnabled } from '@/i18n/config'

// The public localized segment (SEO Phase 5). Every PUBLIC page lives under here so its locale is
// resolved from the URL /{locale} prefix (en stays unprefixed via localePrefix:'as-needed').
//
// The root app/layout.tsx owns <html>/<body>, the fonts, the umami script and a NextIntlClientProvider
// (for the cookie-based authed app). But that root provider sits ABOVE this [locale] segment, so it does
// NOT re-render on a *client-side* locale switch (e.g. the public LocaleSwitcher soft-navigating /→/fa).
// Its context would keep the initial locale (en), which broke the switcher two ways: it showed the wrong
// current language, and — because next-intl's usePathname strips the prefix using the stale context
// locale — a second switch APPENDED instead of replaced the prefix (/fa → /ar/fa → 404).
//
// Fixing it here: bind a NextIntlClientProvider to the URL locale. This layout re-renders whenever the
// [locale] param changes, so public client components (useLocale()/usePathname()) always read a fresh
// locale. next-intl allows nesting; the inner provider overrides the root one for this subtree. The
// isEnabled guard also stays — a stray /xx/… where xx is not an enabled locale must 404, not render
// English content at a junk URL (duplicate content for a crawler).
export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!isEnabled(locale)) notFound()
  // Resolved to the URL locale on [locale] routes by i18n/request.ts (requestLocale from the middleware).
  const messages = await getMessages()
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  )
}
