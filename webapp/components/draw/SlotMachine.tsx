'use client'

/**
 * The slot-machine number display at the heart of the Live Glass Draw.
 *
 * Each reel is a vertical strip of 0-9 (looped) inside a one-cell viewport. While a place is being
 * drawn the reels spin (CSS keyframe `clover-reel-spin`); when the backend emits `place_result` the
 * parent passes the winning number and each reel LANDS on its digit with a staggered decelerating
 * transition — so the lock is driven by real data, never guessed. All motion is `calc(var(--cell)*n)`
 * so it stays pixel-exact at any responsive cell height.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const LOOPS = 10 // strip = 10 identical 0-9 loops (100 cells) — deep enough for the landing spin

// Spinning is the reel's DEFAULT render style (no state); a landing overrides it via state set inside
// rAF callbacks (asynchronous → never a synchronous setState in the effect body).
const SPIN_STYLE: CSSProperties = { animation: 'clover-reel-spin 0.5s linear infinite', transform: 'translateY(0)' }

function Reel({ digit, index, tone }: { digit: number | null; index: number; tone: ReelTone }) {
  const [land, setLand] = useState<CSSProperties | null>(null)
  const raf = useRef<number[]>([])

  useEffect(() => {
    const cancel = () => {
      raf.current.forEach(cancelAnimationFrame)
      raf.current = []
    }
    cancel()
    if (digit === null) {
      // back to spinning — drop the landed style on the next frame
      raf.current.push(requestAnimationFrame(() => setLand(null)))
      return cancel
    }
    // Land: next frame jump (no transition) to a shallow loop, then ease down 7 loops onto the digit.
    const start = 10 + digit // loop 1
    const end = 80 + digit // loop 8 → 7 loops of travel, same digit mod 10
    raf.current.push(
      requestAnimationFrame(() => {
        setLand({ animation: 'none', transition: 'none', transform: `translateY(calc(var(--cell) * -${start}))` })
        raf.current.push(
          requestAnimationFrame(() =>
            setLand({
              animation: 'none',
              transform: `translateY(calc(var(--cell) * -${end}))`,
              transition: `transform 1.05s cubic-bezier(.12,.78,.28,1) ${index * 0.14}s`,
            }),
          ),
        )
      }),
    )
    return cancel
  }, [digit, index])

  // desync each reel's spin so they don't show the same digit in lockstep
  const style = land ?? { ...SPIN_STYLE, animationDelay: `${-index * 0.13}s` }
  return (
    <div
      className="clover-reel"
      style={{
        position: 'relative',
        width: 'var(--cell)',
        height: 'var(--cell)',
        overflow: 'hidden',
        borderRadius: 'calc(var(--cell) * 0.16)',
        background: tone.face,
        border: `1px solid ${tone.border}`,
        boxShadow: `inset 0 2px 6px rgba(0,0,0,0.45), inset 0 -2px 6px rgba(0,0,0,0.35)`,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', willChange: 'transform', ...style }}>
        {Array.from({ length: LOOPS }).flatMap((_, loop) =>
          DIGITS.map(d => (
            <span
              key={`${loop}-${d}`}
              style={{
                height: 'var(--cell)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 'calc(var(--cell) * 0.6)',
                fontWeight: 800,
                lineHeight: 1,
                color: tone.text,
                fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
                fontVariantNumeric: 'tabular-nums',
                textShadow: '0 1px 1px rgba(0,0,0,0.4)',
              }}
            >
              {d}
            </span>
          )),
        )}
      </div>
      {/* top/bottom shade so digits fade at the frame edges (glass-machine depth) */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          background:
            'linear-gradient(180deg, rgba(0,0,0,0.55) 0%, transparent 26%, transparent 74%, rgba(0,0,0,0.55) 100%)',
        }}
      />
      {/* center guide line */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          left: 6,
          right: 6,
          top: '50%',
          height: 1,
          transform: 'translateY(-0.5px)',
          background: tone.guide,
          pointerEvents: 'none',
        }}
      />
    </div>
  )
}

interface ReelTone {
  face: string
  border: string
  text: string
  guide: string
}

const TONES: Record<'gold' | 'green', ReelTone> = {
  gold: {
    face: 'linear-gradient(180deg,#20140a,#3a2410)',
    border: 'rgba(232,197,120,0.42)',
    text: '#F5D98A',
    guide: 'rgba(232,197,120,0.5)',
  },
  green: {
    face: 'linear-gradient(180deg,#0c2416,#123420)',
    border: 'rgba(139,209,175,0.32)',
    text: '#DFF3E7',
    guide: 'rgba(139,209,175,0.4)',
  },
}

export default function SlotMachine({
  value,
  width,
  cell = 56,
  tone = 'green',
}: {
  /** the winning number (already zero-padded), or null while spinning. */
  value: string | null
  /** number of reels (digit_width). */
  width: number
  /** reel cell size — a px number, or any CSS length (e.g. a responsive `clamp(...)`). */
  cell?: number | string
  tone?: 'gold' | 'green'
}) {
  const cellCss = typeof cell === 'number' ? `${cell}px` : cell
  const count = Math.max(1, width)
  const digits: (number | null)[] =
    value === null
      ? Array.from({ length: count }, () => null)
      : value
          .padStart(count, '0')
          .slice(-count)
          .split('')
          .map(c => {
            const n = Number(c)
            return Number.isFinite(n) ? n : 0
          })

  return (
    <div
      style={
        {
          '--cell': cellCss,
          display: 'inline-flex',
          gap: 'calc(var(--cell) * 0.14)',
          padding: 'calc(var(--cell) * 0.2)',
          borderRadius: 'calc(var(--cell) * 0.28)',
          background: 'linear-gradient(180deg, rgba(0,0,0,0.34), rgba(0,0,0,0.12))',
          border: '1px solid rgba(255,255,255,0.08)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 10px 30px -12px rgba(0,0,0,0.6)',
        } as unknown as CSSProperties
      }
    >
      {digits.map((d, i) => (
        <Reel key={i} digit={d} index={i} tone={TONES[tone]} />
      ))}
    </div>
  )
}
