/**
 * MY CLOVER — the backgammon table's motion layer (Games Phase 2).
 *
 * One place for every duration and curve on the board, so the whole table moves like a single
 * object instead of a collection of separately-tuned widgets. The written spec lives in
 * `docs/games-backgammon-design.md` §5; this file is that table, executable.
 *
 * ── Why there is no motion library behind this ───────────────────────────────────────────────────
 * The animations that give this board its feel are bespoke — a die tumbling onto a face that is
 * already decided, a hit arcing to the bar, a checker shrinking into the tray. No library authors
 * those; it would only host them. The single thing a library genuinely provides is an INTERRUPTIBLE
 * spring: one that retargets mid-flight instead of snapping, which is the difference between a board
 * that feels alive and one that feels stiff. That is {@link springTo} below — small enough to tune
 * by hand against the real board, which is exactly what you want for the one motion the player's
 * fingers are touching.
 *
 * Everything else is CSS, where the compositor can run it off the main thread for free.
 *
 * ⚠️ **`springTo` has no caller, and that is a decision rather than an oversight (mobile-table Phase
 * 3).** A checker's travel is a transform between two points the server has already agreed on, so it is
 * a CSS transition — two style writes and the browser owns every frame. A spring earns its keep when a
 * target can CHANGE mid-flight, which needs a finger dragging a checker; tap-to-select has no such
 * moment, and drag-and-drop is deliberately out of the phone plan. `hitArcPoint` below IS called, from
 * the one loop that survived: a Bézier in two axes is the one motion a transition cannot express.
 */

/* ───────────────────────── the spec ───────────────────────── */

/** Durations in milliseconds. Named for what the player sees, not for what the code does. */
export const DURATION = {
  checkerLift: 120,
  checkerTravel: 260,
  hitToBar: 420,
  bearOff: 360,
  turnHandoff: 600,
  diceTumble: 520,
  clockPulse: 1000,
  /** Gap between the moves of one turn — they play in sequence so the opponent's turn can be READ. */
  moveStagger: 90,
} as const

export const EASE = {
  lift: 'cubic-bezier(0, 0, 0.2, 1)',
  /** A slight overshoot, so a checker lands rather than merely stops. */
  travel: 'cubic-bezier(0.34, 1.12, 0.64, 1)',
  arc: 'cubic-bezier(0.42, 0, 0.58, 1)',
  bearOff: 'cubic-bezier(0.4, 0, 1, 1)',
  glow: 'cubic-bezier(0.42, 0, 0.58, 1)',
} as const

/** Spring constants for the drop/snap. Critically-ish damped: settles fast, with one hint of life. */
export const SPRING = { stiffness: 420, damping: 34, mass: 1 } as const

/* ───────────────────────── reduced motion ───────────────────────── */

/**
 * Whether the viewer asked for less movement. Read at call time rather than cached: the OS setting
 * can change while the page is open, and a board that keeps animating after someone turns motion off
 * is exactly the failure the setting exists to prevent.
 *
 * SSR-safe — returns false where there is no `matchMedia`, and the client corrects on hydration.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * A duration honouring the reduced-motion preference. 1ms rather than 0 so `transitionend` still
 * fires and any sequencing built on it keeps working — a zero-length transition fires nothing in
 * some browsers, which would strand a staged turn halfway through.
 */
export const motionDuration = (ms: number, reduced = prefersReducedMotion()): number => (reduced ? 1 : ms)

/* ───────────────────────── the spring ───────────────────────── */

export interface SpringHandle {
  /** Point the spring at a new target. Velocity is preserved, so it retargets instead of restarting. */
  retarget(x: number, y: number): void
  /** Stop immediately, leaving the element wherever it is. */
  stop(): void
}

/**
 * Animate an element to (x, y) with a spring, calling `onFrame` with each position.
 *
 * Semi-implicit Euler at a fixed 1/60 s step, sub-stepped against the real frame delta so a slow
 * frame does not make the spring explode — a variable-dt spring is the classic way to get a checker
 * that occasionally flies off the board on a loaded phone.
 *
 * Retargeting keeps the current velocity, which is the whole point: flick a checker toward a point,
 * change your mind, and it curves to the new one instead of stopping dead and starting again.
 */
