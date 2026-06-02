'use client'

import { createElement, useEffect, useState } from 'react'

// Lazily load the lottie-player web component once (shared across all instances)
let loadPromise: Promise<void> | null = null
function ensurePlayer(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  const w = window as unknown as { customElements?: CustomElementRegistry }
  if (w.customElements?.get('lottie-player')) return Promise.resolve()
  if (loadPromise) return loadPromise
  loadPromise = new Promise<void>(resolve => {
    const s = document.createElement('script')
    s.src = 'https://unpkg.com/@lottiefiles/lottie-player@2.0.12/dist/lottie-player.js'
    s.onload = () => resolve()
    s.onerror = () => resolve()
    document.body.appendChild(s)
  })
  return loadPromise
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
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let on = true
    ensurePlayer().then(() => { if (on) setReady(true) })
    return () => { on = false }
  }, [])

  // reserve the space before the player is ready to avoid layout shift
  if (!ready) return <div style={style} aria-hidden />

  return createElement('lottie-player', {
    src,
    background: 'transparent',
    speed: '1',
    loop,
    autoplay,
    style,
  })
}
