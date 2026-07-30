/**
 * MY CLOVER — the table's sound design, written as DATA (mobile-table Phase 4).
 *
 * Pure TypeScript: no DOM, no Web Audio, no React. A cue in this file is a list of **grains** — short
 * bursts of filtered noise and struck resonant modes, each with a time, a level, a pitch and a place
 * in the stereo field. {@link renderCue} turns a cue name into that list; `useTableSound` is the only
 * thing that knows how to make a browser play one.
 *
 * ── Why the design is separated from the player ──────────────────────────────────────────────────
 * Two reasons, and the second is the one that mattered.
 *
 *  1. **It can be measured.** "Each cue reads as a physical event, at a level that does not need the
 *     volume changed between them" is the acceptance test for this phase, and it is a claim about
 *     numbers. `scripts/games-sound-check.mjs` renders these grains offline in plain JavaScript and
 *     reports the peak and the momentary loudness of every cue — which is how the levels below were
 *     chosen, rather than by turning knobs until it sounded right on one laptop. Nothing about that
 *     is possible while the synthesis is a sequence of `ctx.createOscillator()` calls.
 *  2. **It can be varied honestly.** Per-event variation is the difference between a board and a
 *     soundboard, and it has to be variation of the *design* — pitch, level, the number of bounces,
 *     the gaps between them — not a random gain slapped on the output. Once a cue is a list of
 *     numbers, "no two of these are the same" is something you can assert.
 *
 * ── The zero-fetch promise is kept, deliberately ─────────────────────────────────────────────────
 * The README's claim is that the table fetches nothing before the first click, and that the sound is
 * synthesised rather than sampled. Samples would buy the last ten percent of realism and cost that
 * claim, a CSP entry, and a first-cue that arrives after a download. Everything below is arithmetic.
 *
 * ── What actually makes a synthesised impact sound like an object ────────────────────────────────
 * Not volume, and not a better waveform. Four things, in order of how much they buy:
 *
 *  • **A body with modes, not a sine.** A struck object rings at several inharmonic frequencies which
 *    decay at *different* rates — the high ones die first, which is why a real impact gets darker as
 *    it fades. One sine decaying alone reads as a beep no matter what envelope it wears.
 *  • **Two surfaces, not one.** A checker landing makes contact twice within a few milliseconds: the
 *    face, then the rim rocking down onto the felt. The gap is the whole difference between "an
 *    object landed" and "a click happened".
 *  • **Variation per event.** Twenty checkers in a game, each ±8% in pitch and ±20% in level, sound
 *    like twenty checkers. The same numbers twenty times sound like one recording, and a player
 *    notices inside a minute even if they could not say what is wrong.
 *  • **A place.** A tiny room and a stereo position tell the ear the board has size. That is the
 *    cheapest realism there is, and it is why the pan below follows the actual landing square.
 *
 * Related: {@link ../../components/games/backgammon/useTableSound} (the player),
 * `docs/games-mobile-table-plan.md` §Phase 4 (the brief).
 */

import { BOARD } from './backgammon-board.ts'

/** Every sound the table can make. `tick` is the clock; the other four are events on the board. */
export type TableCue = 'checker' | 'dice' | 'hit' | 'bearOff' | 'tick'

/** A source of randomness, injectable so a test can render the same cue twice and diff it. */
export type Rng = () => number

/**
 * One scheduled sound event.
 *
 * `at` is seconds from the start of the cue, never an absolute clock time — the player adds its own
 * base, which is what lets it delay a rapid repeat without the design knowing anything about it.
 */
export type Grain = NoiseGrain | ModeGrain

interface GrainCommon {
  /** Seconds after the cue begins. */
  at: number
  /** How long the grain lasts, in milliseconds. */
  ms: number
  /** Peak linear gain. Levels across cues are tuned together — see LEVEL_TARGETS. */
  gain: number
  /** −1 hard left … +1 hard right. */
  pan: number
  /** How much of this grain is fed to the room. 0 is bone dry. */
  send: number
}

