'use client'

import { useEffect, useRef, useState } from 'react'
import type { AnimationItem, LottiePlayer as LottieLib } from 'lottie-web'

// Render via the canonical lottie-web (latest). The deprecated
// @lottiefiles/lottie-player bundles an old lottie-web that silently fails on
// newer/complex Lottie JSON (v5.8+ schema, precomps, embedded image assets) —
// lottie-web latest renders them all. Bundled from npm and pulled in on first
// use; see components/LottieIcon.tsx for why it must not come from a CDN.
let libPromise: Promise<LottieLib | null> | null = null
function loadLottie(): Promise<LottieLib | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  if (libPromise) return libPromise
  libPromise = import('lottie-web').then(m => m.default).catch(() => null)
  return libPromise
}

export default function LottiePlayer({ src }: { src: string }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const animRef = useRef<AnimationItem | null>(null)
  const [failed, setFailed] = useState(false)
  const [visible, setVisible] = useState(false)

  // Only mount the animation when the card is near the viewport — keeps 100+
  // simultaneous animations from pegging the CPU.
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const io = new IntersectionObserver(
      entries => { for (const e of entries) setVisible(e.isIntersecting) },
      { rootMargin: '250px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) { animRef.current?.pause(); return }
    let cancelled = false
    loadLottie().then(lottie => {
      if (cancelled || !boxRef.current) return
      if (!lottie) { setFailed(true); return }
      if (animRef.current) { animRef.current.play(); return }
      try {
        const anim = lottie.loadAnimation({
          container: boxRef.current,
          renderer: 'svg',
          loop: true,
          autoplay: true,
          path: src,
        })
        anim.addEventListener('data_failed', () => setFailed(true))
        animRef.current = anim
      } catch {
        setFailed(true)
      }
    })
    return () => { cancelled = true }
  }, [visible, src])

  // tear down the animation on unmount
  useEffect(() => () => { animRef.current?.destroy(); animRef.current = null }, [])

  return (
    <div ref={boxRef} style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {failed && <span style={{ fontSize: 22 }} title="Failed to render">⚠️</span>}
    </div>
  )
}
