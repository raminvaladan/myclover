'use client'

/**
 * MY CLOVER — the backgammon table (Games Phase 2).
 *
 * A pure presenter. It takes a position and some callbacks and draws a board; it holds no game, talks
 * to no server, and decides no rules. Legality is the C# engine's job — this component only ever
 * highlights targets it was handed. Keeping that line sharp is what lets Phase 3 drop a live match in
 * behind the same props, and what lets this same markup be the hero image on the Phase 8 landing page.
 *
 * Rendered as inline SVG (see docs/games-backgammon-design.md §2): crisp at any DPI, every point and
 * checker is a real element that can take a focus ring and an aria-label, and the colours come from
 * CSS custom properties so theming and reduced motion cost nothing.
 *
 * Everything is drawn from the VIEWER's seat — their home board bottom-right — so neither player is
 * ever asked to read the board upside-down.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BAR_CENTRE,
  BAR_LEFT,
  BAR_POINT,
  BOARD,
  PLAYFIELD,
  POINT_COUNT,
  barCheckerCentre,
  checkerCentre,
  myCount,
  occupantAt,
  pointGeometry,
  toAbsolute,
  trayCheckerY,
  trayRect,
  type Board,
  type CheckerMove,
  type Side,
} from '@/lib/games/backgammon-board'
import { DURATION, hitArcPoint, motionDuration, prefersReducedMotion } from '@/lib/games/backgammon-motion'
import './board.css'

export interface BackgammonBoardProps {
  board: Board
  /** Whose seat we are drawing from. Their home board is bottom-right. */
  viewer: Side
  /** Whose turn it is — drives the edge glow. Null while nobody is on roll. */
  turn?: Side | null
  /** The dice showing, and which of them are already spent. */
  dice?: { values: [number, number]; spent?: number[] } | null
  /** Points the viewer may move to right now, in the VIEWER's numbering. Purely presentational. */
  legalTargets?: number[]
  /** The point currently picked up, in the viewer's numbering. {@link BAR_POINT} means the bar. */
  selectedPoint?: number | null
  /** Highlight the viewer's tray — the picked-up checker can bear off. Presentational, like the rest. */
  bearOffTarget?: boolean
  /**
   * Clicking the bar and the tray. Added in Phase 3, when the board stopped being a replay surface and
   * started taking moves: entering from the bar and bearing off are the two moves whose origin and
   * destination are not points, so without these they would need a control outside the board — and a
   * game where two of the moves live in a side panel is not a board, it is a form.
   */
  onBarClick?: () => void
  onTrayClick?: () => void
  /** A move being played out, so the board can animate it. Set to null when the animation is done. */
  animating?: { move: CheckerMove; side: Side } | null
  onPointClick?: (relativePoint: number) => void
  onAnimationEnd?: () => void
  /** Fires when a checker lands, is hit, or bears off — the hook the sound layer listens on. */
  onCue?: (cue: 'checker' | 'hit' | 'bearOff') => void
  /**
   * Turn the board a quarter turn for a portrait phone. At 390px wide an upright board puts the
   * checkers at ~22px; rotated they are ~33px and the board fills the screen instead of fighting it.
   * The caller decides — the board does not sniff the viewport, so a page can lay it out however it
   * likes and this stays a pure presenter.
   */
  rotated?: boolean
  className?: string
}

export default function BackgammonBoard({
  board,
  viewer,
  turn = null,
  dice = null,
  legalTargets = [],
  selectedPoint = null,
  bearOffTarget = false,
  animating = null,
  onPointClick,
  onBarClick,
  onTrayClick,
  onAnimationEnd,
  onCue,
  rotated = false,
  className = '',
}: BackgammonBoardProps) {
  const targets = useMemo(() => new Set(legalTargets), [legalTargets])
  const opponent: Side = viewer === 'a' ? 'b' : 'a'

  return (
    <div className={`bgm bgm-surface ${rotated ? 'bgm-rotated' : ''} ${className}`}>
      <svg
        className="bgm-svg"
        viewBox={`0 0 ${BOARD.width} ${BOARD.height}`}
        role="group"
        aria-label="Backgammon board"
      >
        <Defs />
        <Frame />
        <Felt />
        <Points targets={targets} onPointClick={onPointClick} board={board} viewer={viewer} />
        <Bar board={board} viewer={viewer} selected={selectedPoint === BAR_POINT} onBarClick={onBarClick} />
        <Trays board={board} viewer={viewer} target={bearOffTarget} onTrayClick={onTrayClick} />
        <TurnGlow turn={turn} viewer={viewer} />
        <Checkers
          board={board}
          viewer={viewer}
          selectedPoint={selectedPoint}
          animating={animating}
        />
        {animating && (
          <AnimatedChecker
            key={`${animating.side}-${animating.move.from}-${animating.move.to}`}
            move={animating.move}
            side={animating.side}
            viewer={viewer}
            board={board}
            onDone={onAnimationEnd}
            onCue={onCue}
          />
        )}
        {dice && <Dice dice={dice} viewer={viewer} turn={turn} />}
        <Pips board={board} viewer={viewer} opponent={opponent} />
      </svg>
    </div>
  )
}

