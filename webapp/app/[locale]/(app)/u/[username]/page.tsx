import type { Metadata } from 'next'
import { Suspense } from 'react'
import { getProfileSnapshot } from '@/lib/seo/snapshots'
import { localizedAlternates } from '@/lib/seo/hreflang'
import { ogImageUrl } from '@/lib/image-url'
import JsonLd from '@/components/seo/JsonLd'
import { profileJsonLd } from '@/lib/seo/jsonld'
import UserProfileClient from './UserProfileClient'
import SsrProfileHero from './SsrProfileHero'

type Params = { params: Promise<{ locale: string; username: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, username } = await params
  const snap = await getProfileSnapshot(username)
  // Unknown username → not-found metadata (noindex). Status stays 200 (soft 404) — see the lottery
  // page for why; noindex keeps it out of the index.
  if (!snap) return { title: 'Profile not found', robots: { index: false, follow: false } }

  const name = snap.display_name || `@${snap.username}`
  const title = snap.display_name ? `${snap.display_name} (@${snap.username})` : `@${snap.username}`
  const hosted = snap.hosted_lotteries.length
  const description = (
    snap.bio?.trim() ||
    `${name} hosts provably-fair lotteries on MY CLOVER${hosted ? ` — ${hosted} hosted` : ''}.`
  ).slice(0, 155)
  // Self-canonical per locale + 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
  const alternates = localizedAlternates(locale, `/u/${snap.username}`)
  const canonical = alternates.canonical as string
  // Bound the avatar to 640×640 so oversized uploads aren't dropped by link unfurlers (see ogImageUrl).
  const ogAvatar = ogImageUrl(snap.avatar_url, 640, 640)
  const images = ogAvatar ? [{ url: ogAvatar, width: 640, height: 640 }] : undefined

  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: canonical, type: 'profile', siteName: 'MY CLOVER', images },
    twitter: { card: images ? 'summary' : 'summary_large_image', title, description, images },
  }
}

// DB read isolated in an async child inside <Suspense> so the page body stays instant and the client
// sibling hydrates — see LotteryPage/VerifyPage for the full reason.
async function ProfileHero({ username }: { username: string }) {
  const snap = await getProfileSnapshot(username)
  if (!snap) return null
  // JsonLd as a sibling of the hero — the hero is hidden after hydration; structured data stays.
  return (
    <>
      <JsonLd data={profileJsonLd(snap)} />
      <SsrProfileHero snap={snap} />
    </>
  )
}

export default async function ProfilePage({ params }: Params) {
  const { username } = await params
  return (
    <>
      <Suspense fallback={null}>
        <ProfileHero username={username} />
      </Suspense>
      <UserProfileClient username={username} />
    </>
  )
}
