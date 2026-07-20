import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { localizedAlternates } from '@/lib/seo/hreflang'
import BecomeCreatorClient from './BecomeCreatorClient'

// Thin server wrapper around the interactive client page (SEO Phase 5b): a 'use client' file cannot
// export generateMetadata, so the localized title + hreflang cluster live here and the whole form UI
// stays in BecomeCreatorClient. The page is public and in the sitemap, so it earns a real canonical.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'creatorAccess' })
  // Localized title from the page's own copy; self-canonical per locale + 22-locale hreflang (+ x-default → en).
  return {
    title: t('title'),
    alternates: localizedAlternates(locale, '/become-creator'),
  }
}

export default function BecomeCreatorPage() {
  return <BecomeCreatorClient />
}