/* ═══════════════════════ materials ═══════════════════════ */

/**
 * Gradients and filters. The felt grain is a turbulence filter rather than a bitmap: sharper than any
 * texture at 3× DPI, weighs nothing, and recolours with the theme.
 */
function Defs() {
  return (
    <defs>
      <linearGradient id="bgm-frame" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-frame-top, #1c3f2a)" />
        <stop offset="100%" stopColor="var(--bgm-frame-bottom, #12291b)" />
      </linearGradient>

      <linearGradient id="bgm-felt" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-felt, #17492f)" />
        <stop offset="100%" stopColor="var(--bgm-felt-deep, #103826)" />
      </linearGradient>

      <radialGradient id="bgm-felt-vignette" cx="50%" cy="50%" r="72%">
        <stop offset="55%" stopColor="#000" stopOpacity="0" />
        <stop offset="100%" stopColor="#000" stopOpacity="0.34" />
      </radialGradient>

      <linearGradient id="bgm-point-light" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-point-light-base, #f6f4ed)" />
        <stop offset="100%" stopColor="var(--bgm-point-light-tip, #e4dfcf)" />
      </linearGradient>
      <linearGradient id="bgm-point-dark" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="var(--bgm-point-dark-base, #20573a)" />
        <stop offset="100%" stopColor="var(--bgm-point-dark-tip, #17402a)" />
      </linearGradient>

      <radialGradient id="bgm-checker-a" cx="36%" cy="30%" r="78%">
        <stop offset="0%" stopColor="var(--bgm-checker-a-hi, #fbf8f0)" />
        <stop offset="100%" stopColor="var(--bgm-checker-a-lo, #ded8c6)" />
      </radialGradient>
      <radialGradient id="bgm-checker-b" cx="36%" cy="30%" r="78%">
        <stop offset="0%" stopColor="var(--bgm-checker-b-hi, #2e6b50)" />
        <stop offset="100%" stopColor="var(--bgm-checker-b-lo, #14301f)" />
      </radialGradient>

      {/* Fine felt grain. baseFrequency is high enough to read as fibre rather than clouds, and the
          whole thing sits at 6% so it textures the surface without ever becoming a pattern. */}
      <filter id="bgm-grain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" seed="7" result="noise" />
        <feColorMatrix in="noise" type="saturate" values="0" result="mono" />
        <feComponentTransfer in="mono" result="soft">
          <feFuncA type="linear" slope="0.06" intercept="0" />
        </feComponentTransfer>
        <feComposite in="soft" in2="SourceGraphic" operator="in" />
      </filter>

      {/* Contact shadow — what makes a checker sit ON the felt instead of floating over it. */}
      <filter id="bgm-checker-shadow" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="2.5" stdDeviation="2.6" floodColor="#000" floodOpacity="0.42" />
      </filter>
      <filter id="bgm-lift-shadow" x="-60%" y="-60%" width="220%" height="220%">
        <feDropShadow dx="0" dy="9" stdDeviation="7" floodColor="#000" floodOpacity="0.5" />
      </filter>
    </defs>
  )
}