/** Filtered noise: the *contact*. Every impact on this board starts with one. */
export interface NoiseGrain extends GrainCommon {
  kind: 'noise'
  /** Centre frequency of the band. Roughly "how hard and how small the two surfaces are". */
  hz: number
  /** Bandwidth. High Q is a pitched tick, low Q is a broadband slap. */
  q: number
  /**
   * Exponent of the decay applied to the SAMPLES, not just to the gain node. 1 is linear; higher is
   * snappier. Shaping the samples is what makes a burst read as an impact rather than as a hiss that
   * was cut short — the gain envelope alone leaves the noise floor audible for the whole length.
   */
  shape: number
}

/** One mode of a struck body: a decaying partial. Several of these together are the "object". */
export interface ModeGrain extends GrainCommon {
  kind: 'mode'
  hz: number
  type: 'sine' | 'triangle'
  /** Seconds to reach full level. A struck body is a few milliseconds; anything slower is a swell. */
  attack: number
  /**
   * Pitch at the END as a fraction of `hz`. A real body drops slightly in pitch as the strike energy
   * leaves it, and that droop is most of what "weight" sounds like. 1 means no bend.
   */
  bend: number
}

export interface CueRender {
  grains: Grain[]
  /** Total length in seconds, including every tail — what the player uses to space a repeat. */
  seconds: number
}

export interface CueOptions {
  /** Where on the board this happened, −1 … +1 in SCREEN space. See {@link boardPan}. */
  pan?: number
  rng?: Rng
  /**
   * How many of this same cue have already fired in the last breath. A repeated impact is quieter —
   * partly physics, mostly because four identical bursts stacked on one instant is not four checkers,
   * it is one loud checker with a comb filter on it.
   */
  repeat?: number
}

/* ═══════════════════════ stereo ═══════════════════════ */

/**
 * How wide the board is allowed to be in the stereo field.
 *
 * Not 1. A checker hard-panned into one ear is a novelty the first time and a reason to turn the
 * sound off the fifth; the board is a table in front of you, not a pair of speakers. 0.6 is enough
 * that the two sides of the board are clearly different places on headphones, and it survives a phone
 * speaker collapsing the whole thing to mono without anything sounding wrong.
 */
export const PAN_WIDTH = 0.6

/**
 * A board coordinate, as a stereo position.
 *
 * 🩸 **The board is turned a quarter turn on a phone, and the ear does not turn with it.**
 * `.bgm-rotated .bgm-svg` carries `rotate(90deg)`, so the board's own +x (towards its right) points
 * DOWN the screen and its +y points LEFT. Panning on `x` regardless would put the near end of the
 * board in the left ear and the far end in the right — a stereo image at ninety degrees to the one
 * the player is looking at, which is worse than mono. Rotated, left-and-right is the **y** axis,
 * running backwards.
 */
export function boardPan(x: number, y: number, rotated: boolean): number {
  const along = rotated ? BOARD.height - y : x
  const span = rotated ? BOARD.height : BOARD.width
  const centred = (along / span) * 2 - 1
  return clamp(centred * PAN_WIDTH, -1, 1)
}

/* ═══════════════════════ the cues ═══════════════════════ */

/**
 * The level each cue is tuned to, in dB relative to `checker`, measured as the loudest 50 ms of the
 * dry signal. `scripts/games-sound-check.mjs` holds the design to these within ±1.5 dB.
 *
 * They are not all equal on purpose. A hit is a bigger event than a quiet checker and should be
 * *slightly* bigger in the ear — but only slightly, because the acceptance test for this phase is
 * that a player never reaches for the volume between two of them. The tick is the exception and it is
 * far below: it is a metronome under a player who is already out of time, and the moment it competes
 * with the board it stops being information and starts being pressure.
 */
