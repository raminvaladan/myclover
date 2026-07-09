'use client'

import { useEffect, useRef } from 'react'

// Render Lottie via the canonical lottie-web (loaded once from CDN). This
// supersedes the deprecated @lottiefiles/lottie-player, which silently failed
// (showed a warning glyph) on newer/complex Lottie JSON — v5.8+ schema,
// precomps, embedded base64 image assets (e.g. target.json is v5.12). Same
// public API as before, so every call site is a drop-in.
type LottieAnim = { destroy: () => void }
type LottieLib = { loadAnimation: (cfg: Record<string, unknown>) => LottieAnim }

let libPromise: Promise<LottieLib | null> | null = null
function loadLottie(): Promise<LottieLib | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  const w = window as unknown as { lottie?: LottieLib }
  if (w.lottie) return Promise.resolve(w.lottie)
  if (libPromise) return libPromise
  libPromise = new Promise(resolve => {
    const s = document.createElement('script')
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/lottie-web/5.12.2/lottie.min.js'
    s.onload = () => resolve((window as unknown as { lottie?: LottieLib }).lottie ?? null)
    s.onerror = () => resolve(null)
    document.head.appendChild(s)
  })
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
    let anim: LottieAnim | null = null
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
