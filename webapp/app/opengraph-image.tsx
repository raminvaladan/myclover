import { ImageResponse } from 'next/og'

// Site-wide default social card (Next file convention). Any route without its own
// opengraph-image inherits this one, so every link preview — landing, lottery,
// profile — gets a branded card until Phase 2 gives content pages their own.
// Rendered on the Node runtime to match the self-hosted `next start` box.
export const runtime = 'nodejs'
export const alt = 'MY CLOVER — host provably-fair, on-chain lotteries and win instant crypto prizes.'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

// Brand palette (from app/globals.css): deep clover green + gold on cream.
const GREEN_DARK = '#14331F'
const GREEN = '#2E6B50'
const GOLD = '#E8C578'
const GOLD_DEEP = '#C79226'
const CREAM = '#F6F4ED'

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: '0 90px',
          background: `linear-gradient(135deg, ${GREEN_DARK} 0%, ${GREEN} 58%, #22503B 100%)`,
          color: CREAM,
          fontFamily: 'sans-serif',
          position: 'relative',
        }}
      >
        {/* gold glow */}
        <div
          style={{
            position: 'absolute',
            top: -220,
            right: -160,
            width: 620,
            height: 620,
            borderRadius: '50%',
            background: `radial-gradient(circle, ${GOLD}44 0%, transparent 68%)`,
          }}
        />
        {/* eyebrow */}
        <div
          style={{
            display: 'flex',
            fontSize: 26,
            letterSpacing: 8,
            textTransform: 'uppercase',
            color: GOLD,
            fontWeight: 600,
          }}
        >
          Provably-Fair Crypto Lotteries
        </div>
        {/* wordmark */}
        <div
          style={{
            display: 'flex',
            fontSize: 132,
            fontWeight: 800,
            letterSpacing: -2,
            lineHeight: 1,
            marginTop: 26,
            color: CREAM,
          }}
        >
          MY CLOVER
        </div>
        {/* gold rule */}
        <div
          style={{
            width: 180,
            height: 6,
            borderRadius: 6,
            marginTop: 34,
            marginBottom: 34,
            background: `linear-gradient(90deg, ${GOLD_DEEP}, ${GOLD})`,
          }}
        />
        {/* slogan */}
        <div style={{ display: 'flex', fontSize: 46, fontWeight: 600, color: GOLD }}>
          Host Lotteries. Build Fortune.
        </div>
        {/* footer */}
        <div
          style={{
            display: 'flex',
            position: 'absolute',
            bottom: 54,
            fontSize: 28,
            color: `${CREAM}cc`,
            letterSpacing: 2,
          }}
        >
          myclover.win
        </div>
      </div>
    ),
    { ...size },
  )
}