export const LEVEL_TARGETS: Record<TableCue, number> = {
  checker: 0,
  hit: 2.5,
  bearOff: 1,
  dice: 0.5,
  // 🩸 The one number here that was MEASURED rather than chosen. The tick is the cue Ramin listened
  // to and accepted after the square-wave beep was replaced, so Phase 4 changed nothing about it —
  // and it turned out to sit 12.5 dB under a checker rather than the 9 this table first guessed. The
  // measurement wins and the guess goes; what the entry is for now is to PIN it, so a later edit to
  // the wood block has to be deliberate instead of accidental.
  tick: -12.5,
}

/**
 * How much the whole bus is lifted before the compressor sees it.
 *
 * ⚠️ **A judgement call, and the one place Phase 4 made the table louder** — which its brief said it
 * was not about ("not louder, but material"). The reason it is here anyway is that the numbers said
 * so twice. A single checker peaked at 0.06 of full scale, so the mixer's compressor — the entire
 * point of which is to stop four checkers of a double from clipping — sat 10 dB above anything that
 * could ever reach it and did nothing. And a 26 ms impact has a fraction of the average energy of the
 * music or speech a phone's volume was last set for, so "quiet" here is quieter than the number looks.
 *
 * 2.2 lifts a single checker to ~0.17 and the worst realistic instant to the region where the
 * compressor actually engages, while leaving a single cue about four times its own headroom. It is
 * applied BEFORE the compressor on purpose: makeup gain after a compressor is just a volume knob.
 */
export const MAKEUP_GAIN = 2.2

export function renderCue(cue: TableCue, opts: CueOptions = {}): CueRender {
  const rng = opts.rng ?? Math.random
  const pan = clamp(opts.pan ?? 0, -1, 1)
  // A repeat is attenuated, never silenced: the fourth checker of a double still happened.
  const level = Math.pow(0.86, Math.min(opts.repeat ?? 0, 3))

  switch (cue) {
    case 'checker': return checker(pan, rng, level)
    case 'hit': return hit(pan, rng, level)
    case 'bearOff': return bearOff(pan, rng, level)
    case 'dice': return dice(pan, rng, level)
    case 'tick': return tick(level)
  }
}

/**
 * A checker landing — on felt, or on the checker already there.
 *
 * Two contacts a few milliseconds apart (face, then rim), over a body of three modes at ratios that
 * are deliberately not whole numbers. A disc is not a string: its partials are inharmonic, and
 * rounding them to 2× and 4× is exactly what makes a synthesised impact sound like a synthesiser.
 */
function checker(pan: number, rng: Rng, level: number): CueRender {
  const body = 168 * vary(rng, 0.06)
  const bright = vary(rng, 0.09)
  const g = level * vary(rng, 0.18)
  const send = 0.16

  return finish([
    noise({ at: 0, ms: 26, gain: 0.155 * g, hz: 2600 * bright, q: 1.1, shape: 1.4, pan, send }),
    // The rim, rocking down. Quiet, lower, and the gap is what turns a click into an object.
    noise({ at: 0.007 + rng() * 0.005, ms: 18, gain: 0.055 * g, hz: 1180 * bright, q: 0.8, shape: 1.8, pan, send }),
    mode({ at: 0, ms: 92, gain: 0.072 * g, hz: body, type: 'sine', bend: 0.94, pan, send }),
    mode({ at: 0.001, ms: 54, gain: 0.030 * g, hz: body * 2.42, type: 'sine', pan, send }),
    mode({ at: 0.002, ms: 28, gain: 0.013 * g, hz: body * 4.11, type: 'triangle', pan, send }),
  ])
}

/**
 * A blot being sent to the bar.
 *
 * The same impact with weight on it: a lower, broader contact, a second one when the struck checker
 * comes loose, and a body that bends down further as it decays. The upper mode sits at 1.63× rather
 * than a clean 1.5 — a bare fifth is a chord and reads as a musical sting; 1.63 is a slightly wrong
 * fifth, which is a *thing being damaged*. That is the whole difference between this cue registering
 * as bad news and it registering as a cartoon.
 */