function Frame() {
  const r = 18
  return (
    <g>
      <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx={r} fill="url(#bgm-frame)" />
      {/* Gold inner hairline — the detail that reads as inlay rather than a printed border. */}
      <rect
        x="3" y="3" width={BOARD.width - 6} height={BOARD.height - 6} rx={r - 3}
        fill="none" stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.38" strokeWidth="1.2"
      />
      <rect
        x="1" y="1" width={BOARD.width - 2} height={BOARD.height - 2} rx={r - 1}
        fill="none" stroke="#fff" strokeOpacity="0.08" strokeWidth="1.5"
      />
    </g>
  )
}

function Felt() {
  const { left, top, right, bottom } = PLAYFIELD
  const w = right - left
  const h = bottom - top
  return (
    <g>
      <rect x={left} y={top} width={w} height={h} rx="6" fill="url(#bgm-felt)" />
      <rect x={left} y={top} width={w} height={h} rx="6" fill="#fff" filter="url(#bgm-grain)" />
      <rect x={left} y={top} width={w} height={h} rx="6" fill="url(#bgm-felt-vignette)" />
      <rect
        x={left} y={top} width={w} height={h} rx="6"
        fill="none" stroke="#000" strokeOpacity="0.35" strokeWidth="2"
      />
    </g>
  )
}

/* ═══════════════════════ points ═══════════════════════ */

function Points({
  board, viewer, targets, onPointClick,
}: {
  board: Board
  viewer: Side
  targets: Set<number>
  onPointClick?: (p: number) => void
}) {
  const points = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    // Alternating light/dark by point number, so the two colours interleave the way a real board does.
    const light = p % 2 === 1
    const path = `M ${g.x} ${g.baseY} L ${g.x + BOARD.pointWidth} ${g.baseY} L ${g.cx} ${g.tipY} Z`
    const isTarget = targets.has(p)
    const occ = occupantAt(board, toAbsolute(p, viewer))

    points.push(
      <g key={p} className={`bgm-point ${isTarget ? 'bgm-point-target' : ''}`}>
        <path d={path} fill={light ? 'url(#bgm-point-light)' : 'url(#bgm-point-dark)'} />
        {/* Gold hairline at the base — the inlay detail. */}
        <line
          x1={g.x} y1={g.baseY} x2={g.x + BOARD.pointWidth} y2={g.baseY}
          stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.22" strokeWidth="1.4"
        />
        <path className="bgm-point-wash" d={path} fill="var(--bgm-target-fill, rgba(199,146,38,0.12))" />
        {isTarget && (
          <path d={path} fill="none" stroke="var(--bgm-target-ring, rgba(199,146,38,0.55))" strokeWidth="2.4" strokeLinejoin="round" />
        )}
        {/* Generous invisible hit area: the triangle itself is a small target on a phone.
            `fill` is a presentation ATTRIBUTE, not a CSS rule. An SVG rect with no fill paints
            BLACK, so leaving this to the stylesheet means the whole playfield renders as a black
            slab for as long as board.css is missing or late — and makes the markup useless as a
            standalone asset. Structure that must be right without CSS does not live in CSS. */}
        <rect
          className="bgm-point-hit"
          fill="transparent"
          x={g.x}
          y={g.isTop ? g.baseY : g.baseY - BOARD.pointHeight}
          width={BOARD.pointWidth}
          height={BOARD.pointHeight}
          role="button"
          tabIndex={0}
          aria-label={pointLabel(p, occ, viewer)}
          onClick={() => onPointClick?.(p)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onPointClick?.(p)
            }
          }}
        />
      </g>,
    )
  }
  return <>{points}</>
}

/** Colour never carries meaning alone: what is on a point is also stated in words. */
function pointLabel(point: number, occ: { side: Side | null; count: number }, viewer: Side): string {
  if (!occ.side || occ.count === 0) return `Point ${point}, empty`
  const who = occ.side === viewer ? 'your' : "opponent's"
  return `Point ${point}, ${occ.count} ${who} ${occ.count === 1 ? 'checker' : 'checkers'}`
}

