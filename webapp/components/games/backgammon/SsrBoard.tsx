/**
 * MY CLOVER — the backgammon table, rendered entirely on the SERVER.
 *
 * ── Why this exists, since there is already a board ──────────────────────────────────────────────
 * `BackgammonBoard` is a client component: it owns picking up, focus, animation, sound and a layer of
 * 3D dice. The public marketing pages need none of that, and they need something it cannot give them —
 * to be rendered by a page whose body `await`s. In this app a server page that fetches in its body
 * keeps its client siblings inside the same streaming boundary, and the async next-intl root layout
 * never finishes hydrating them: a blank screen with no console error. `/browse` solved this before by
 * having **zero client components** so its body can await freely, and this is the same answer for the
 * same reason.
 *
 * It is a presentation twin, not a fork: the geometry, the stacking arithmetic and the palette all
 * come from the one source (`lib/games/backgammon-board.ts` + `board.css`), so a change to how a board
 * is laid out still lands in one place. What is deliberately missing is everything interactive — hit
 * areas, focus, dice, animation — because a hero image that can be clicked is a promise the page
 * cannot keep.
 *
 * `fill` is a presentation ATTRIBUTE everywhere below, never a CSS rule: an SVG shape with no fill
 * paints BLACK, so structure that must be right without the stylesheet does not live in the
 * stylesheet. The board learned that the loud way.
 */

import {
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
  visibleInStack,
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
      <pattern id="ssrbgm-weave" width="14" height="14" patternUnits="userSpaceOnUse">
        <circle cx="3" cy="3" r="1.1" fill="#fff" fillOpacity="0.05" />
        <circle cx="10" cy="10" r="1.1" fill="#000" fillOpacity="0.05" />
      </pattern>
      <radialGradient id="ssrbgm-checker-a" cx="34%" cy="28%" r="82%">
        <stop offset="0%" stopColor="#FFFFFC" />
        <stop offset="62%" stopColor="var(--bgm-checker-a, #F6F4ED)" />
        <stop offset="100%" stopColor="var(--bgm-checker-a-edge, #CFC9B6)" />
      </radialGradient>
      <radialGradient id="ssrbgm-checker-b" cx="34%" cy="28%" r="82%">
        <stop offset="0%" stopColor="#38493F" />
        <stop offset="62%" stopColor="var(--bgm-checker-b, #17241D)" />
        <stop offset="100%" stopColor="var(--bgm-checker-b-edge, #050A07)" />
      </radialGradient>
      <filter id="ssrbgm-checker-shadow" x="-45%" y="-45%" width="190%" height="190%">
        <feDropShadow dx="0" dy="2" stdDeviation="2.2" floodColor="#04120B" floodOpacity="0.5" />
      </filter>
    </defs>
  )
}

function Checker({ cx, cy, side, badge = null }: { cx: number; cy: number; side: Side; badge?: number | null }) {
  const r = BOARD.checkerRadius
  return (
    <g filter="url(#ssrbgm-checker-shadow)" aria-hidden="true">
      <circle cx={cx} cy={cy} r={r} fill={side === 'a' ? 'url(#ssrbgm-checker-a)' : 'url(#ssrbgm-checker-b)'} />
      <circle
        cx={cx} cy={cy} r={r * 0.62}
        fill="none" stroke={side === 'a' ? '#000' : '#fff'} strokeOpacity="0.10" strokeWidth="2"
      />
      {badge !== null && (
        <text
          x={cx} y={cy + 7} textAnchor="middle" fontSize="21" fontWeight="800" opacity="0.92"
          fill={side === 'a' ? 'var(--bgm-checker-a-ink, #1A1814)' : 'var(--bgm-checker-b-ink, #F6F4ED)'}
        >
          {badge}
        </text>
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

  const opponent: Side = viewer === 'a' ? 'b' : 'a'

  const points = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    const light = p % 2 === 1
    points.push(
      <g key={`pt-${p}`}>
        <path
          d={`M ${g.x} ${g.baseY} L ${g.x + BOARD.pointWidth} ${g.baseY} L ${g.cx} ${g.tipY} Z`}
          fill={light ? 'var(--bgm-point-light, rgba(246,244,237,0.16))' : 'var(--bgm-point-dark, rgba(8,26,18,0.22))'}
        />
        <text
          className="bgm-point-num"
          x={g.cx}
          y={g.isTop ? BOARD.frame + 16 : BOARD.height - BOARD.frame - 6}
          textAnchor="middle"
          fill="var(--bgm-label, rgba(246,244,237,0.52))"
        >
          {p}
        </text>
      </g>,
    )
  }

  const checkers = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    const occ = occupantAt(board, toAbsolute(p, viewer))
    if (!occ.side || occ.count === 0) continue
    // Beyond five, the top checker carries a count badge — how a physical board is actually read.
    const drawn = visibleInStack(occ.count)
    for (let i = 0; i < drawn; i++) {
      const { cx, cy } = checkerCentre(g, i, occ.count)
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

        {/* cloth */}
        <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx="20" fill="var(--bgm-rail, #1B4433)" />
        <rect
          x={PLAYFIELD.left} y={BOARD.frame}
          width={PLAYFIELD.right - PLAYFIELD.left} height={BOARD.height - BOARD.frame * 2}
          rx="10" fill="var(--bgm-cloth, #2E6B50)"
        />
        <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx="20" fill="url(#ssrbgm-weave)" />

        {points}

        {/* bar */}
        <rect
          x={BAR_LEFT} y={BOARD.frame} width={BOARD.barWidth} height={BOARD.height - BOARD.frame * 2}
          fill="var(--bgm-rail, #1B4433)"
        />

        {/* trays */}
        {[true, false].map((isViewer) => {
          const rect = trayRect(isViewer)
          const side = isViewer ? viewer : opponent
          const off = board.off[side]
          return (
            <g key={`tray-${isViewer}`}>
              <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="9" fill="rgba(4,18,11,0.26)" />
              {Array.from({ length: Math.min(off, 15) }, (_, i) => (
                <rect
                  key={`off-${isViewer}-${i}`}
                  x={rect.x + 9} y={trayCheckerY(i, isViewer)} width={rect.width - 18} height="11" rx="4"
                  fill={side === 'a' ? 'url(#ssrbgm-checker-a)' : 'url(#ssrbgm-checker-b)'}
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
