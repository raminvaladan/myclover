'use client'

/**
 * MY CLOVER — the backgammon table.
 *
 * A pure presenter. It takes a position and some callbacks and draws a board; it holds no game, talks
 * to no server, and decides no rules. Legality is the C# engine's job — this component only ever
 * highlights targets it was handed. Keeping that line sharp is what lets a live match drop in behind
 * the same props, and what lets this same markup be the hero image on the public landing page.
 *
 * Rendered as inline SVG, all of it: crisp at any DPI, every point and checker is a real element that
 * can take a focus ring and an aria-label, and the colours come from CSS custom properties so theming
 * and reduced motion cost nothing.
 *
 * Everything is drawn from the VIEWER's seat — their home board bottom-right — so neither player is
 * ever asked to read the board upside-down.
 *
 * ── The visual rule ──────────────────────────────────────────────────────────────────────────────
 * Colour is spent almost nowhere, so that spending it means something. The cloth is one flat emerald;
 * the points are translucent light and dark washes OVER it rather than paint; there is no outline on
 * anything. What is playable is lit — a soft same-hue glow where the checker would land — because a
 * ring drawn around a triangle competes with the triangle for the same edge.
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  BAR_CENTRE,
  BAR_LEFT,
  BAR_POINT,
  BAR_STACK_VISIBLE,
  BOARD,
  OFF_POINT,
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
  visibleInStack,
  type Board,
  type CheckerMove,
  type PointGeometry,
  type Side,
} from '@/lib/games/backgammon-board'
import type { Flight } from '@/lib/games/backgammon-flight'
import { DURATION, EASE, hitArcPoint, motionDuration, prefersReducedMotion } from '@/lib/games/backgammon-motion'
import { boardPan } from '@/lib/games/table-sound-design'
import './board.css'

/**
 * The default for `flights`, hoisted to module scope.
 *
 * ⚠️ Not a cosmetic detail: `flights = []` in the parameter list would build a fresh array on every
 * render, and `Checkers` takes it as a prop. The memo on this component is load-bearing — the page
 * repaints five times a second for its clock — and a new array each time is exactly the kind of change
 * that switches it off with nothing in the diff that looks like a performance change.
 */
const NO_FLIGHTS: readonly Flight[] = []

/**
 * Something that wants to know a physical event happened, and **where on the screen it happened**.
 *
 * The board is the only thing that knows the second half, which is why the position is carried here
 * rather than looked up by the sound engine: `pan` is already in screen space, with the quarter turn
 * a phone applies to the whole SVG folded in (`boardPan`). A listener that does not care about place
 * ignores the argument and nothing about the board changes.
 */
type CueSink = (cue: 'checker' | 'hit' | 'bearOff' | 'dice', where?: { pan?: number }) => void

export interface BackgammonBoardProps {
  board: Board
  /** Whose seat we are drawing from. Their home board is bottom-right. */
  viewer: Side
  /** Whose turn it is — decides whose colour the dice wear and which half they land in. */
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
   * Clicking the bar and the tray: entering from the bar and bearing off are the two moves whose
   * origin and destination are not points, so without these they would need a control outside the
   * board — and a game where two of the moves live in a side panel is not a board, it is a form.
   */
  onBarClick?: () => void
  onTrayClick?: () => void
  /**
   * Checkers crossing the board right now. Presentation only — the board is handed the flights, it never
   * works out what moved.
   *
   * ⚠️ **`board` must be the position BEFORE these moves.** The flights are what carry it to the next
   * one: the checker that left is still on its origin and, on a hit, the blot is still on the square
   * about to be taken, and the flight layer draws both while the resting stacks skip them. A caller that
   * passes the post-move board with a flight will draw one checker twice.
   */
  flights?: readonly Flight[]
  /**
   * Moves to draw as arrows over the board — what a review screen needs and a live table never does.
   * In the MOVER's own numbering, with their side, exactly as the transcript records them.
   */
  arrows?: { moves: CheckerMove[]; side: Side } | null
  onPointClick?: (relativePoint: number) => void
  /** One flight has landed, by its id. The caller advances its own position when it hears this. */
  onFlightEnd?: (id: string) => void
  /** Fires when a checker lands, is hit, bears off, or the dice are thrown — the sound layer's hook. */
  onCue?: CueSink
  /**
   * Turn the board a quarter turn for a portrait phone. Upright at 390px the checkers land at ~20px;
   * rotated they are ~28px and the board fills the screen instead of fighting it. The caller decides —
   * the board does not sniff the viewport, so a page can lay it out however it likes.
   */
  rotated?: boolean
  className?: string
}

/**
 * ⚠️ **Memoized, and the page it lives on depends on that.**
 *
 * 🩸 The table runs a clock that repaints five times a second. This component does not depend on the
 * clock in any way — but it is a child of the component that owns it, so every tick re-rendered the
 * whole board: ~170 SVG nodes, thirty per-checker filters and a hundred-odd 3D-transformed dice
 * elements, twenty times a second's worth of work for a number that changes once a second. On a real
 * match that is what a frozen page looks like.
 *
 * The memo is only half of it: **every prop this takes has to be stable too**, which is why the page
 * hands it `useCallback` handlers and memoized arrays rather than fresh literals. If someone passes an
 * inline arrow here, the memo silently stops working and the table gets slow again with nothing in the
 * diff that looks like a performance change.
 */
function BackgammonBoardInner({
  board,
  viewer,
  turn = null,
  dice = null,
  legalTargets = [],
  selectedPoint = null,
  bearOffTarget = false,
  flights = NO_FLIGHTS,
  arrows = null,
  onPointClick,
  onBarClick,
  onTrayClick,
  onFlightEnd,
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
        <Cloth />
        <Points targets={targets} onPointClick={onPointClick} board={board} viewer={viewer} rotated={rotated} />
        <Bar board={board} viewer={viewer} selected={selectedPoint === BAR_POINT} onBarClick={onBarClick} />
        <Trays board={board} viewer={viewer} target={bearOffTarget} onTrayClick={onTrayClick} />
        {/* One filter for all thirty checkers instead of thirty filters.
            🩸 An SVG `filter` is a raster pass: the element is drawn to an offscreen surface, blurred,
            and composited back. Per checker that is thirty offscreen surfaces on every paint. Hung on
            the group it is one — and it looks the same, because the checkers in a stack do not overlap
            (the geometry leaves 3px between them), so the group's silhouette still has every disc's
            outline in it. The lifted checker keeps its own, larger shadow: there is only ever one. */}
        <g filter="url(#bgm-checker-shadow)">
          <Checkers
            board={board}
            viewer={viewer}
            selectedPoint={selectedPoint}
            flights={flights}
            rotated={rotated}
          />
        </g>
        {/* After the stacks and before the checkers in flight: the ghost previews an arrival, so a
            checker actually arriving belongs on top of it. This is the whole fix for a hint that was
            being painted underneath the position it described. */}
        <Landing board={board} viewer={viewer} targets={targets} bearOff={bearOffTarget} />
        <Flights
          flights={flights}
          viewer={viewer}
          board={board}
          onFlightEnd={onFlightEnd}
          onCue={onCue}
          rotated={rotated}
        />
        {arrows && <Arrows moves={arrows.moves} side={arrows.side} viewer={viewer} />}
        <Dice dice={dice} roller={turn ?? viewer} viewer={viewer} onCue={onCue} rotated={rotated} />
        <Pips board={board} viewer={viewer} opponent={opponent} rotated={rotated} />
      </svg>
    </div>
  )
}