function Bar({
  board, viewer, selected, onBarClick,
}: {
  board: Board
  viewer: Side
  selected: boolean
  onBarClick?: () => void
}) {
  const { top, bottom } = PLAYFIELD
  const mine = board.bar[viewer]
  return (
    <g className={selected ? 'bgm-bar-selected' : ''}>
      <rect x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top} fill="url(#bgm-frame)" />
      <line x1={BAR_LEFT} y1={top} x2={BAR_LEFT} y2={bottom} stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.3" strokeWidth="1.2" />
      <line x1={BAR_LEFT + BOARD.barWidth} y1={top} x2={BAR_LEFT + BOARD.barWidth} y2={bottom} stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.3" strokeWidth="1.2" />
      {/* Enough shade to read as a recessed channel, not so much that it becomes a black slab
          bisecting the table. 0.10, down from 0.18 — at 0.18 the bar was the loudest thing on the
          board and it is the one part nobody should be looking at. */}
      <rect x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top} fill="#000" opacity="0.10" />
      <line x1={BAR_CENTRE} y1={top + 8} x2={BAR_CENTRE} y2={bottom - 8} stroke="#fff" strokeOpacity="0.05" strokeWidth="1" />
      {selected && (
        <rect
          x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top}
          fill="none" stroke="var(--bgm-target-ring, rgba(199,146,38,0.55))" strokeWidth="2.4"
        />
      )}
      {onBarClick && mine > 0 && (
        <rect
          className="bgm-point-hit"
          fill="transparent"
          x={BAR_LEFT} y={top} width={BOARD.barWidth} height={bottom - top}
          role="button"
          tabIndex={0}
          aria-label={`Bar, ${mine} of your ${mine === 1 ? 'checker' : 'checkers'} to enter`}
          onClick={onBarClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onBarClick() }
          }}
        />
      )}
    </g>
  )
}

/* ═══════════════════════ trays ═══════════════════════ */

function Trays({
  board, viewer, target = false, onTrayClick,
}: {
  board: Board
  viewer: Side
  target?: boolean
  onTrayClick?: () => void
}) {
  const opponent: Side = viewer === 'a' ? 'b' : 'a'
  return (
    <g>
      {[true, false].map((isViewer) => {
        const rect = trayRect(isViewer)
        const side = isViewer ? viewer : opponent
        const count = board.off[side]
        const isTarget = isViewer && target
        return (
          <g key={isViewer ? 'viewer' : 'opponent'} className={isTarget ? 'bgm-tray-target' : ''}>
            <rect
              x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="8"
              fill="#000" fillOpacity="0.3"
              stroke={isTarget ? 'var(--bgm-target-ring, rgba(199,146,38,0.55))' : 'var(--bgm-gold, #c79226)'}
              strokeOpacity={isTarget ? 1 : 0.22}
              strokeWidth={isTarget ? 2.4 : 1.2}
            />
            {isTarget && (
              <rect
                x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="8"
                fill="var(--bgm-target-fill, rgba(199,146,38,0.12))"
              />
            )}
            {Array.from({ length: count }, (_, i) => (
              <rect
                key={i}
                x={rect.x + 8}
                y={trayCheckerY(i, isViewer)}
                width={rect.width - 16}
                height="11"
                rx="4"
                fill={side === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
                stroke="var(--bgm-gold, #c79226)"
                strokeOpacity="0.5"
                strokeWidth="0.8"
              />
            ))}
            <text
              x={rect.x + rect.width / 2}
              y={isViewer ? rect.y + 16 : rect.y + rect.height - 7}
              textAnchor="middle"
              fontSize="13"
              fontWeight="700"
              fill="var(--bgm-gold-lite, #e8c578)"
              opacity="0.85"
            >
              {count}
            </text>
            {isViewer && onTrayClick && (
              <rect
                className="bgm-point-hit"
                fill="transparent"
                x={rect.x} y={rect.y} width={rect.width} height={rect.height}
                role="button"
                tabIndex={0}
                aria-label={`Your tray, ${count} borne off${isTarget ? ' — bear off here' : ''}`}
                onClick={onTrayClick}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTrayClick() }
                }}
              />
            )}
          </g>
        )
      })}
    </g>
  )
}

/* ═══════════════════════ the active-seat glow ═══════════════════════ */

function TurnGlow({ turn, viewer }: { turn: Side | null; viewer: Side }) {
  if (!turn) return null
  const mine = turn === viewer
  const y = mine ? BOARD.height - 4 : 0
  return (
    <rect
      className="bgm-turn-glow"
      x="0" y={y} width={BOARD.width} height="4"
      fill="var(--bgm-active-glow, rgba(232,197,120,0.42))"
      opacity="1"
    />
  )
}

/* ═══════════════════════ checkers ═══════════════════════ */

