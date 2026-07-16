'use client'

import { useEffect, useRef } from 'react'
import type { AnimationItem, LottiePlayer } from 'lottie-web'

// Render Lottie via the canonical lottie-web. This supersedes the deprecated
// @lottiefiles/lottie-player, which silently failed (showed a warning glyph) on
// newer/complex Lottie JSON — v5.8+ schema, precomps, embedded base64 image
// assets (e.g. target.json is v5.12). Same public API, so every call site is a
// drop-in.
//
// The player is bundled from npm and pulled in on first use via dynamic
// import(), so it stays off the initial bundle exactly as the old CDN <script>
// did. It must NOT go back to a CDN: an unpinned third-party script runs with
// full privileges on the wallet and dashboard pages. The full build (not
// lottie_light) is deliberate — 11 files under public/lottie use expressions,
// which the light build cannot render.
let libPromise: Promise<LottiePlayer | null> | null = null
function loadLottie(): Promise<LottiePlayer | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  if (libPromise) return libPromise
  libPromise = import('lottie-web').then(m => m.default).catch(() => null)
  return libPromise
}

export default function LottieIcon({
  src,
  style,
  loop = true,
  autoplay = true,
}: {
  src: string
  style?: React.CSSProperties
  loop?: boolean
  autoplay?: boolean
}) {
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let anim: AnimationItem | null = null
    loadLottie().then(lottie => {
      if (cancelled || !lottie || !boxRef.current) return
      anim = lottie.loadAnimation({
        container: boxRef.current,
        renderer: 'svg',
        loop,
        autoplay,
        path: src,
      })
    })
    return () => { cancelled = true; anim?.destroy() }
  }, [src, loop, autoplay])

  // the sized box reserves layout space before the animation mounts (no CLS)
  return <div ref={boxRef} style={style} aria-hidden />
}
