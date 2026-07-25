/**
 * MY CLOVER — the backgammon table, rendered entirely on the SERVER. Games Phase 8.
 *
 * ── Why this exists, since there is already a board ──────────────────────────────────────────────
 * `BackgammonBoard` is a client component: it owns drag, focus, animation and sound. The public
 * marketing pages need none of that, and they need something it cannot give them — to be rendered by
 * a page whose body `await`s. In this app a server page that fetches in its body keeps its client
 * siblings inside the same streaming boundary, and the async next-intl root layout never finishes
 * hydrating them: a blank screen with no console error. `/browse` solved this before by having **zero
 * client components** so its body can await freely, and this is the same answer for the same reason.
 *
 * It is a presentation twin, not a fork: the geometry, the stacking arithmetic and the palette all
 * come from the one source (`lib/games/backgammon-board.ts` + `board.css`), so a change to how a board
 * is laid out still lands in one place. What is deliberately missing is everything interactive — hit
 * areas, focus, dice, animation — because a hero image that can be clicked is a promise the page
 * cannot keep.
 *
 * `fill` is a presentation ATTRIBUTE everywhere below, never a CSS rule: an SVG shape with no fill
 * paints BLACK, so structure that must be right without the stylesheet does not live in the
 * stylesheet. Phase 2 learned that the loud way.
 */

import {
  BAR_CENTRE,
  BAR_LEFT,
  BOARD,
  PLAYFIELD,
  POINT_COUNT,
  checkerCentre,
  occupantAt,
  parseGame,
  pointGeometry,
  toAbsolute,
  trayCheckerY,
  trayRect,
  type Board,
  type Side,
} from '@/lib/games/backgammon-board'
import './board.css'

/** The opening position, straight from the engine's own cross-language fixture file. */
export const OPENING_CANONICAL =
  'v1|pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0|turn=a|ply=0|over=0'

function Defs() {
  return (
    <defs>
      <linearGradient id="ssrbgm-frame" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-frame-top, #1c3f2a)" />
        <stop offset="100%" stopColor="var(--bgm-frame-bottom, #12291b)" />
      </linearGradient>
      <linearGradient id="ssrbgm-felt" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-felt, #17492f)" />
        <stop offset="100%" stopColor="var(--bgm-felt-deep, #103826)" />
      </linearGradient>
      <radialGradient id="ssrbgm-vignette" cx="50%" cy="50%" r="72%">
        <stop offset="55%" stopColor="#000" stopOpacity="0" />
        <stop offset="100%" stopColor="#000" stopOpacity="0.34" />
      </radialGradient>
      <linearGradient id="ssrbgm-point-light" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-point-light-base, #f6f4ed)" />
        <stop offset="100%" stopColor="var(--bgm-point-light-tip, #e4dfcf)" />
      </linearGradient>
      <linearGradient id="ssrbgm-point-dark" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-point-dark-base, #20573a)" />
        <stop offset="100%" stopColor="var(--bgm-point-dark-tip, #17402a)" />
      </linearGradient>
      <radialGradient id="ssrbgm-checker-a" cx="36%" cy="30%" r="78%">
        <stop offset="0%" stopColor="var(--bgm-checker-a-hi, #fbf8f0)" />
        <stop offset="100%" stopColor="var(--bgm-checker-a-lo, #ded8c6)" />
      </radialGradient>
      <radialGradient id="ssrbgm-checker-b" cx="36%" cy="30%" r="78%">
        <stop offset="0%" stopColor="var(--bgm-checker-b-hi, #2e6b50)" />
        <stop offset="100%" stopColor="var(--bgm-checker-b-lo, #14301f)" />
      </radialGradient>
      {/* Felt grain: a turbulence filter, not a bitmap — sharper than any texture at 3× DPI and it
          weighs nothing, which matters more here than anywhere else because this is a landing page. */}
      <filter id="ssrbgm-grain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" seed="7" result="noise" />
        <feColorMatrix in="noise" type="saturate" values="0" result="mono" />
        <feComponentTransfer in="mono" result="soft">
          <feFuncA type="linear" slope="0.06" intercept="0" />
        </feComponentTransfer>
        <feComposite in="soft" in2="SourceGraphic" operator="in" />
      </filter>
      <filter id="ssrbgm-checker-shadow" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="2.5" stdDeviation="2.6" floodColor="#000" floodOpacity="0.42" />
      </filter>
    </defs>
  )
}

function Checker({ cx, cy, side, badge = null }: { cx: number; cy: number; side: Side; badge?: number | null }) {
  const r = BOARD.checkerRadius
  return (
    <g filter="url(#ssrbgm-checker-shadow)" aria-hidden="true">
      <circle cx={cx} cy={cy} r={r} fill={side === 'a' ? 'url(#ssrbgm-checker-a)' : 'url(#ssrbgm-checker-b)'} />
      <circle cx={cx} cy={cy} r={r * 0.66} fill="none" stroke="#000" strokeOpacity="0.16" strokeWidth="1.4" />
      <circle cx={cx} cy={cy} r={r * 0.58} fill="none" stroke="#fff" strokeOpacity="0.14" strokeWidth="1" />
      <circle cx={cx} cy={cy} r={r - 1} fill="none" stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.72" strokeWidth="1.6" />
      {badge !== null && (
        <>
          <circle cx={cx} cy={cy} r={r * 0.5} fill="#000" fillOpacity="0.42" />
          <text x={cx} y={cy + 5} textAnchor="middle" fontSize="16" fontWeight="800" fill="#fff">{badge}</text>
        </>
      )}
    </g>
  )
}