const BackgammonBoard = memo(BackgammonBoardInner)
export default BackgammonBoard

/* ═══════════════════════ materials ═══════════════════════ */

/**
 * Gradients, the cloth's weave and the contact shadow.
 *
 * The weave is a `<pattern>` of 1px dots rather than a turbulence filter: a filter has to be
 * rasterised over the whole playfield on every repaint, and at this size the two are indistinguishable
 * — except that one of them costs nothing.
 */
function Defs() {
  return (
    <defs>
      <pattern id="bgm-weave" width="14" height="14" patternUnits="userSpaceOnUse">
        <circle cx="3" cy="3" r="1.1" fill="#fff" fillOpacity="0.05" />
        <circle cx="10" cy="10" r="1.1" fill="#000" fillOpacity="0.05" />
      </pattern>

      <radialGradient id="bgm-checker-a" cx="34%" cy="28%" r="82%">
        <stop offset="0%" stopColor="#FFFFFC" />
        <stop offset="62%" stopColor="var(--bgm-checker-a, #F6F4ED)" />
        <stop offset="100%" stopColor="var(--bgm-checker-a-edge, #CFC9B6)" />
      </radialGradient>
      <radialGradient id="bgm-checker-b" cx="34%" cy="28%" r="82%">
        <stop offset="0%" stopColor="#38493F" />
        <stop offset="62%" stopColor="var(--bgm-checker-b, #17241D)" />
        <stop offset="100%" stopColor="var(--bgm-checker-b-edge, #050A07)" />
      </radialGradient>

      {/* The glow that marks a legal landing square. Fades to nothing well before its edge, so it
          reads as light falling on the cloth and never acquires a rim of its own. */}
      <radialGradient id="bgm-landing" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="var(--bgm-glow, rgba(174,236,203,0.42))" />
        <stop offset="55%" stopColor="var(--bgm-glow-soft, rgba(174,236,203,0.16))" />
        <stop offset="100%" stopColor="var(--bgm-glow-soft, rgba(174,236,203,0.16))" stopOpacity="0" />
      </radialGradient>

      {/* Contact shadow — what makes a checker sit ON the cloth instead of floating over it. */}
      <filter id="bgm-checker-shadow" x="-45%" y="-45%" width="190%" height="190%">
        <feDropShadow dx="0" dy="2" stdDeviation="2.2" floodColor="#04120B" floodOpacity="0.5" />
      </filter>
      <filter id="bgm-lift-shadow" x="-70%" y="-70%" width="240%" height="240%">
        <feDropShadow dx="0" dy="10" stdDeviation="8" floodColor="#04120B" floodOpacity="0.55" />
      </filter>
    </defs>
  )
}

/**
 * The cloth: one flat emerald, a rail a shade deeper around it, and the weave over the lot.
 *
 * No frame, no bevel, no inlay. The board is a surface a game happens on; anything drawn to look like
 * furniture is competing with the checkers for attention and losing the game something.
 */
function Cloth() {
  return (
    <g>
      <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx="20" fill="var(--bgm-rail, #1B4433)" />
      <rect
        x={PLAYFIELD.left} y={BOARD.frame}
        width={PLAYFIELD.right - PLAYFIELD.left}
        height={BOARD.height - BOARD.frame * 2}
        rx="10"
        fill="var(--bgm-cloth, #2E6B50)"
      />
      <rect x="0" y="0" width={BOARD.width} height={BOARD.height} rx="20" fill="url(#bgm-weave)" />
    </g>
  )
}

/* ═══════════════════════ upright text on a turned board ═══════════════════════ */

/**
 * The counter-rotation every piece of TEXT inside the board needs in portrait.
 *
 * `board.css` turns the whole SVG a quarter turn for a portrait phone, so anything with an up
 * direction — a point number, a stack count, a pip total — lands on its side. **A board seen from the
 * side of the table looks exactly like the rotated one; a board whose NUMBERS are sideways looks
 * broken**, and that is what made a correctly-sized board read as a bug. Turning the glyphs back by
 * 90° about their own anchor is the whole fix.
 *
 * Deliberate and per element, which is the sharp version of the old rule: it was never "avoid text
 * inside the board", it is "text inside the board carries a counter-rotation". A ring or a ghost
 * checker survives rotation on its own; text never does.
 *
 * `dominant-baseline: central` comes with it and is not cosmetic. Rotating about the anchor maps the
 * glyph box's local x to the board's y, so with an ordinary alphabetic baseline the turned text hangs
 * off its anchor in both axes; central makes the anchor the centre, which is what lets the label be
 * placed by the band it has to fit inside.
 */
function uprightText(
  rotated: boolean,
  x: number,
  y: number,
): { transform?: string; dominantBaseline?: 'central' } {
  return rotated ? { transform: `rotate(-90 ${x} ${y})`, dominantBaseline: 'central' } : {}
}

/**
 * The middle of the label band, top and bottom — where a COUNTER-ROTATED number has to be centred.
 *
 * Turned, a label's height on the board is its text WIDTH, so it has to be centred in the 22-unit band
 * rather than sat on a baseline inside it. That also caps how large it can be: two digits occupy about
 * 1.14× the font size, so the band allows about **19 units**, which is ~8.9 CSS px on a 390px phone.
 * ⚠️ Genuinely bigger numbers need `BOARD.labelBand` to grow, and that moves `PLAYFIELD` and therefore
 * every point and checker on the board — a re-geometry, which this phase deliberately is not.
 */