function Checkers({
  board, viewer, selectedPoint, animating,
}: {
  board: Board
  viewer: Side
  selectedPoint: number | null
  animating: { move: CheckerMove; side: Side } | null
}) {
  const opponent: Side = viewer === 'a' ? 'b' : 'a'
  const nodes: React.ReactNode[] = []

  for (let p = 1; p <= POINT_COUNT; p++) {
    const abs = toAbsolute(p, viewer)
    const occ = occupantAt(board, abs)
    if (!occ.side || occ.count === 0) continue

    const g = pointGeometry(p)
    // The checker that is mid-flight is drawn by AnimatedChecker instead, so it is not drawn twice.
    const hidden = animating && animating.move.from !== 25 && relativeForViewer(animating.move.from, animating.side, viewer) === p
    const drawn = hidden ? occ.count - 1 : occ.count

    for (let i = 0; i < drawn; i++) {
      const { cx, cy } = checkerCentre(g, i, occ.count)
      const isTop = i === drawn - 1
      nodes.push(
        <Checker
          key={`${p}-${i}`}
          cx={cx}
          cy={cy}
          side={occ.side}
          lifted={isTop && selectedPoint === p}
          badge={isTop && occ.count > BOARD.stackAtFullSize ? occ.count : null}
        />,
      )
    }
  }

  // bar
  for (const side of [viewer, opponent]) {
    const count = board.bar[side]
    for (let i = 0; i < count; i++) {
      const { cx, cy } = barCheckerCentre(i, count, side === viewer)
      nodes.push(<Checker key={`bar-${side}-${i}`} cx={cx} cy={cy} side={side} static />)
    }
  }

  return <>{nodes}</>
}

/** A move is recorded in the MOVER's numbering; the board is drawn in the VIEWER's. */
function relativeForViewer(moverPoint: number, mover: Side, viewer: Side): number {
  return mover === viewer ? moverPoint : POINT_COUNT + 1 - moverPoint
}

function Checker({
  cx, cy, side, lifted = false, badge = null, static: isStatic = false, opacity = 1, scale = 1,
}: {
  cx: number
  cy: number
  side: Side
  lifted?: boolean
  badge?: number | null
  static?: boolean
  opacity?: number
  scale?: number
}) {
  const r = BOARD.checkerRadius
  const fill = side === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'
  const rim = side === 'a' ? 'var(--bgm-checker-a-rim, #c79226)' : 'var(--bgm-checker-b-rim, #c79226)'
  const ink = side === 'a' ? 'var(--bgm-checker-a-ink, #1a1814)' : 'var(--bgm-checker-b-ink, #f6f4ed)'

  return (
    <g
      className={`bgm-checker ${isStatic ? 'bgm-checker-static' : ''} ${lifted ? 'bgm-checker-lifted' : ''}`}
      filter={lifted ? 'url(#bgm-lift-shadow)' : 'url(#bgm-checker-shadow)'}
      opacity={opacity}
      transform={scale === 1 ? undefined : `translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`}
      aria-hidden="true"
    >
      <circle cx={cx} cy={cy} r={r} fill={fill} />
      {/* concentric groove — the detail that turns a disc into a checker */}
      <circle cx={cx} cy={cy} r={r * 0.66} fill="none" stroke="#000" strokeOpacity="0.16" strokeWidth="1.4" />
      <circle cx={cx} cy={cy} r={r * 0.58} fill="none" stroke="#fff" strokeOpacity="0.14" strokeWidth="1" />
      <circle cx={cx} cy={cy} r={r - 1} fill="none" stroke={rim} strokeOpacity={lifted ? 1 : 0.72} strokeWidth="1.6" />
      {badge !== null && (
        <>
          <circle cx={cx} cy={cy} r={r * 0.5} fill="#000" fillOpacity="0.42" />
          <text x={cx} y={cy + 5} textAnchor="middle" fontSize="16" fontWeight="800" fill={ink === 'var(--bgm-checker-a-ink, #1a1814)' ? '#fff' : ink}>
            {badge}
          </text>
        </>
      )}
    </g>
  )
}

/* ═══════════════════════ the moving checker ═══════════════════════ */