/**
 * A static board.
 *
 * `canonical` is the engine's own game string; anything it cannot parse falls back to the opening
 * position rather than throwing, because a marketing page must not 500 over a decoration. That is the
 * opposite of the inspector's rule — there, an unreadable position is a fact an operator has to see.
 */
export default function SsrBoard({
  canonical = OPENING_CANONICAL,
  viewer = 'a',
  className = '',
  ariaLabel = 'A backgammon board in its opening position',
}: {
  canonical?: string
  viewer?: Side
  className?: string
  ariaLabel?: string
}) {
  let board: Board
  try {
    board = parseGame(canonical).board
  } catch {
    board = parseGame(OPENING_CANONICAL).board
  }

  const { left, top, right, bottom } = PLAYFIELD
  const opponent: Side = viewer === 'a' ? 'b' : 'a'

  const points = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    const light = p % 2 === 1
    points.push(
      <g key={`pt-${p}`}>
        <path
          d={`M ${g.x} ${g.baseY} L ${g.x + BOARD.pointWidth} ${g.baseY} L ${g.cx} ${g.tipY} Z`}
          fill={light ? 'url(#ssrbgm-point-light)' : 'url(#ssrbgm-point-dark)'}
        />
        <line
          x1={g.x} y1={g.baseY} x2={g.x + BOARD.pointWidth} y2={g.baseY}
          stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.22" strokeWidth="1.4"
        />
      </g>,
    )
  }

  const checkers = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    const occ = occupantAt(board, toAbsolute(p, viewer))
    if (!occ.side || occ.count === 0) continue
    // Beyond five, the top checker carries a count badge — how a physical board is actually read.
    const drawn = Math.min(occ.count, BOARD.stackAtFullSize)
    for (let i = 0; i < drawn; i++) {
      const { cx, cy } = checkerCentre(g, i, drawn)
      const isTop = i === drawn - 1
      checkers.push(
        <Checker
          key={`ck-${p}-${i}`} cx={cx} cy={cy} side={occ.side}
          badge={isTop && occ.count > BOARD.stackAtFullSize ? occ.count : null}
        />,
      )
    }
  }

  return (
    <div className={`bgm bgm-surface ${className}`}>
      <svg className="bgm-svg" viewBox={`0 0 ${BOARD.width} ${BOARD.height}`} role="img" aria-label={ariaLabel}>
        <Defs />

        {/* frame */}
        <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx="18" fill="url(#ssrbgm-frame)" />
        <rect x="3" y="3" width={BOARD.width - 6} height={BOARD.height - 6} rx="15" fill="none" stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.38" strokeWidth="1.2" />
        <rect x="1" y="1" width={BOARD.width - 2} height={BOARD.height - 2} rx="17" fill="none" stroke="#fff" strokeOpacity="0.08" strokeWidth="1.5" />

        {/* felt */}
        <rect x={left} y={top} width={right - left} height={bottom - top} rx="6" fill="url(#ssrbgm-felt)" />
        <rect x={left} y={top} width={right - left} height={bottom - top} rx="6" fill="#fff" filter="url(#ssrbgm-grain)" />
        <rect x={left} y={top} width={right - left} height={bottom - top} rx="6" fill="url(#ssrbgm-vignette)" />
        <rect x={left} y={top} width={right - left} height={bottom - top} rx="6" fill="none" stroke="#000" strokeOpacity="0.35" strokeWidth="2" />

        {points}

        {/* bar */}
        <rect x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top} fill="url(#ssrbgm-frame)" />
        <line x1={BAR_LEFT} y1={top} x2={BAR_LEFT} y2={bottom} stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.3" strokeWidth="1.2" />
        <line x1={BAR_LEFT + BOARD.barWidth} y1={top} x2={BAR_LEFT + BOARD.barWidth} y2={bottom} stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.3" strokeWidth="1.2" />
        <rect x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top} fill="#000" opacity="0.10" />
        <line x1={BAR_CENTRE} y1={top + 8} x2={BAR_CENTRE} y2={bottom - 8} stroke="#fff" strokeOpacity="0.05" strokeWidth="1" />

        {/* trays */}
        {[true, false].map((isViewer) => {
          const rect = trayRect(isViewer)
          const side = isViewer ? viewer : opponent
          const off = board.off[side]
          return (
            <g key={`tray-${isViewer}`}>
              <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="8" fill="#000" opacity="0.22" />
              <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="8" fill="none" stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.25" strokeWidth="1.2" />
              {Array.from({ length: Math.min(off, 15) }, (_, i) => (
                <rect
                  key={`off-${isViewer}-${i}`}
                  x={rect.x + 8} y={trayCheckerY(i, isViewer)} width={rect.width - 16} height="11" rx="4"
                  fill={side === 'a' ? 'var(--bgm-checker-a-lo, #ded8c6)' : 'var(--bgm-checker-b-hi, #2e6b50)'}
                />
              ))}
            </g>
          )
        })}

        {checkers}
      </svg>
    </div>
  )
}
