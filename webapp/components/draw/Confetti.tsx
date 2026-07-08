'use client'

/**
 * Dependency-free confetti burst for the draw finale. The parent bumps `burst` (a counter) to
 * (re)fire — the container is keyed by it so each burst remounts and replays. Pieces are absolutely
 * positioned inside a relative/overflow-hidden parent and are purely decorative (pointer-events off).
 */

import { useMemo, type CSSProperties } from 'react'

const COLORS = ['#E8C578', '#C79226', '#3E8C68', '#F6F4ED', '#8BD1AF']
const COUNT = 64

interface Piece {
  left: number
  size: number
  color: string
  delay: number
  duration: number
  dx: number
  dy: number
  rot: number
  radius: number
}

/** Deterministic pseudo-random in [0,1) — pure (no Math.random) so it's stable across renders and
 *  safe under react-hooks/purity. Seeded by burst+piece so each burst gets a fresh, repeatable spray. */
function rand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

export default function Confetti({ burst }: { burst: number }) {
  const pieces = useMemo<Piece[]>(() => {
    const base = (burst + 1) * 1000
    const r = (i: number, k: number, a: number, b: number) => a + rand(base + i * 17 + k * 3.7) * (b - a)
    return Array.from({ length: COUNT }, (_, i) => ({
      left: r(i, 0, 0, 100),
      size: r(i, 1, 6, 12),
      color: COLORS[Math.floor(r(i, 2, 0, COLORS.length)) % COLORS.length],
      delay: r(i, 3, 0, 0.5),
      duration: r(i, 4, 2.1, 3.4),
      dx: r(i, 5, -90, 90),
      dy: r(i, 6, 320, 480),
      rot: r(i, 7, 360, 1080) * (rand(base + i * 17 + 99) < 0.5 ? -1 : 1),
      radius: rand(base + i * 17 + 55) < 0.5 ? 2 : 999,
    }))
  }, [burst])

  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 5 }}>
      {pieces.map((p, i) => (
        <span
          key={i}
          style={
            {
              position: 'absolute',
              top: -14,
              left: `${p.left}%`,
              width: p.size,
              height: p.size * 0.62,
              background: p.color,
              borderRadius: p.radius,
              opacity: 0,
              '--dx': `${p.dx}px`,
              '--dy': `${p.dy}px`,
              '--rot': `${p.rot}deg`,
              animation: `clover-confetti-fall ${p.duration}s cubic-bezier(.2,.6,.5,1) ${p.delay}s forwards`,
            } as unknown as CSSProperties
          }
        />
      ))}
    </div>
  )
}
