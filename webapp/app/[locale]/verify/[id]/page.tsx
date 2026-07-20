import type { Metadata } from 'next'
import { Suspense } from 'react'
import { notFound } from 'next/navigation'
import { getVerifySnapshot } from '@/lib/seo/snapshots'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { verifyJsonLd } from '@/lib/seo/jsonld'
import VerifyClient from './VerifyClient'
import SsrVerifyHero from './SsrVerifyHero'

type Params = { params: Promise<{ locale: string; id: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, id } = await params
  const snap = await getVerifySnapshot(id)
  // Unknown id → not-found metadata (noindex). The status stays 200 (a soft 404) because this app's
  // async root layout streams the shell before notFound() can set the header — noindex keeps it out
  // of the index regardless.
  if (!snap) return { title: 'Draw not found', robots: { index: false, follow: false } }

  const title = `Verify draw — ${snap.title}`
  const description = `Independently verify the provably-fair draw of “${snap.title}” on MY CLOVER — recompute the winners from the public seeds and an on-chain TRON block beacon.`.slice(0, 155)
  // Self-canonical per locale + 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
  const alternates = localizedAlternates(locale, `/verify/${snap.id}`)
  const canonical = alternates.canonical as string

  return {
    title,
    description,
    alternates,
    robots: snap.verifiable ? undefined : { index: false, follow: true },
    openGraph: { title, description, url: canonical, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

// The DB read lives in an async child INSIDE <Suspense>, NOT in the page body. A page body that
// awaits a DB read keeps its client sibling in the same streaming boundary, and this app's async
// root layout (next-intl) never finishes hydrating that boundary → the interactive tree stays
// blank. Isolating the fetch here keeps the page body instant, so VerifyClient hydrates on its own.
async function VerifyHero({ id }: { id: string }) {
  const snap = await getVerifySnapshot(id)
  if (!snap) return null
  // JsonLd as a sibling of the hero — the hero is hidden after hydration; structured data stays.
  return (
    <>
      <JsonLd data={verifyJsonLd(snap)} />
      <SsrVerifyHero snap={snap} />
    </>
  )
}

export default async function VerifyPage({ params }: Params) {
  const { id } = await params
  return (
    <>
      <Suspense fallback={null}>
        <VerifyHero id={id} />
      </Suspense>
      <VerifyClient id={id} />
    </>
  )
}