function hit(pan: number, rng: Rng, level: number): CueRender {
  const body = 118 * vary(rng, 0.05)
  const bright = vary(rng, 0.08)
  const g = level * vary(rng, 0.14)
  const send = 0.26

  return finish([
    noise({ at: 0, ms: 46, gain: 0.185 * g, hz: 1560 * bright, q: 0.85, shape: 1.0, pan, send }),
    // The blot coming off the point, a beat later and off to one side of wherever the contact was.
    noise({ at: 0.028 + rng() * 0.016, ms: 24, gain: 0.095 * g, hz: 2350 * bright, q: 1.3, shape: 1.7, pan: nudge(pan, 0.12), send }),
    mode({ at: 0, ms: 150, gain: 0.082 * g, hz: body, type: 'sine', bend: 0.88, pan, send }),
    mode({ at: 0.004, ms: 112, gain: 0.040 * g, hz: body * 1.63, type: 'triangle', bend: 0.93, pan, send }),
    mode({ at: 0.002, ms: 42, gain: 0.015 * g, hz: body * 3.94, type: 'sine', pan, send }),
  ])
}

/**
 * A checker leaving the board for the tray — the only genuinely good news on this table, and the only
 * cue with a melodic interval in it.
 *
 * It still starts with a physical contact, because it *is* one: the checker hits the tray before
 * anything celebrates. Then two struck bells a fifth apart, each with a partial of its own so they
 * ring rather than beep, and the most reverb of any cue — a chime with no room is a phone alert.
 */
function bearOff(pan: number, rng: Rng, level: number): CueRender {
  const detune = vary(rng, 0.012) // barely anything: this one is a pitch and must stay in tune
  const g = level * vary(rng, 0.1)
  const send = 0.32
  const first = 660 * detune
  const second = 990 * detune

  return finish([
    noise({ at: 0, ms: 28, gain: 0.115 * g, hz: 1900 * vary(rng, 0.08), q: 1.0, shape: 1.6, pan, send: 0.2 }),
    mode({ at: 0.012, ms: 150, gain: 0.081 * g, hz: first, type: 'triangle', attack: 0.003, pan, send }),
    mode({ at: 0.012, ms: 74, gain: 0.022 * g, hz: first * 2.76, type: 'sine', pan, send }),
    mode({ at: 0.097, ms: 230, gain: 0.071 * g, hz: second, type: 'triangle', attack: 0.003, pan, send }),
    mode({ at: 0.097, ms: 96, gain: 0.020 * g, hz: second * 2.76, type: 'sine', pan, send }),
  ])
}

/** How far apart the two dice sit in the stereo field. They are two objects, in two places. */
const DICE_SPREAD = 0.17
/**
 * The two dice must never come to rest together.
 *
 * 🎯 It is the single most recognisable thing about a real roll: one die stops, and the other is
 * still going. Land them together and the ear hears one object with a stutter, however good the
 * bounces were — which is what the old cue did, because it was one stream of transients rather than
 * two dice. 60 ms is the smallest gap that still reads as two separate settles.
 */
const DICE_MIN_SETTLE_GAP = 0.06

/**
 * Two dice, thrown independently.
 *
 * 🩸 **The gaps between bounces SHRINK.** A bouncing object loses a fixed fraction of its energy each
 * time it lands, so it lands more and more often until it stops — the accelerating rattle at the end
 * is the sound of a die settling, and it is what the old cue's uniformly-random gaps could not
 * produce. Random gaps sound like someone shaking a box; shrinking gaps sound like something falling.
 */