/**
 * The one checker in flight. Three motions, chosen by what the move actually is: a hit arcs over the
 * board to the bar, a bear-off shrinks into the tray, and everything else travels with a slight
 * overshoot so it lands rather than stops.
 *
 * Driven by requestAnimationFrame rather than CSS because the arc is a Bézier in two axes and a
 * transition cannot express it — and because the cue callbacks have to fire at the exact frame the
 * checker touches down, not on a timer that has drifted.
 */
function AnimatedChecker({
  move, side, viewer, board, onDone, onCue,
}: {
  move: CheckerMove
  side: Side
  viewer: Side
  board: Board
  onDone?: () => void
  onCue?: (cue: 'checker' | 'hit' | 'bearOff') => void
}) {
  const [pos, setPos] = useState(() => startPoint(move, side, viewer, board))
  const [scale, setScale] = useState(1)
  const [opacity, setOpacity] = useState(1)
  /** The blot being sent to the bar, mid-arc. Null unless this move is a hit. */
  const [blot, setBlot] = useState<{ x: number; y: number } | null>(null)
  const doneRef = useRef(false)

  useEffect(() => {
    doneRef.current = false
    const reduced = prefersReducedMotion()
    const from = startPoint(move, side, viewer, board)
    const to = endPoint(move, side, viewer, board)
    const bearingOff = move.to === 0
    // A hit is the one move that is not a slide: the blot is knocked off the board, so it rises over
    // the surface and drops onto the bar. Straight-lining it reads as a teleport and loses the only
    // moment in backgammon with any violence in it.
    const arcing = move.hit
    const barTarget = arcing ? xy(barCheckerCentre(board.bar[opponentOfSide(side)], board.bar[opponentOfSide(side)] + 1, opponentOfSide(side) === viewer)) : null
    const duration = motionDuration(
      bearingOff ? DURATION.bearOff : arcing ? DURATION.hitToBar : DURATION.checkerTravel,
      reduced,
    )
    const started = performance.now()

    let raf = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration)
      const eased = easeTravel(t)

      if (bearingOff) {
        setPos({ x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased })
        setScale(1 - 0.28 * eased)
        setOpacity(1 - 0.35 * eased)
      } else if (arcing && barTarget) {
        // The moving checker takes the straight line to the point it is capturing; the arc belongs to
        // the checker being sent off, which is drawn by HitArc below.
        setPos({ x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased })
        setBlot(hitArcPoint({ x: to.x, y: to.y }, barTarget, eased))
      } else {
        setPos({ x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased })
      }

      if (t < 1) {
        raf = requestAnimationFrame(step)
        return
      }
      if (!doneRef.current) {
        doneRef.current = true
        onCue?.(bearingOff ? 'bearOff' : move.hit ? 'hit' : 'checker')
        onDone?.()
      }
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
    // The move identity is the whole input; re-running on a board reference change would restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move.from, move.to, move.hit, side, viewer])

  return (
    <g className="bgm-checker-moving">
      {blot && <Checker cx={blot.x} cy={blot.y} side={opponentOfSide(side)} static />}
      <Checker cx={pos.x} cy={pos.y} side={side} static opacity={opacity} scale={scale} />
    </g>
  )
}

const opponentOfSide = (s: Side): Side => (s === 'a' ? 'b' : 'a')

function easeTravel(t: number): number {
  // cubic-bezier(.34, 1.12, .64, 1) approximated — a small overshoot then settle.
  return t < 1 ? 1 - Math.pow(1 - t, 3) + Math.sin(t * Math.PI) * 0.04 : 1
}

function startPoint(move: CheckerMove, side: Side, viewer: Side, board: Board) {
  if (move.from === 25) {
    const count = Math.max(1, board.bar[side])
    return xy(barCheckerCentre(count - 1, count, side === viewer))
  }
  const p = relativeForViewer(move.from, side, viewer)
  const g = pointGeometry(p)
  const abs = toAbsolute(p, viewer)
  const count = Math.max(1, Math.abs(board.points[abs] ?? 1))
  return xy(checkerCentre(g, count - 1, count))
}

function endPoint(move: CheckerMove, side: Side, viewer: Side, board: Board) {
  if (move.to === 0) {
    const rect = trayRect(side === viewer)
    return { x: rect.x + rect.width / 2, y: trayCheckerY(board.off[side], side === viewer) }
  }
  const p = relativeForViewer(move.to, side, viewer)
  const g = pointGeometry(p)
  const abs = toAbsolute(p, viewer)
  const existing = Math.abs(board.points[abs] ?? 0)
  // A hit leaves the point empty for the arriving checker; otherwise it stacks on what is there.
  const index = move.hit ? 0 : existing
  return xy(checkerCentre(g, index, index + 1))
}

const xy = (c: { cx: number; cy: number }) => ({ x: c.cx, y: c.cy })

/* ═══════════════════════ dice ═══════════════════════ */

const PIP_LAYOUT: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.28, 0.28], [0.72, 0.72]],
  3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
  4: [[0.29, 0.29], [0.71, 0.29], [0.29, 0.71], [0.71, 0.71]],
  5: [[0.28, 0.28], [0.72, 0.28], [0.5, 0.5], [0.28, 0.72], [0.72, 0.72]],
  6: [[0.29, 0.24], [0.71, 0.24], [0.29, 0.5], [0.71, 0.5], [0.29, 0.76], [0.71, 0.76]],
}

