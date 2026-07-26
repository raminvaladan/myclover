'use client'

/**
 * MY CLOVER — the dice, as actual cubes.
 *
 * ── Why these are not in the SVG with everything else ────────────────────────────────────────────
 * A tumbling die is a rigid body rotating about two axes. `transform-style: preserve-3d` states that
 * in one declaration and the browser does the projection; SVG has no equivalent, so the same effect
 * there means re-projecting six quadrilaterals by hand, every frame, forever. The board stays SVG
 * because it is flat artwork that must be crisp and clickable; the dice are the one thing on the table
 * that is not flat, so they are the one thing drawn in HTML, in a layer positioned in board
 * coordinates directly over it.
 *
 * ── The tumble is a transition, not an animation ─────────────────────────────────────────────────
 * The cube's transform is always "the rotation that shows the rolled face, plus some whole extra
 * turns", and the turns accumulate with each roll. The browser interpolates from wherever the die was
 * to that value, which spins it and lands it exactly on the face — one source of truth for both the
 * motion and the resting position. The alternative (a keyframed spin, then set the final rotation) has
 * two, and they disagree the moment a roll arrives during a spin: the die visibly corrects itself.
 *
 * A roll that repeats a value still turns, because the extra turns still grew. Double sixes twice in a
 * row must not look like the dice failed to move.
 */

import { memo, useEffect, useRef, useState } from 'react'

/** Which cube rotation brings face `n` to the front. Derived from the face transforms in board.css. */
const FACE: Record<number, { x: number; y: number }> = {
  1: { x: 0, y: 0 },
  2: { x: 0, y: -90 },
  3: { x: -90, y: 0 },
  4: { x: 90, y: 0 },
  5: { x: 0, y: 90 },
  6: { x: 0, y: 180 },
}

/**
 * Pip cells of a 3×3 grid, 0-indexed, for each value. The classic arrangement.
 *
 * 🩸 These used to be rendered as nine `<span>`s per face with the empty ones left blank, which is the
 * obvious way to fill a grid and cost 9 × 6 × 2 = **108 DOM nodes per table for four visible dots**.
 * Placing each pip by `grid-area` instead means a face carries exactly as many nodes as it has pips —
 * 21 across all six faces rather than 54 — and every one of them is a node the browser no longer has
 * to style, lay out and composite inside a 3D-transformed subtree on every paint.
 */
const PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
}

function Face({ value, cls }: { value: number; cls: string }) {
  return (
    <div className={`bgd-face ${cls}`}>
      {(PIPS[value] ?? []).map((cell) => (
        <span
          key={cell}
          className="bgd-pip"
          style={{ gridRow: Math.floor(cell / 3) + 1, gridColumn: (cell % 3) + 1 }}
        />
      ))}
    </div>
  )
}

/**
 * One die. `spin` is a monotonically increasing counter of rolls — not the value — because what the
 * die needs in order to turn is a NEW target rotation, and a repeated value gives the same one.
 */
const Die = memo(function Die({
  value, spent, dark, left, spin, lag,
}: {
  value: number
  spent: boolean
  dark: boolean
  /** Position across the board, as a percentage — the layer is in board coordinates. */
  left: number
  spin: number
  /** A per-die offset so the two never tumble in lockstep, which reads as one object, not two. */
  lag: number
}) {
  const base = FACE[value] ?? FACE[1]
  // Two full turns per roll on X and three on Y, offset per die. Whole turns, so the landing face is
  // exactly `base` however many rolls have happened.
  const rx = base.x + 360 * (2 * spin + lag)
  const ry = base.y + 360 * (3 * spin + lag)

  return (
    <div className={`bgd ${dark ? 'bgd-b' : ''} ${spent ? 'bgd-spent' : ''}`} style={{ left: `${left}%`, top: '50%' }}>
      <div className="bgd-tilt">
        <div
          className="bgd-cube"
          style={{ '--rx': `${rx}deg`, '--ry': `${ry}deg` } as React.CSSProperties}
        >
          <Face value={1} cls="bgd-f1" />
          <Face value={2} cls="bgd-f2" />
          <Face value={3} cls="bgd-f3" />
          <Face value={4} cls="bgd-f4" />
          <Face value={5} cls="bgd-f5" />
          <Face value={6} cls="bgd-f6" />
        </div>
      </div>
    </div>
  )
})

export interface Dice3DProps {
  values: [number, number] | null
  /** Die values already consumed this turn. A spent die fades; it does not disappear. */
  spent?: number[]
  /** Whose roll it is — decides the dice's colour and which half of the board they land in. */
  mine: boolean
  /** Fires once per new roll, at the moment the tumble starts, for the sound layer. */
  onRoll?: () => void
}

export default function Dice3D({ values, spent = [], mine, onRoll }: Dice3DProps) {
  // The roll counter. Bumped whenever a genuinely new roll arrives, which is what drives the tumble.
  const [spin, setSpin] = useState(0)
  const last = useRef<string | null>(null)

  /**
   * The latest `onRoll`, held in a ref so the tumble effect does not list it as a dependency — the
   * caller passes a fresh closure every render, and depending on it would re-run the effect (and
   * re-throw the dice) on every repaint.
   *
   * 🩸 Written in an EFFECT, not during render. Assigning `cue.current` in the render body is a real
   * rule violation rather than a lint opinion: React may render a component without committing it, and
   * a ref mutated on that render keeps a value from a tree the user never saw.
   */
  const cue = useRef(onRoll)
  useEffect(() => { cue.current = onRoll })

  const key = values ? `${values[0]}-${values[1]}-${mine ? 'm' : 't'}` : null

  useEffect(() => {
    // `spent` is deliberately NOT part of the key: playing a die is not a new roll, and re-tumbling
    // when the player uses one would throw the dice every time they moved a checker.
    if (key === null || key === last.current) return
    const first = last.current === null
    last.current = key
    setSpin((n) => n + 1)
    // No sound on the very first render of an already-rolled position — arriving at a table mid-turn
    // is not somebody rolling.
    if (!first) cue.current?.()
  }, [key])

  if (!values) return null

  // The dice land in the roller's own half, in the clear band between the two rows of point tips.
  // Putting them in a quadrant, where they fall on a real board, means they sit on top of a checker
  // column whenever that column is full — and a die you cannot read is worse than a die in a slightly
  // unrealistic place.
  const [a, b] = mine ? [61, 70] : [23, 32]

  // A die is spent if the play so far used that value more times than it appears earlier in the roll.
  const usedFirst = spent.filter((s) => s === values[0]).length > 0
  const usedSecond = spent.filter((s) => s === values[1]).length > (values[0] === values[1] ? 1 : 0)

  return (
    <div className="bgm-dice-layer" aria-hidden="true">
      <Die value={values[0]} spent={usedFirst} dark={!mine} left={a} spin={spin} lag={0} />
      <Die value={values[1]} spent={usedSecond} dark={!mine} left={b} spin={spin} lag={1} />
    </div>
  )
}