export function springTo(
  from: { x: number; y: number },
  to: { x: number; y: number },
  onFrame: (x: number, y: number, done: boolean) => void,
  options: { stiffness?: number; damping?: number; mass?: number; reduced?: boolean } = {},
): SpringHandle {
  const { stiffness = SPRING.stiffness, damping = SPRING.damping, mass = SPRING.mass } = options
  const reduced = options.reduced ?? prefersReducedMotion()

  let target = { ...to }
  let px = from.x
  let py = from.y
  let vx = 0
  let vy = 0
  let raf = 0
  let last = 0
  let stopped = false

  if (reduced) {
    // The setting says "do not move things"; arriving instantly still conveys the position.
    onFrame(target.x, target.y, true)
    return { retarget: (x, y) => onFrame(x, y, true), stop: () => {} }
  }

  const STEP = 1 / 60
  const REST_DISTANCE = 0.35
  const REST_VELOCITY = 0.35

  const tick = (now: number) => {
    if (stopped) return
    const dt = last ? Math.min((now - last) / 1000, 0.064) : STEP
    last = now

    for (let t = 0; t < dt; t += STEP) {
      const h = Math.min(STEP, dt - t)
      const ax = (-stiffness * (px - target.x) - damping * vx) / mass
      const ay = (-stiffness * (py - target.y) - damping * vy) / mass
      vx += ax * h
      vy += ay * h
      px += vx * h
      py += vy * h
    }

    const settled =
      Math.hypot(px - target.x, py - target.y) < REST_DISTANCE && Math.hypot(vx, vy) < REST_VELOCITY

    if (settled) {
      onFrame(target.x, target.y, true)
      stopped = true
      return
    }
    onFrame(px, py, false)
    raf = requestAnimationFrame(tick)
  }

  raf = requestAnimationFrame(tick)

  return {
    retarget(x, y) {
      target = { x, y }
      if (stopped) {
        stopped = false
        last = 0
        raf = requestAnimationFrame(tick)
      }
    },
    stop() {
      stopped = true
      cancelAnimationFrame(raf)
    },
  }
}

/* ───────────────────────── the hit arc ───────────────────────── */

/**
 * A point along the arc a hit checker travels to the bar, `t` in 0–1.
 *
 * A straight line reads as a teleport; the checker is knocked off the board, so it should rise over
 * it and drop. A quadratic Bézier with the control point lifted above the midpoint gives that in one
 * expression, and the lift scales with distance so a short hit does not launch into orbit.
 */
export function hitArcPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const lift = Math.min(190, Math.hypot(to.x - from.x, to.y - from.y) * 0.42)
  const cx = (from.x + to.x) / 2
  const cy = (from.y + to.y) / 2 - lift
  const u = 1 - t
  return {
    x: u * u * from.x + 2 * u * t * cx + t * t * to.x,
    y: u * u * from.y + 2 * u * t * cy + t * t * to.y,
  }
}

/* ───────────────────────── dice ───────────────────────── */

/**
 * Keyframes for one die tumbling onto a face that is ALREADY decided.
 *
 * The roll is not random here and must not look like it is being decided on screen — in Phase 4 the
 * value comes from a commit-reveal seed the player can check afterwards. So the animation's job is
 * to make a known outcome feel rolled: several fast, irregular rotations that decelerate, then a
 * single small bounce as it settles. `index` offsets the second die so the pair never moves in
 * lockstep, which is the tell that gives away a fake.
 */
export function diceTumbleKeyframes(index: number): Keyframe[] {
  const spin = index === 0 ? 1 : -1
  return [
    { transform: `rotate(0deg) scale(1)`, offset: 0 },
    { transform: `rotate(${spin * 220}deg) scale(1.14)`, offset: 0.28 },
    { transform: `rotate(${spin * 400}deg) scale(1.06)`, offset: 0.56 },
    { transform: `rotate(${spin * 360 + spin * 8}deg) scale(0.94)`, offset: 0.82 },
    { transform: `rotate(${spin * 360}deg) scale(1)`, offset: 1 },
  ]
}
