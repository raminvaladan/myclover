import { notFound } from 'next/navigation'
import { isEnabled } from '@/i18n/config'

// The public localized segment (SEO Phase 5). Every PUBLIC page lives under here so its locale is
// resolved from the URL /{locale} prefix (en stays unprefixed via localePrefix:'as-needed').
//
// This is a thin pass-through on purpose: the root app/layout.tsx already owns <html>/<body>, the
// fonts, the umami script and NextIntlClientProvider, and it already sets <html lang> from the
// resolved locale via getLocale(). All this layout adds is a guard — a stray /xx/… where xx is not an
// enabled locale must 404, not render English content at a junk URL (which would be duplicate content
// for a crawler). next-intl's middleware already rejects unknown prefixes, but this is the belt-and-
// braces check at the segment itself.
export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!isEnabled(locale)) notFound()
  return children
}