function dice(pan: number, rng: Rng, level: number): CueRender {
  const perDie: Grain[][] = [[], []]
  const settles: number[] = []

  for (let d = 0; d < 2; d++) {
    const grains = perDie[d]
    // Two dice are two objects, so they are two pitches and two places — and the second one is thrown
    // a moment after the first, because a hand does not release both at the same instant.
    const diePan = nudge(pan, d === 0 ? -DICE_SPREAD : DICE_SPREAD)
    const body = (d === 0 ? 900 : 1075) * vary(rng, 0.07)
    const g = level * vary(rng, 0.16)
    const send = 0.2

    let at = d === 0 ? 0 : 0.018 + rng() * 0.05
    // Force the second die to outlast the first by a clear margin rather than hoping the randomness
    // obliges — two dice landing together is the one thing this cue must never do.
    let gap = (0.062 + rng() * 0.04) * (d === 1 ? 1.22 : 1)
    const bounces = 3 + Math.floor(rng() * 3)

    for (let i = 0; i < bounces; i++) {
      const fade = Math.pow(0.66, i)
      grains.push(noise({
        at, ms: 15, gain: 0.52 * g * fade,
        hz: (2900 + rng() * 1500) * (d === 0 ? 1 : 1.12), q: 1.8, shape: 2.2,
        pan: diePan, send,
      }))
      // The cube's own hollow ring under each bounce. Tiny, and it is what stops the roll sounding
      // like handclaps.
      grains.push(mode({
        at, ms: 26, gain: 0.108 * g * fade, hz: body * (1 + i * 0.02),
        type: 'triangle', attack: 0.002, bend: 0.9, pan: diePan, send,
      }))
      at += gap
      gap *= 0.74
    }

    // The settle: a dead, unpitched tap with no ring behind it. An object that has stopped.
    grains.push(noise({ at, ms: 22, gain: 0.19 * g, hz: 1450, q: 1.0, shape: 1.5, pan: diePan, send }))
    settles.push(at)
  }

  // 🩸 Push the whole of the second die later, never just its settle: a die that stops late started
  // late or bounced more, it does not stretch. Always LATER, even when it was the one that finished
  // first — moving it earlier is how a grain ends up at a negative time.
  const separation = settles[1] - settles[0]
  if (separation < DICE_MIN_SETTLE_GAP) {
    const shift = DICE_MIN_SETTLE_GAP - separation
    for (const grain of perDie[1]) grain.at += shift
  }

  return finish([...perDie[0], ...perDie[1]])
}

/**
 * The clock, under five seconds.
 *
 * 🩸 This was an 880 Hz SQUARE wave, and Ramin heard it for what it was: the system beep. It has been
 * a wood block since, and **it is deliberately untouched by this phase** — no variation, no pan, no
 * room. A clock that wanders in pitch is not a clock, a tick that moves around the stereo field is a
 * distraction at the exact moment a player cannot afford one, and a metronome with reverb on it is a
 * sound effect. Centre, dry, identical every second, and nine decibels under the board.
 */
function tick(level: number): CueRender {
  return finish([
    noise({ at: 0, ms: 14, gain: 0.055 * level, hz: 1400, q: 2.4, shape: 1.0, pan: 0, send: 0 }),
    mode({ at: 0, ms: 55, gain: 0.022 * level, hz: 320, type: 'sine', pan: 0, send: 0 }),
  ])
}

/* ═══════════════════════ small helpers ═══════════════════════ */

function noise(g: Omit<NoiseGrain, 'kind'>): NoiseGrain {
  return { kind: 'noise', ...g }
}

function mode(g: Omit<ModeGrain, 'kind' | 'attack' | 'bend'> & { attack?: number; bend?: number }): ModeGrain {
  return { kind: 'mode', attack: 0.004, bend: 1, ...g }
}

/** A multiplier within ±`spread` of 1. The whole of "no two of these are the same". */
function vary(rng: Rng, spread: number): number {
  return 1 + (rng() * 2 - 1) * spread
}

/** Move a pan sideways without letting it leave the field. */
function nudge(pan: number, by: number): number {
  return clamp(pan + by, -1, 1)
}

function finish(grains: Grain[]): CueRender {
  let end = 0
  for (const g of grains) end = Math.max(end, g.at + g.ms / 1000)
  return { grains, seconds: end }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}
