import type { Metadata } from 'next'
import Landing3D from '@/components/landing3d/Landing3D'
import { landing3DCopyEn } from '@/components/landing3d/copy'
import './landing3d.css'

// PREVIEW ROUTE: a candidate replacement for the current landing (app/page.tsx).
// It lives at /landing-3d until approved; robots noindex keeps it out of search
// while it's a preview. If promoted to `/`, drop the robots block and wire the
// copy through the next-intl `landing` namespace.
export const metadata: Metadata = {
  title: 'MY CLOVER — Host Lotteries. Build Fortune.',
  description:
    'The first user-hosted, crypto-native lottery platform. Launch your own on-chain lottery in minutes — provably fair draws, instant TRX payouts, a dedicated on-chain wallet for every lottery.',
  robots: { index: false, follow: false },
}

export default function Landing3DPage() {
  return <Landing3D copy={landing3DCopyEn} />
}