/**
 * The dice, in the colours of whoever rolled them — an ivory die with forest pips for A, the inverse
 * for B — so whose roll it is is readable without a label.
 */
function Dice({
  dice, viewer, turn,
}: {
  dice: { values: [number, number]; spent?: number[] }
  viewer: Side
  turn: Side | null
}) {
  const size = 54
  const gap = 16
  const roller = turn ?? viewer
  const mine = roller === viewer

  // The dice live in the empty band between the two rows of point tips, nudged toward whoever rolled
  // them. Putting them in the roller's HALF — which is where they land on a physical board — means
  // they sit on top of a checker column whenever that column is full, and a die you cannot read is
  // worse than a die in a slightly unrealistic place. The band is always clear, and the offset plus
  // the die's colour still say whose roll it is.
  const bandCentre = (PLAYFIELD.top + BOARD.pointHeight + (PLAYFIELD.bottom - BOARD.pointHeight)) / 2
  const cy = bandCentre + (mine ? 22 : -22)
  const startX = BAR_CENTRE - (size * 2 + gap) / 2 + (mine ? 236 : -236)

  const spent = dice.spent ?? []
  const light = roller === 'a'

  return (
    <g>
      {dice.values.map((value, i) => {
        const x = startX + i * (size + gap)
        const y = cy - size / 2
        const isSpent = spent.filter((s) => s === value).length > countBefore(dice.values, value, i)
        return (
          <g key={i} className={`bgm-die ${isSpent ? 'bgm-die-spent' : ''}`} filter="url(#bgm-checker-shadow)">
            <rect
              x={x} y={y} width={size} height={size} rx="11"
              fill={light ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
              stroke="var(--bgm-gold, #c79226)" strokeOpacity="0.55" strokeWidth="1.3"
            />
            {(PIP_LAYOUT[value] ?? []).map(([px, py], k) => (
              <circle
                key={k}
                cx={x + px * size}
                cy={y + py * size}
                r={size * 0.075}
                fill={light ? 'var(--bgm-checker-a-ink, #1a1814)' : 'var(--bgm-checker-b-ink, #f6f4ed)'}
              />
            ))}
          </g>
        )
      })}
    </g>
  )
}

const countBefore = (values: number[], value: number, index: number) =>
  values.slice(0, index).filter((v) => v === value).length

/* ═══════════════════════ pip counts ═══════════════════════ */

function Pips({ board, viewer, opponent }: { board: Board; viewer: Side; opponent: Side }) {
  const mine = pips(board, viewer)
  const theirs = pips(board, opponent)
  return (
    <g aria-hidden="true">
      <text x={BOARD.frame + 10} y={BOARD.height - 8} fontSize="13" fontWeight="700" fill="var(--bgm-gold-lite, #e8c578)" opacity="0.75">
        {mine}
      </text>
      <text x={BOARD.frame + 10} y={16} fontSize="13" fontWeight="700" fill="var(--bgm-gold-lite, #e8c578)" opacity="0.75">
        {theirs}
      </text>
    </g>
  )
}

function pips(board: Board, side: Side): number {
  let total = board.bar[side] * 25
  for (let p = 1; p <= POINT_COUNT; p++) total += myCount(board, p, side) * p
  return total
}