const LABEL_MID_TOP = BOARD.frame + BOARD.labelBand / 2
const LABEL_MID_BOTTOM = BOARD.height - BOARD.frame - BOARD.labelBand / 2

/* ═══════════════════════ points ═══════════════════════ */

function Points({
  board, viewer, targets, rotated, onPointClick,
}: {
  board: Board
  viewer: Side
  targets: Set<number>
  rotated: boolean
  onPointClick?: (p: number) => void
}) {
  const points = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    const g = pointGeometry(p)
    // Alternating light/dark by point number, so the two shades interleave the way a real board does.
    const light = p % 2 === 1
    const path = `M ${g.x} ${g.baseY} L ${g.x + BOARD.pointWidth} ${g.baseY} L ${g.cx} ${g.tipY} Z`
    const isTarget = targets.has(p)
    const occ = occupantAt(board, toAbsolute(p, viewer))

    // Where an arriving checker would come to rest — which is where the light belongs.
    const landing = landingSlot(g, occ, viewer)
    const numY = rotated
      ? (g.isTop ? LABEL_MID_TOP : LABEL_MID_BOTTOM)
      : (g.isTop ? BOARD.frame + 16 : BOARD.height - BOARD.frame - 6)

    points.push(
      <g key={p} className={`bgm-point ${isTarget ? 'bgm-point-target' : ''}`}>
        <path
          d={path}
          fill={light ? 'var(--bgm-point-light, rgba(246,244,237,0.16))' : 'var(--bgm-point-dark, rgba(8,26,18,0.22))'}
        />
        <path className="bgm-point-wash" d={path} fill="var(--bgm-glow-soft, rgba(174,236,203,0.16))" />
        <circle
          className="bgm-target-glow"
          cx={landing.cx}
          cy={landing.cy}
          r={BOARD.checkerRadius * 1.35}
          fill="url(#bgm-landing)"
        />

        {/* Turned, the label is centred in the band; upright it keeps the baseline it always had.
            ⚠️ The SIZE lives in `board.css` (`.bgm-rotated .bgm-point-num`) and not here, because a CSS
            `font-size` rule beats a presentation attribute and the class already carries one. */}
        <text
          className="bgm-point-num"
          x={g.cx}
          y={numY}
          textAnchor="middle"
          {...uprightText(rotated, g.cx, numY)}
        >
          {p}
        </text>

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
          aria-label={pointLabel(p, occ, viewer, isTarget)}
          onClick={() => onPointClick?.(p)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onPointClick?.(p)
            }
          }}
        />
        {/* Sibling of the hit rect so `:focus-visible +` can reach it — a keyboard ring that is drawn
            by the shape underneath would be clipped by the triangle it belongs to. */}
        <path
          className="bgm-point-focus"
          d={path}
          fill="none"
          stroke="var(--bgm-gold-lite, #E8C578)"
          strokeWidth="3"
          strokeLinejoin="round"
        />
      </g>,
    )
  }
  return <>{points}</>
}

/**
 * Colour never carries meaning alone: what is on a point is also stated in words — and so, now, is
 * whether you may move there. The ghost checker is the visual half of that hint; without this it was
 * the ONLY half, so a screen reader was told what is on a point but never that it is a destination.
 *
 * ⚠️ English, like every other aria string on this board (`Backgammon board`, the bar, the tray). The
 * board is a pure presenter with no `useTranslations` — giving it one means giving it a prop or a hook,
 * and every prop here is memo-critical. Pre-existing and out of this phase's scope; noted rather than
 * quietly widened.
 */
function pointLabel(
  point: number,
  occ: { side: Side | null; count: number },
  viewer: Side,
  isTarget = false,
): string {
  const hint = isTarget ? (isBlot(occ, viewer) ? ' — you can move here, hitting' : ' — you can move here') : ''
  if (!occ.side || occ.count === 0) return `Point ${point}, empty${hint}`
  const who = occ.side === viewer ? 'your' : "opponent's"
  return `Point ${point}, ${occ.count} ${who} ${occ.count === 1 ? 'checker' : 'checkers'}${hint}`
}

