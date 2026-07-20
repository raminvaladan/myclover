import type { Metadata } from 'next'
import { Suspense } from 'react'
import { getLotterySnapshot, lotteryMeta } from '@/lib/seo/snapshots'
import { localizedAlternates } from '@/lib/seo/hreflang'
import { ogImageUrl } from '@/lib/image-url'
import JsonLd from '@/components/seo/JsonLd'
import { lotteryJsonLd } from '@/lib/seo/jsonld'
import LotteryDetailClient from './LotteryDetailClient'
import SsrLotteryHero from './SsrLotteryHero'

type Params = { params: Promise<{ locale: string; id: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, id } = await params
  const snap = await getLotterySnapshot(id)
  // Unknown id → not-found metadata (noindex). Status stays 200 (soft 404): this app's async root
  // layout streams the shell before notFound() could set the header. noindex keeps it de-indexed.
  if (!snap) return { title: 'Lottery not found', robots: { index: false, follow: false } }

  const { title } = lotteryMeta(snap)
  const description = (
    snap.description?.trim() ||
    `A provably-fair ${snap.type === 'target_based' ? 'target-based' : 'timed'} lottery on MY CLOVER.`
  ).slice(0, 155)
  // Self-canonical per locale + 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
  const alternates = localizedAlternates(locale, `/lottery/${snap.id}`)
  const canonical = alternates.canonical as string
  // Bound the cover to 1200×630 — full-res covers (up to 6001×4001) blow past the ~4096px cap
  // Telegram/X put on og:image and get dropped, leaving a text-only card.
  const ogImg = ogImageUrl(snap.cover_image)
  const images = ogImg ? [{ url: ogImg, width: 1200, height: 630 }] : undefined

  return {
    title,
    description,
    alternates,
    // Admin-hidden lotteries stay reachable by direct link but must not be indexed.
    robots: snap.hidden ? { index: false, follow: true } : undefined,
    openGraph: { title, description, url: canonical, type: 'website', siteName: 'MY CLOVER', images },
    twitter: { card: 'summary_large_image', title, description, images },
  }
}

// The DB read lives in an async child INSIDE <Suspense>, NOT the page body — a body that awaits a DB
// read keeps its client sibling in the same streaming boundary, which this app's async root layout
// (next-intl) never finishes hydrating → the interactive tree stays blank. See VerifyPage for the
// full write-up. Isolating the fetch here keeps the page body instant so the client hydrates.
async function LotteryHero({ id }: { id: string }) {
  const snap = await getLotterySnapshot(id)
  if (!snap) return null
  // JsonLd is a SIBLING of the hero (not a child): the hero gets display:none after hydration,
  // so structured data must live outside it. Same cached snapshot → no extra DB read.
  return (
    <>
      <JsonLd data={lotteryJsonLd(snap)} />
      <SsrLotteryHero snap={snap} />
    </>
  )
}

export default async function LotteryPage({ params }: Params) {
  const { id } = await params
  return (
    <>
      <Suspense fallback={null}>
        <LotteryHero id={id} />
      </Suspense>
      <LotteryDetailClient id={id} />
    </>
  )
}