function Bar({
  board, viewer, selected, onBarClick,
}: {
  board: Board
  viewer: Side
  selected: boolean
  onBarClick?: () => void
}) {
  const top = BOARD.frame
  const height = BOARD.height - BOARD.frame * 2
  const mine = board.bar[viewer]

  return (
    <g className={selected ? 'bgm-bar-selected' : ''}>
      <rect x={BAR_LEFT} y={top} width={BOARD.barWidth} height={height} fill="var(--bgm-rail, #1B4433)" />
      {selected && (
        <rect
          x={BAR_LEFT} y={top} width={BOARD.barWidth} height={height}
          fill="var(--bgm-glow-soft, rgba(174,236,203,0.16))"
        />
      )}
      {onBarClick && mine > 0 && (
        <rect
          className="bgm-point-hit"
          fill="transparent"
          x={BAR_LEFT} y={top} width={BOARD.barWidth} height={height}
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
              className="bgm-tray-well"
              x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx="9"
              fill={isTarget ? 'var(--bgm-glow-soft, rgba(174,236,203,0.16))' : 'rgba(4,18,11,0.26)'}
            />
            {/* Borne-off checkers lie flat and stack — the one place on the board where a tall column
                is the point, because it is a progress bar you can count. */}
            {Array.from({ length: count }, (_, i) => (
              <rect
                key={i}
                x={rect.x + 9}
                y={trayCheckerY(i, isViewer)}
                width={rect.width - 18}
                height="11"
                rx="4"
                fill={side === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
              />
            ))}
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

/* ═══════════════════════ checkers ═══════════════════════ */

function Checkers({
  board, viewer, selectedPoint, flights, rotated,
}: {
  board: Board
  viewer: Side
  selectedPoint: number | null
  flights: readonly Flight[]
  rotated: boolean
}) {
  const opponent: Side = viewer === 'a' ? 'b' : 'a'
  const nodes: React.ReactNode[] = []
  // Whatever the flight layer is drawing, the resting stacks skip — see `skippedByFlights`.
  const skip = skippedByFlights(flights, viewer)

  for (let p = 1; p <= POINT_COUNT; p++) {
    const abs = toAbsolute(p, viewer)
    const occ = occupantAt(board, abs)
    if (!occ.side || occ.count === 0) continue

    const g = pointGeometry(p)
    const remaining = Math.max(0, occ.count - (skip.get(p) ?? 0))
    if (remaining === 0) continue
    const drawn = visibleInStack(remaining)

    for (let i = 0; i < drawn; i++) {
      const { cx, cy } = checkerCentre(g, i, remaining)
      const isTop = i === drawn - 1
      nodes.push(
        <Checker
          key={`${p}-${i}`}
          cx={cx}
          cy={cy}
          side={occ.side}
          lifted={isTop && selectedPoint === p}
          badge={isTop && remaining > BOARD.stackAtFullSize ? remaining : null}
          rotated={rotated}
        />,
      )
    }
  }

  // bar — a checker entering from it is in the air, so the channel is one shorter while it flies
  for (const side of [viewer, opponent]) {
    const count = Math.max(0, board.bar[side] - (skip.get(-barKey(side)) ?? 0))
    const drawn = Math.min(count, BAR_STACK_VISIBLE)
    for (let i = 0; i < drawn; i++) {
      const { cx, cy } = barCheckerCentre(i, count, side === viewer)
      nodes.push(
        <Checker
          key={`bar-${side}-${i}`}
          cx={cx}
          cy={cy}
          side={side}
          static
          badge={i === drawn - 1 && count > BAR_STACK_VISIBLE ? count : null}
          rotated={rotated}
        />,
      )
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
  rotated = false,
}: {
  cx: number
  cy: number
  side: Side
  lifted?: boolean
  badge?: number | null
  static?: boolean
  opacity?: number
  scale?: number
  /** Only the count badge cares: it is the one piece of TEXT a checker can carry. */
  rotated?: boolean
}) {
  const r = BOARD.checkerRadius
  const fill = side === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'
  const ink = side === 'a' ? 'var(--bgm-checker-a-ink, #1A1814)' : 'var(--bgm-checker-b-ink, #F6F4ED)'

  return (
    <g
      className={`bgm-checker ${isStatic ? 'bgm-checker-static' : ''} ${lifted ? 'bgm-checker-lifted' : ''}`}
      // Only the picked-up checker carries a filter of its own — the rest share the group's, above.
      filter={lifted ? 'url(#bgm-lift-shadow)' : undefined}
      opacity={opacity}
      transform={scale === 1 ? undefined : `translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`}
      aria-hidden="true"
    >
      <circle cx={cx} cy={cy} r={r} fill={fill} />
      {/* One inset ring, not three. It is what turns a disc into a checker; a second and a third turn
          it back into a target. */}
      <circle
        cx={cx} cy={cy} r={r * 0.62}
        fill="none"
        stroke={side === 'a' ? '#000' : '#fff'}
        strokeOpacity="0.10"
        strokeWidth="2"
      />
      {badge !== null && (
        // Turned, `central` puts the anchor at the glyph's centre, so the +7 baseline nudge the upright
        // badge needs would double-count. The upright path keeps exactly the numbers it always had.
        <text
          x={cx}
          y={rotated ? cy : cy + 7}
          textAnchor="middle"
          fontSize="21"
          fontWeight="800"
          fill={ink}
          opacity="0.92"
          {...uprightText(rotated, cx, cy)}
        >
          {badge}
        </text>
      )}
    </g>
  )
}

/* ═══════════════════════ the landing preview ═══════════════════════ */

/**
 * The slot an arriving checker takes on a point.
 *
 * Landing on a lone enemy checker sends it to the bar, so the arrival sits at the BOTTOM of the stack
 * rather than on top of it — which is why this counts only the viewer's own checkers. Shared by the
 * glow under the pieces and the ghost over them, because two copies of this arithmetic is two places
 * for the hint to end up in the wrong slot.
 */
function landingSlot(geometry: PointGeometry, occupant: { side: Side | null; count: number }, viewer: Side) {
  const mine = occupant.side === viewer ? occupant.count : 0
  return checkerCentre(geometry, Math.min(mine, BOARD.stackAtFullSize - 1), mine + 1)
}

/**
 * Where the checker you are holding will come to rest — drawn ABOVE the stacks.
 *
 * 🩸 **This layer exists because the glow underneath it could not be seen.** `.bgm-target-glow` is
 * drawn inside each point's own `<g>` and the stacks render later; SVG has no z-index, so paint order
 * is final and any point holding even one checker covered its own hint — which is every point a player
 * actually moves to. The position was never wrong (`landingSlot` above is the same arithmetic the glow
 * always used); it was painted under thirty checkers. **So the fix is a layer, not a tint** — and ONE
 * layer for every kind of target rather than a nudge inside each, because a per-point fix would have
 * left the tray just as broken.
 *
 * ── Why a ghost checker and not simply a brighter glow ────────────────────────────────────────────
 * A glow on top of a checker is a smudge: it says *something is here*, which the player can already
 * see. A translucent checker in their own colour, in the exact slot the arrival will occupy, says
 * *yours goes here* — and on a point holding a lone enemy checker it says the rest of the rule too,
 * because it is drawn directly over the blot that is about to go to the bar. A beginner learns hitting
 * by watching where the ghost lands, which is worth more than a tooltip and needs no translating.
 *
 * The glow **stays** where it is, under the pieces: light falling on cloth belongs beneath the things
 * standing on it, and on a bare point the two read as one thing — a lit slot with your checker
 * sketched into it. Nothing about the empty-point case changes.
 *
 * ⚠️ **No new props, on purpose.** Whether a target is a hit is derived here from the board and the
 * viewer, both of which this component already has. The page's memo is load-bearing and every prop
 * crossing into this board has to be stabilised at the call site — a `hits: number[]` would have been
 * a fresh array on every render and would have switched that memo off silently.
 *
 * ⚠️ **Nothing here animates, deliberately.** Six ghosts can be on screen at once and the glow beneath
 * each one already breathes; a second animation per target would double the phone's per-frame paint for
 * a signal that is not about time. It also means this layer looks identical under
 * `prefers-reduced-motion` and needs no rule there.
 */
function Landing({
  board, viewer, targets, bearOff,
}: {
  board: Board
  viewer: Side
  targets: Set<number>
  bearOff: boolean
}) {
  if (targets.size === 0 && !bearOff) return null

  const ghosts: React.ReactNode[] = []
  for (let p = 1; p <= POINT_COUNT; p++) {
    if (!targets.has(p)) continue
    const g = pointGeometry(p)
    const occ = occupantAt(board, toAbsolute(p, viewer))
    const { cx, cy } = landingSlot(g, occ, viewer)
    ghosts.push(<GhostChecker key={p} cx={cx} cy={cy} side={viewer} hit={isBlot(occ, viewer)} />)
  }

  if (bearOff) ghosts.push(<GhostSlab key="off" board={board} viewer={viewer} />)

  return (
    // 🩸 `pointer-events` is a presentation ATTRIBUTE here and not a stylesheet rule, and that is the
    // whole reason this layer is safe to add. Paint order is hit-test order in SVG, so a layer drawn
    // over the checkers is also drawn over the invisible hit rectangles inside each point — this `<g>`
    // would otherwise swallow the tap on every square it is advertising. board.css records that exact
    // bug happening once already, when the checkers were what received the tap. A hint that makes the
    // square unclickable if a stylesheet is late is worse than no hint.
    <g className="bgm-landing" pointerEvents="none" aria-hidden="true">
      {ghosts}
    </g>
  )
}

/** A lone enemy checker: arriving on it sends it to the bar. */
const isBlot = (occupant: { side: Side | null; count: number }, viewer: Side): boolean =>
  occupant.side !== null && occupant.side !== viewer && occupant.count === 1

/**
 * One previewed arrival.
 *
 * 🩸 **Two strokes, not one, and that is not decoration.** The hardest case this phase has to satisfy
 * is a ghost sitting on top of five of the player's OWN ivory checkers, and no single light colour
 * reads against both #F6F4ED and #17241D — the two checker colours it has to survive. A dark stroke
 * under a bright one does, on any background the board has: the same trick the contact shadow plays.
 *
 * 🩸 **And the dash pattern is shared, which took seeing it to work out.** Drawn as a continuous ring
 * the dark one is naked in every gap, so a ghost over an ivory checker came out as a heavy two-tone rim
 * — the checker read as a different colour rather than as one with a mark on it. Dashed in phase, the
 * dark exists only under the gold, and round caps make it a hair longer at each end, which is exactly
 * the halo the gold needs and nothing more.
 *
 * 🩸 **The ring goes round the SLOT, just outside the checker, and that is the second thing seeing it
 * settled.** Inside the disc it lies on whatever is already there, and on a full stack of the player's
 * own ivory checkers that is the one background gold cannot beat. Outside, it is on cloth — the highest
 * contrast the board has — for every occupancy, and it says *this slot* rather than *this checker*,
 * which is the more accurate of the two claims anyway.
 *
 * The dash count is computed rather than chosen so the pattern closes exactly. A dashed ring with a
 * seam in it looks like a rendering fault, which is the last thing a hint should look like.
 */
function GhostChecker({ cx, cy, side, hit }: { cx: number; cy: number; side: Side; hit: boolean }) {
  const r = BOARD.checkerRadius
  const ringR = r + 3
  const segments = 9
  const step = (2 * Math.PI * ringR) / segments
  const dashes = `${(step * 0.6).toFixed(2)} ${(step * 0.4).toFixed(2)}`

  return (
    <g className={`bgm-ghost ${hit ? 'bgm-ghost-hit' : ''}`}>
      {/* Their own checker, sketched. Presentation attributes throughout: a hint that appears only once
          the stylesheet has arrived is missing at exactly the moment something is already wrong. */}
      <circle
        cx={cx} cy={cy} r={r}
        fill={side === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
        opacity="0.4"
      />
      <circle
        cx={cx} cy={cy} r={ringR}
        fill="none" stroke="#04120B" strokeOpacity="0.45" strokeWidth="5.6"
        strokeLinecap="round" strokeDasharray={dashes}
      />
      <circle
        cx={cx} cy={cy} r={ringR}
        fill="none"
        // Gold is spent on "what you may do next" and nothing else — board.css says so, and this is
        // that. A hit spends the one other colour the board owns, because it is the one move that
        // costs the other player something.
        stroke={hit ? 'var(--bgm-hit, #E0705A)' : 'var(--bgm-pick, rgba(232,197,120,0.85))'}
        // 3.2 board units, which is where the phone decided it: at the 0.41 scale Phase 0 measured,
        // 2.6 came out at 1.07 CSS px — a line that exists rather than one that tells you something.
        // This is 1.3 px of gold inside 2.3 px of mark, and it is still under the 3 of the focus ring.
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeDasharray={dashes}
      />
    </g>
  )
}

/**
 * The same preview for bearing off: the slab the next checker will lie as, in the viewer's tray.
 *
 * The tray had the identical occlusion problem — its "bear off here" glow is the well's own fill, and
 * the borne-off slabs are drawn over it, so the hint faded out exactly as the game approached the
 * moment it matters most.
 *
 * Solid stroke rather than dashed, and it is the one place the two previews differ on purpose: at the
 * phone scale Phase 0 measured, this slab is about 22px across, where a dash pattern is noise instead
 * of a signal. It sits just OUTSIDE the slab for the same reason the ring does — on the well, where
 * there is contrast, rather than on a checker.
 */
function GhostSlab({ board, viewer }: { board: Board; viewer: Side }) {
  const rect = trayRect(true)
  const y = trayCheckerY(board.off[viewer], true)
  const x = rect.x + 9
  const width = rect.width - 18
  const out = 3

  return (
    <g className="bgm-ghost">
      <rect
        x={x} y={y} width={width} height="11" rx="4"
        fill={viewer === 'a' ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
        opacity="0.4"
      />
      <rect
        x={x - out} y={y - out} width={width + out * 2} height={11 + out * 2} rx="6"
        fill="none" stroke="#04120B" strokeOpacity="0.45" strokeWidth="5"
      />
      <rect
        x={x - out} y={y - out} width={width + out * 2} height={11 + out * 2} rx="6"
        fill="none" stroke="var(--bgm-pick, rgba(232,197,120,0.85))" strokeWidth="2.6"
      />
    </g>
  )
}

/* ═══════════════════════ checkers in flight ═══════════════════════ */

/**
 * The checkers crossing the board, drawn over the resting stacks.
 *
 * 🩸 **This layer replaced a `requestAnimationFrame` loop that called `setState` four times a frame —
 * and the loop was never running on the live table anyway.** The page never passed `animating`, so a
 * real match teleported every checker; only the admin preview ever animated one. So the per-frame React
 * render was not the cause of anything a player saw, and the fix here is not an optimisation, it is the
 * animation the table never had.
 *
 * ── What drives it ───────────────────────────────────────────────────────────────────────────────
 * A straight travel is a transform between two known points, so it is **a CSS transition**: two style
 * writes total, and the browser owns every frame in between. The motion module's own header asked for
 * exactly this — *"Everything else is CSS, where the compositor can run it off the main thread for
 * free"* — and a `transform` on an SVG element is in USER UNITS, which is what makes the board's own
 * coordinates usable directly.
 *
 * ⚠️ The compositor is a hope, not a promise: WebKit does not reliably give an SVG sub-element its own
 * layer, so this may still repaint on the main thread. What it can no longer do is re-render React, and
 * that is the part that was certain.
 *
 * The **arc** a hit checker takes to the bar is a Bézier in two axes and no transition can express it,
 * so that one keeps a `requestAnimationFrame` loop — but it writes `element.style.transform` directly
 * and **never touches React state**, which is the whole difference.
 *
 * 🩸 **No filter on this layer, deliberately.** The old flight rendered inside
 * `<g filter="url(#bgm-checker-shadow)">`, so every frame re-ran an `feDropShadow` over 190% of the
 * group's bounding box — and on a hit that box spans the entire arc, which measured out at roughly
 * 600 000 device pixels of Gaussian blur per frame at DPR 3. The file's own argument for why thirty
 * resting checkers share ONE filter applies with far more force to the one element that moves. A
 * checker in the air has no contact shadow to cast anyway.
 */
function Flights({
  flights, viewer, board, onFlightEnd, onCue, rotated,
}: {
  flights: readonly Flight[]
  viewer: Side
  /** The position BEFORE these moves — the flights are what carries the board to the next one. */
  board: Board
  onFlightEnd?: (id: string) => void
  onCue?: CueSink
  /** Only so the cue knows which way round the board is; nothing here is drawn differently. */
  rotated: boolean
}) {
  if (flights.length === 0) return null
  return (
    <g className="bgm-flights" pointerEvents="none" aria-hidden="true">
      {flights.map((f) => (
        <FlyingChecker
          key={f.id}
          flight={f}
          viewer={viewer}
          board={board}
          onFlightEnd={onFlightEnd}
          onCue={onCue}
          rotated={rotated}
        />
      ))}
    </g>
  )
}

function FlyingChecker({
  flight, viewer, board, onFlightEnd, onCue, rotated,
}: {
  flight: Flight
  viewer: Side
  board: Board
  onFlightEnd?: (id: string) => void
  onCue?: CueSink
  rotated: boolean
}) {
  const { id, move, side } = flight
  const travel = useRef<SVGGElement>(null)
  const arc = useRef<SVGGElement>(null)
  /** Held in refs so a re-render of the page — the clock ticks five times a second — cannot restart a
   *  transition that is already in the air. */
  const done = useRef(false)
  const cue = useRef(onCue)
  const end = useRef(onFlightEnd)
  useEffect(() => { cue.current = onCue; end.current = onFlightEnd })

  const from = startPoint(move, side, viewer, board)
  const to = endPoint(move, side, viewer, board)
  // Where the sound is. The ARRIVAL, not the departure: the cue fires on contact, and contact happens
  // where the checker lands — including a bear-off, which lands in a tray at one edge of the board and
  // should be heard over there.
  const pan = boardPan(to.x, to.y, rotated)
  const bearingOff = move.to === OFF_POINT
  const other = opponentOfSide(side)
  // Where the blot it knocks off is going. Read from the PRE-move bar count, so it lands in the slot it
  // will actually occupy rather than on top of one already there.
  const barTarget = move.hit
    ? xy(barCheckerCentre(board.bar[other], board.bar[other] + 1, other === viewer))
    : null

  useEffect(() => {
    const el = travel.current
    if (!el) return
    const reduced = prefersReducedMotion()
    const duration = motionDuration(
      bearingOff ? DURATION.bearOff : move.hit ? DURATION.hitToBar : DURATION.checkerTravel,
      reduced,
    )
    const dx = to.x - from.x
    const dy = to.y - from.y
    const ease = bearingOff ? EASE.bearOff : EASE.travel

    let raf = 0
    let timer = 0
    const finish = () => {
      if (done.current) return
      done.current = true
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      cue.current?.(bearingOff ? 'bearOff' : move.hit ? 'hit' : 'checker', { pan })
      end.current?.(id)
    }

    // Two writes and the browser owns the rest. The second is deferred a frame because a transition
    // only runs when the property changes AFTER the starting value has been committed to style.
    el.style.transition = `transform ${duration}ms ${ease}, opacity ${duration}ms linear`
    raf = requestAnimationFrame(() => {
      el.style.transform = bearingOff
        ? `translate(${dx}px, ${dy}px) scale(0.72)`
        : `translate(${dx}px, ${dy}px)`
      if (bearingOff) el.style.opacity = '0.65'

      // The blot's arc: per-frame, because a Bézier is not a transition — but written straight to
      // `style`, so React never renders during it.
      const blot = arc.current
      if (blot && barTarget) {
        const started = performance.now()
        const step = (now: number) => {
          const t = Math.min(1, (now - started) / duration)
          const p = hitArcPoint({ x: to.x, y: to.y }, barTarget, t)
          blot.style.transform = `translate(${p.x - to.x}px, ${p.y - to.y}px)`
          if (t < 1 && !done.current) raf = requestAnimationFrame(step)
        }
        raf = requestAnimationFrame(step)
      }
    })

    el.addEventListener('transitionend', finish)
    // 🩸 A backstop, and it is not belt-and-braces. `motionDuration` returns **1ms** under reduced
    // motion precisely because a zero-length transition fires no `transitionend` in some browsers — and
    // a 1ms one is not much safer. An interrupted transition fires nothing either. Without this the
    // board would sit one move behind the server forever, which is the worst failure this phase has.
    timer = window.setTimeout(finish, duration + 140)

    return () => {
      el.removeEventListener('transitionend', finish)
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
    // The flight's identity is the whole input. Re-running on a board reference change would restart a
    // transition mid-air, and the page hands a new board object on every clock tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return (
    <>
      {/* The starting transform is in the JSX rather than written by the effect so that it is committed
          before the first paint — a transition only runs when the property changes from a value the
          element already had. React will not fight the imperative writes that follow: it only touches
          the DOM when the VIRTUAL value changes, and this literal never does.
          The page's state machine guarantees `board` cannot change while a flight is in the air, so
          `from` and `to` are fixed for the flight's whole life. */}
      <g ref={travel} className="bgm-flight" style={{ transform: 'translate(0px, 0px)' }}>
        <Checker cx={from.x} cy={from.y} side={side} static />
      </g>
      {barTarget && (
        <g ref={arc} className="bgm-flight" style={{ transform: 'translate(0px, 0px)' }}>
          <Checker cx={to.x} cy={to.y} side={other} static />
        </g>
      )}
    </>
  )
}

/**
 * Which resting checkers the flight layer is drawing instead, so no checker is drawn twice.
 *
 * The board handed to this component is the position BEFORE the flights, so for each one: the checker
 * that left is still on its origin, and — on a hit — the blot that is about to be sent to the bar is
 * still on the destination. Both are being drawn in flight, so the resting stacks must skip them.
 *
 * 🩸 The old single-flight version only skipped the origin, which is why the admin preview drew **two**
 * blots on every hit: one arcing to the bar and one still sitting on the point it had left. Counting
 * rather than flagging also handles the case a single boolean could not — two flights landing on the
 * same point, which a fast turn produces.
 */
function skippedByFlights(flights: readonly Flight[], viewer: Side): Map<number, number> {
  const skip = new Map<number, number>()
  const bump = (key: number) => skip.set(key, (skip.get(key) ?? 0) + 1)
  for (const f of flights) {
    bump(f.move.from === BAR_POINT ? -barKey(f.side) : relativeForViewer(f.move.from, f.side, viewer))
    // The blot is the OTHER side's, on the square this move lands on.
    if (f.move.hit && f.move.to !== OFF_POINT) {
      bump(relativeForViewer(f.move.to, f.side, viewer))
    }
  }
  return skip
}

/** Bar entries are keyed negatively so one map can hold points and both bars without colliding. */
const barKey = (side: Side): number => (side === 'a' ? 1 : 2)

const opponentOfSide = (s: Side): Side => (s === 'a' ? 'b' : 'a')

function startPoint(move: CheckerMove, side: Side, viewer: Side, board: Board) {
  if (move.from === BAR_POINT) {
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

/* ═══════════════════════ move arrows ═══════════════════════ */

/**
 * The turn that was just played, drawn over the position it produced.
 *
 * A review screen has a problem a live table does not: the board shows where the checkers ARE, and
 * the question being asked is where they CAME FROM. Stepping back and forth to work that out is the
 * reader doing the diffing by hand. An arrow answers it in the same glance as the position.
 *
 * Curved, not straight — a straight line between two points on the same row runs along the row and is
 * hard to tell from the board's own geometry, while an arc leaves the surface and reads as a path.
 * They are drawn ABOVE the checkers and take no pointer events, so they never cost a tap.
 */
function Arrows({
  moves, side, viewer,
}: {
  moves: CheckerMove[]
  side: Side
  viewer: Side
}) {
  if (moves.length === 0) return null

  const anchor = (point: number, fromEnd: boolean) => {
    if (point === BAR_POINT) return { x: BAR_CENTRE, y: BOARD.height / 2 }
    if (point === 0) {
      const r = trayRect(side === viewer)
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }
    const g = pointGeometry(relativeForViewer(point, side, viewer))
    // The far end of the arrow points at the tip of the triangle rather than the stack, so it does
    // not disappear under the checkers it is describing.
    const t = fromEnd ? 0.42 : 0.62
    return { x: g.cx, y: g.baseY + (g.tipY - g.baseY) * t }
  }

  return (
    <g className="bgm-arrows" aria-hidden="true">
      <defs>
        <marker id="bgm-arrowhead" viewBox="0 0 10 10" refX="8" refY="5"
                markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--bgm-arrow, #E8C578)" />
        </marker>
      </defs>
      {moves.map((m, i) => {
        const from = anchor(m.from, true)
        const to = anchor(m.to, false)
        // Bow the curve perpendicular to the travel, scaled to its length so short hops stay flat and
        // long ones lift clear of the board.
        const dx = to.x - from.x
        const dy = to.y - from.y
        const len = Math.hypot(dx, dy) || 1
        const lift = Math.min(90, len * 0.22)
        const mx = (from.x + to.x) / 2 - (dy / len) * lift
        const my = (from.y + to.y) / 2 + (dx / len) * lift
        return (
          <g key={`${m.from}-${m.to}-${i}`}>
            <path
              d={`M ${from.x} ${from.y} Q ${mx} ${my} ${to.x} ${to.y}`}
              fill="none"
              stroke="var(--bgm-arrow, #E8C578)"
              strokeWidth="4"
              strokeLinecap="round"
              markerEnd="url(#bgm-arrowhead)"
              opacity={0.95 - i * 0.14}
            />
            <circle cx={from.x} cy={from.y} r="5.5" fill="var(--bgm-arrow, #E8C578)" opacity={0.95 - i * 0.14} />
          </g>
        )
      })}
    </g>
  )
}

/* ═══════════════════════ dice ═══════════════════════ */

/** Pip positions on a unit face, as fractions. The classic arrangement. */
const PIP_LAYOUT: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.28, 0.28], [0.72, 0.72]],
  3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
  4: [[0.29, 0.29], [0.71, 0.29], [0.29, 0.71], [0.71, 0.71]],
  5: [[0.28, 0.28], [0.72, 0.28], [0.5, 0.5], [0.28, 0.72], [0.72, 0.72]],
  6: [[0.29, 0.24], [0.71, 0.24], [0.29, 0.5], [0.71, 0.5], [0.29, 0.76], [0.71, 0.76]],
}

/**
 * The dice — flat, in the SVG, where the rest of the board is.
 *
 * ── This replaced a real 3D cube, on purpose ─────────────────────────────────────────────────────
 * The cubes worked: six HTML faces under `transform-style: preserve-3d`, tumbling by interpolating to
 * "the rolled face plus a few whole turns". They were also 120 DOM nodes in a 3D-transformed subtree
 * layered over an SVG board, in their own container-query context, and every one of those is a thing
 * that has to be right on every browser and stay right on every repaint. Ramin looked at the result
 * and said: if 3D is hard, flat is fine — it looks the same anyway. He was right, and the model he
 * asked for has flat dice too.
 *
 * So: two rounded squares, a throw that is a short spin-and-settle rather than a rotation in depth,
 * and no layer over the board at all. The die that has been played fades rather than vanishing — it
 * is still part of the roll, it is just spent.
 */
function Dice({
  dice, roller, viewer, onCue, rotated,
}: {
  dice: { values: [number, number]; spent?: number[] } | null
  /** Which SEAT rolled. Decides the dice's colour — they wear that player's checkers. */
  roller: Side
  /** Which seat we are drawing for. Decides which HALF the dice land in. */
  viewer: Side
  onCue?: CueSink
  rotated: boolean
}) {
  // A counter of THROWS, not of values: a repeated double-six is a new throw and has to move, and
  // spending a die is not a throw and must not restart the animation.
  const [throwId, setThrowId] = useState(0)
  const last = useRef<string | null>(null)
  const cue = useRef(onCue)
  useEffect(() => { cue.current = onCue })

  const key = dice ? `${dice.values[0]}-${dice.values[1]}-${roller}` : null

  /* Geometry, hoisted above the effect because the CUE needs it too. None of it depends on `dice`
     itself — only on whose roll it is — so it is safe to compute before the early return below. */
  const size = 62
  const gap = 18
  const mine = roller === viewer
  // The clear band between the two rows of point tips, nudged toward whoever rolled. Putting them in
  // the roller's quadrant — where they land on a real board — means they sit on top of a checker
  // column whenever that column is full, and a die you cannot read is worse than a die in a slightly
  // unrealistic place.
  const band = (PLAYFIELD.top + BOARD.pointHeight + (PLAYFIELD.bottom - BOARD.pointHeight)) / 2
  const startX = BAR_CENTRE - (size * 2 + gap) / 2 + (mine ? 150 : -150)
  // The middle of the pair. The design splits the two dice either side of it, so a roll is two
  // objects in two places rather than one event in the centre.
  const pan = boardPan(startX + size + gap / 2, band, rotated)

  useEffect(() => {
    if (key === null || key === last.current) return
    const first = last.current === null
    last.current = key
    setThrowId((n) => n + 1)
    // Arriving at a table where the dice are already down is not somebody rolling.
    if (!first) cue.current?.('dice', { pan })
    // `pan` is deliberately not a dependency: it is where the dice ARE, read at the moment of the
    // throw, and re-running this effect because the viewport turned would replay the roll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  if (!dice) return null

  /**
   * 🩸 **Colour follows the ROLLER's seat; position follows the VIEWER's.** They are two different
   * questions and I collapsed them into one boolean, which produced a bug that looked like the dice
   * were broken: a player whose checkers are dark rolled and got IVORY dice, because the code was
   * asking "is this my roll?" instead of "whose checkers are these?". On the other screen the same
   * roll came out dark, so the two players disagreed about what colour the dice were.
   *
   * A die wears its owner's checkers. That is what makes whose roll it is readable without a caption,
   * and it has to mean the same thing on both screens.
   */
  const light = roller === 'a'

  const spent = dice.spent ?? []
  const usedBefore = (value: number, index: number) =>
    dice.values.slice(0, index).filter((v) => v === value).length

  return (
    <g className="bgm-dice">
      {dice.values.map((value, i) => {
        const x = startX + i * (size + gap)
        const y = band - size / 2
        const isSpent = spent.filter((s) => s === value).length > usedBefore(value, i)
        return (
          <g
            // Re-keying on the throw restarts the CSS animation; without it a second roll is silent
            // movement-wise, because the element never left the document.
            key={`${throwId}-${i}`}
            className={`bgm-die ${isSpent ? 'bgm-die-spent' : ''} ${i === 0 ? 'a' : 'b'}`}
            style={{ transformOrigin: `${x + size / 2}px ${y + size / 2}px` }}
          >
            <rect
              x={x} y={y} width={size} height={size} rx={13}
              fill={light ? 'url(#bgm-checker-a)' : 'url(#bgm-checker-b)'}
            />
            {(PIP_LAYOUT[value] ?? []).map(([px, py], k) => (
              <circle
                key={k}
                cx={x + px * size}
                cy={y + py * size}
                r={size * 0.082}
                fill={light ? 'var(--bgm-checker-a-ink, #1A1814)' : 'var(--bgm-checker-b-ink, #F6F4ED)'}
              />
            ))}
          </g>
        )
      })}
    </g>
  )
}

/* ═══════════════════════ pip counts ═══════════════════════ */

/**
 * The two numbers in the rail: how many each side has borne off (in the label bands, at the far end of
 * their own tray) and how far each still has to travel (in the clear band between the trays).
 *
 * Both belong beside the trays rather than in the page's chrome, because both are answers to "how is
 * this game going" and the tray is where a player already looks for that.
 */
function Pips({
  board, viewer, opponent, rotated,
}: {
  board: Board
  viewer: Side
  opponent: Side
  rotated: boolean
}) {
  const x = BOARD.width - BOARD.frame - BOARD.trayWidth / 2
  const centre = (trayRect(false).y + trayRect(false).height + trayRect(true).y) / 2
  // Turned, the two off-counts are centred in the label band like the point numbers, and the two pip
  // totals move apart so their turned heights (their text WIDTHS) do not collide inside the tray gap.
  const offTop = rotated ? LABEL_MID_TOP : BOARD.frame + 16
  const offBottom = rotated ? LABEL_MID_BOTTOM : BOARD.height - BOARD.frame - 6
  // ±22 rather than ±17, decided by looking at it: a three-digit total is ~27 units wide, which is its
  // HEIGHT once turned, so 34 units apart left the two reading as one number ("167 167"). 44 apart
  // gives a real gap and still sits inside the 96-unit tray gap.
  const pipTop = rotated ? centre - 22 : centre - 8
  const pipBottom = rotated ? centre + 22 : centre + 24
  return (
    <g aria-hidden="true" textAnchor="middle" fill="var(--bgm-label, rgba(246,244,237,0.52))" fontWeight="700">
      <text x={x} y={offTop} fontSize="17" {...uprightText(rotated, x, offTop)}>{board.off[opponent]}</text>
      <text x={x} y={offBottom} fontSize="17" {...uprightText(rotated, x, offBottom)}>{board.off[viewer]}</text>
      <text x={x} y={pipTop} fontSize="16" opacity="0.8" {...uprightText(rotated, x, pipTop)}>{pips(board, opponent)}</text>
      <text x={x} y={pipBottom} fontSize="16" opacity="0.8" {...uprightText(rotated, x, pipBottom)}>{pips(board, viewer)}</text>
    </g>
  )
}

function pips(board: Board, side: Side): number {
  let total = board.bar[side] * 25
  for (let p = 1; p <= POINT_COUNT; p++) total += myCount(board, p, side) * p
  return total
}
