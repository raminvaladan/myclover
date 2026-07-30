/**
 * MY CLOVER — the table's sound, measured (mobile-table Phase 4).
 *
 *   npm run games:sound-check
 *
 * Phase 4's acceptance test is a claim about numbers: *"dice, checker, hit and bear-off each read as
 * a physical event, at a level that does not need the volume changed between them."* The second half
 * of that is measurable and this is what measures it — offline, in plain JavaScript, with no browser
 * and no audio device.
 *
 * ── How it can possibly be honest ────────────────────────────────────────────────────────────────
 * It renders the REAL design. `lib/games/table-sound-design.ts` describes every cue as data — noise
 * bursts and struck modes with times, gains, pitches and pans — and both consumers read the same
 * list: `useTableSound.ts` turns each grain into Web Audio nodes, and the renderer below turns the
 * same grain into samples. There is no second copy of the design to drift.
 *
 * What IS a mirror, and therefore the one thing that can drift, is the DSP: the RBJ bandpass below is
 * the Audio EQ Cookbook filter the Web Audio spec mandates for `BiquadFilterNode` type `"bandpass"`,
 * and the envelopes implement `setValueAtTime` + `exponentialRampToValueAtTime` exactly as specified.
 * Two deliberate approximations, both stated rather than hidden:
 *   • the triangle oscillator here is naive where a browser's is band-limited, which flatters the
 *     high partials by a fraction of a decibel;
 *   • the room and the bus compressor are NOT modelled. The room is a per-grain send of at most 0.32
 *     through a 0.55 return, and a convolution's energy arrives as a tail rather than inside the
 *     50 ms window this measures, so it moves the numbers below by low single-digit percent. The
 *     compressor is deliberately excluded — it is the safety net for overlapping cues, and levels
 *     that only match *after* a compressor has pulled them together do not actually match.
 *
 * ── What it asserts ──────────────────────────────────────────────────────────────────────────────
 *   1. every grain is well formed — inside its cue, audible, in the field, in the audio band;
 *   2. the four board cues sit within ±1.5 dB of the levels the design declares, measured as the
 *      loudest 50 ms of each and as POWER, so a pan cannot flatter a cue;
 *   3. no cue clips on its own, and a worst case — four checkers of a double landing together over a
 *      roll — stays under full scale BEFORE the compressor touches it;
 *   4. no two events are the same: two hundred renders of a cue produce two hundred different ones;
 *   5. the two dice never come to rest together;
 *   6. `boardPan` puts the board in the right ear through the quarter turn a phone applies.
 *
 * Run it whenever the design changes. A failure means a player would reach for the volume.
 */

import { boardPan, LEVEL_TARGETS, MAKEUP_GAIN, PAN_WIDTH, renderCue } from '../lib/games/table-sound-design.ts'
import { BOARD } from '../lib/games/backgammon-board.ts'

const SAMPLE_RATE = 48000
/** Momentary loudness window. Short enough to be about the impact, long enough not to be the peak. */
const WINDOW_MS = 50
/** How far a cue may sit from its declared level before a player would notice. */
const TOLERANCE_DB = 1.5
/** Renders per cue. The level is the MEDIAN of these, because each one is deliberately different. */
const RUNS = 200

const CUES = ['checker', 'hit', 'bearOff', 'dice', 'tick']
/** The four the acceptance test names. `tick` is measured too, but it is meant to sit far below. */
const BOARD_CUES = ['checker', 'hit', 'bearOff', 'dice']

let failures = 0
let checks = 0

function ok(condition, what, detail = '') {
  checks++
  if (condition) return
  failures++
  console.error(`  ✗ ${what}${detail ? ` — ${detail}` : ''}`)
}

function section(title) {
  console.log(`\n${title}`)
}

/* ═══════════════ a deterministic RNG ═══════════════
 * Seeded, so a failure is reproducible and two runs of this script compare the same two hundred
 * renders. mulberry32: small, fast, and good enough for jitter that only has to be uncorrelated. */

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ═══════════════ the offline renderer ═══════════════ */

/** RBJ constant-0dB-peak-gain bandpass — the filter the Web Audio spec mandates for `"bandpass"`. */
function bandpass(input, hz, q) {
  const w0 = (2 * Math.PI * hz) / SAMPLE_RATE
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  const b0 = alpha / a0
  const b2 = -alpha / a0
  const a1 = (-2 * Math.cos(w0)) / a0
  const a2 = (1 - alpha) / a0

  const out = new Float64Array(input.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i]
    const y0 = b0 * x0 + b2 * x2 - a1 * y1 - a2 * y2
    out[i] = y0
    x2 = x1; x1 = x0
    y2 = y1; y1 = y0
  }
  return out
}

/** `exponentialRampToValueAtTime`, as the spec defines it: v0·(v1/v0)^((t−t0)/(t1−t0)). */
const expRamp = (v0, v1, t) => v0 * Math.pow(v1 / v0, t)

/**
 * Render one cue to an interleaved stereo pair.
 *
 * `rng` is used for the noise itself as well as for the design, so a seeded run is bit-identical.
 */
function renderGrains(grains, seconds, rng) {
  const frames = Math.ceil((seconds + 0.05) * SAMPLE_RATE)
  const left = new Float64Array(frames)
  const right = new Float64Array(frames)

  for (const g of grains) {
    const start = Math.floor(g.at * SAMPLE_RATE)
    const length = Math.max(1, Math.floor((g.ms / 1000) * SAMPLE_RATE))
    let voice

    if (g.kind === 'noise') {
      // The decay lives on the SAMPLES as well as on the gain node — that is the design's point, and
      // leaving it out here would measure a different sound from the one the browser plays.
      const raw = new Float64Array(length)
      for (let i = 0; i < length; i++) {
        raw[i] = (rng() * 2 - 1) * Math.pow(1 - i / length, g.shape)
      }
      voice = bandpass(raw, g.hz, g.q)
      for (let i = 0; i < length; i++) {
        voice[i] *= expRamp(g.gain, 0.0001, i / length)
      }
    } else {
      voice = new Float64Array(length)
      const attackFrames = Math.max(1, Math.floor(g.attack * SAMPLE_RATE))
      let phase = 0
      for (let i = 0; i < length; i++) {
        const t = i / length
        const hz = g.bend === 1 ? g.hz : expRamp(g.hz, g.hz * g.bend, t)
        phase += (2 * Math.PI * hz) / SAMPLE_RATE
        const wave = g.type === 'sine' ? Math.sin(phase) : (2 / Math.PI) * Math.asin(Math.sin(phase))
        const env = i < attackFrames
          ? expRamp(0.0001, g.gain, i / attackFrames)
          : expRamp(g.gain, 0.0001, (i - attackFrames) / Math.max(1, length - attackFrames))
        voice[i] = wave * env
      }
    }

    // StereoPannerNode's equal-power law for a mono input, straight from the spec.
    const x = ((g.pan + 1) / 2) * (Math.PI / 2)
    const gl = Math.cos(x)
    const gr = Math.sin(x)
    for (let i = 0; i < length; i++) {
      const at = start + i
      if (at >= frames) break
      left[at] += voice[i] * gl
      right[at] += voice[i] * gr
    }
  }

  return { left, right, frames }
}

/**
 * Peak and momentary loudness, both as POWER across the pair.
 *
 * 🎯 Power, `(L²+R²)/2`, and not the mono sum. A mono sum rewards a centred cue by 3 dB over a panned
 * one for no reason a listener would recognise, and the whole question here is whether two DIFFERENT
 * cues are the same loudness — one of which (dice) is inherently two objects in two places.
 */
function measure(pair) {
  const { left, right, frames } = pair
  const window = Math.floor((WINDOW_MS / 1000) * SAMPLE_RATE)
  let peak = 0
  let running = 0
  let loudest = 0

  for (let i = 0; i < frames; i++) {
    const energy = (left[i] * left[i] + right[i] * right[i]) / 2
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
    running += energy
    if (i >= window) running -= (left[i - window] * left[i - window] + right[i - window] * right[i - window]) / 2
    if (i >= window) loudest = Math.max(loudest, running / window)
  }
  return { peak, loudness: Math.sqrt(loudest) }
}

const dB = (v) => 20 * Math.log10(Math.max(v, 1e-12))
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/* ═══════════════ 1. every grain is well formed ═══════════════ */

section('grain sanity — 1000 renders of every cue')

for (const cue of CUES) {
  let worstPan = 0
  let overrun = 0
  let quiet = 0
  let outOfBand = 0
  let negative = 0

  for (let run = 0; run < 1000; run++) {
    const rng = mulberry32(0x51F0 + run)
    const { grains, seconds } = renderCue(cue, { pan: (run % 21) / 10 - 1, rng })
    for (const g of grains) {
      if (g.at < 0) negative++
      if (g.at + g.ms / 1000 > seconds + 1e-9) overrun++
      if (!(g.gain > 0)) quiet++
      if (g.hz < 20 || g.hz > SAMPLE_RATE / 2) outOfBand++
      worstPan = Math.max(worstPan, Math.abs(g.pan))
    }
  }

  ok(negative === 0, `${cue}: no grain starts before the cue does`, `${negative} did`)
  ok(overrun === 0, `${cue}: every grain ends inside the declared length`, `${overrun} did not`)
  ok(quiet === 0, `${cue}: every grain is audible`, `${quiet} were not`)
  ok(outOfBand === 0, `${cue}: every pitch is in the audio band`, `${outOfBand} were not`)
  ok(worstPan <= 1 + 1e-9, `${cue}: nothing leaves the stereo field`, `worst |pan| = ${worstPan.toFixed(3)}`)
}

/* ═══════════════ 2. the levels match ═══════════════ */

section(`levels — median of ${RUNS} renders, loudest ${WINDOW_MS}ms, as power`)

const measured = {}
for (const cue of CUES) {
  const peaks = []
  const louds = []
  for (let run = 0; run < RUNS; run++) {
    const rng = mulberry32(0xA100 + run)
    const { grains, seconds } = renderCue(cue, { pan: 0, rng })
    const m = measure(renderGrains(grains, seconds, rng))
    peaks.push(m.peak)
    louds.push(m.loudness)
  }
  measured[cue] = { peak: median(peaks), peakMax: Math.max(...peaks), loudness: median(louds) }
}

const reference = dB(measured.checker.loudness)
console.log('  cue        level    target    Δ        peak (median / worst)')
for (const cue of CUES) {
  const rel = dB(measured[cue].loudness) - reference
  const drift = rel - LEVEL_TARGETS[cue]
  const pad = (s, n) => String(s).padEnd(n)
  console.log(
    `  ${pad(cue, 10)} ${pad(rel.toFixed(2) + 'dB', 8)} ${pad(LEVEL_TARGETS[cue].toFixed(1) + 'dB', 9)} ` +
    `${pad((drift >= 0 ? '+' : '') + drift.toFixed(2), 8)} ${measured[cue].peak.toFixed(3)} / ${measured[cue].peakMax.toFixed(3)}`,
  )
}

for (const cue of BOARD_CUES) {
  const drift = dB(measured[cue].loudness) - reference - LEVEL_TARGETS[cue]
  ok(Math.abs(drift) <= TOLERANCE_DB, `${cue} sits at the level it declares`, `off by ${drift.toFixed(2)}dB`)
}
{
  const drift = dB(measured.tick.loudness) - reference - LEVEL_TARGETS.tick
  ok(Math.abs(drift) <= TOLERANCE_DB, 'tick stays well under the board', `off by ${drift.toFixed(2)}dB`)
}

/* ═══════════════ 3. nothing clips ═══════════════ */

section(`headroom — at the bus, makeup ×${MAKEUP_GAIN}, before the compressor that is a net not a crutch`)

for (const cue of CUES) {
  const atBus = measured[cue].peakMax * MAKEUP_GAIN
  console.log(`  ${cue.padEnd(10)} worst peak ${atBus.toFixed(3)} of full scale`)
  ok(atBus < 1, `${cue} does not clip on its own`, `worst peak ${atBus.toFixed(3)}`)
}

{
  // The worst realistic instant on this table: a turn on a double is four flights, and under
  // `prefers-reduced-motion` a flight lasts 1ms, so all four cues arrive together — spaced and
  // attenuated by the player's own repeat rule — while the roll that produced them is still ringing.
  const rng = mulberry32(0xBEEF)
  const roll = renderCue('dice', { pan: 0.2, rng })
  const layers = [{ render: roll, offset: 0 }]
  for (let i = 0; i < 4; i++) {
    layers.push({
      render: renderCue('checker', { pan: -0.4 + i * 0.25, rng, repeat: i }),
      // REPEAT_MIN_GAP in useTableSound.ts. Four checkers 28ms apart, over the tail of the roll.
      offset: 0.18 + i * 0.028,
    })
  }

  const seconds = Math.max(...layers.map((l) => l.offset + l.render.seconds))
  const frames = Math.ceil((seconds + 0.05) * SAMPLE_RATE)
  const left = new Float64Array(frames)
  const right = new Float64Array(frames)
  for (const layer of layers) {
    const pair = renderGrains(layer.render.grains, layer.render.seconds, rng)
    const start = Math.floor(layer.offset * SAMPLE_RATE)
    for (let i = 0; i < pair.frames && start + i < frames; i++) {
      left[start + i] += pair.left[i]
      right[start + i] += pair.right[i]
    }
  }
  const worst = measure({ left, right, frames }).peak * MAKEUP_GAIN
  console.log(`  four checkers of a double over a roll: peak ${worst.toFixed(3)} of full scale`)
  ok(worst < 1, 'the crowded case stays under full scale un-compressed', `peak ${worst.toFixed(3)}`)
  // The compressor threshold in useTableSound.ts is −14dB ≈ 0.2 linear. If the worst instant on the
  // table cannot reach it, the compressor is decoration and the levels are wasting their headroom.
  ok(worst > 0.2, 'the crowded case actually reaches the compressor', `peak ${worst.toFixed(3)}`)
}

/* ═══════════════ 4. no two events are the same ═══════════════ */

section(`variation — ${RUNS} renders of each cue`)

for (const cue of CUES) {
  const signatures = new Set()
  const pitches = []
  for (let run = 0; run < RUNS; run++) {
    const rng = mulberry32(0xC300 + run)
    const { grains } = renderCue(cue, { pan: 0, rng })
    signatures.add(grains.map((g) => `${g.at.toFixed(6)}|${g.gain.toFixed(6)}|${g.hz.toFixed(3)}`).join(';'))
    pitches.push(grains.find((g) => g.kind === 'mode')?.hz ?? 0)
  }

  const spread = (Math.max(...pitches) - Math.min(...pitches)) / median(pitches)
  if (cue === 'tick') {
    // A clock that wanders is not a clock. This one is meant to be identical every second.
    ok(signatures.size === 1, 'tick is deliberately identical every time', `${signatures.size} variants`)
  } else {
    ok(signatures.size === RUNS, `${cue}: every render differs`, `${signatures.size}/${RUNS} distinct`)
    ok(spread > 0.02, `${cue}: the body pitch actually moves`, `spread ${(spread * 100).toFixed(1)}%`)
  }
}

/* ═══════════════ 5. the two dice never land together ═══════════════ */

section('dice — two objects, in two places, stopping at two moments')

{
  let closest = Infinity
  let together = 0
  for (let run = 0; run < 2000; run++) {
    const rng = mulberry32(0xD500 + run)
    const { grains } = renderCue('dice', { pan: (run % 9) / 8 - 0.5, rng })
    // A die IS its pan: the design gives the two of them one stereo position each, so grouping by pan
    // separates them wherever the roll happened. (Sign would only work for a roll at dead centre.)
    const byPan = new Map()
    for (const g of grains) byPan.set(g.pan, Math.max(byPan.get(g.pan) ?? 0, g.at))
    const settles = [...byPan.values()]
    if (settles.length !== 2) { failures++; console.error(`  ✗ a roll produced ${settles.length} dice`); break }
    const gap = Math.abs(settles[0] - settles[1])
    closest = Math.min(closest, gap)
    if (gap < 0.06 - 1e-9) together++
  }
  console.log(`  closest the two dice ever settle: ${(closest * 1000).toFixed(1)}ms`)
  ok(together === 0, 'the two dice never come to rest together', `${together}/2000 rolls did`)

  const rng = mulberry32(0xD5FF)
  const { grains } = renderCue('dice', { pan: 0, rng })
  ok(grains.some((g) => g.pan < -0.1) && grains.some((g) => g.pan > 0.1),
    'the two dice are in two places')
}

/* ═══════════════ 6. the board is in the right ear ═══════════════ */

section('stereo — through the quarter turn a phone applies')

{
  const mid = { x: BOARD.width / 2, y: BOARD.height / 2 }
  ok(Math.abs(boardPan(mid.x, mid.y, false)) < 1e-9, 'the centre is centred, upright')
  ok(Math.abs(boardPan(mid.x, mid.y, true)) < 1e-9, 'the centre is centred, rotated')

  // Upright: the board's own +x is the screen's right.
  ok(boardPan(BOARD.width, mid.y, false) > 0.5, 'upright, the far side of the board is to the right')
  ok(boardPan(0, mid.y, false) < -0.5, 'upright, the near side is to the left')

  // 🩸 Rotated 90° clockwise, the board's +y points screen-LEFT. Panning on x here would put the
  // stereo image at right angles to the picture, which is worse than mono.
  ok(boardPan(mid.x, BOARD.height, true) < -0.5, 'rotated, the bottom of the board is to the LEFT')
  ok(boardPan(mid.x, 0, true) > 0.5, 'rotated, the top of the board is to the right')
  ok(Math.abs(boardPan(BOARD.width, mid.y, true)) < 1e-9, 'rotated, the x axis does not move the image')

  const widest = Math.max(
    Math.abs(boardPan(0, 0, false)), Math.abs(boardPan(BOARD.width, BOARD.height, false)),
    Math.abs(boardPan(0, 0, true)), Math.abs(boardPan(BOARD.width, BOARD.height, true)),
  )
  ok(Math.abs(widest - PAN_WIDTH) < 1e-9, 'the board is never wider than the declared field',
    `widest ${widest.toFixed(3)} vs ${PAN_WIDTH}`)
}

/* ═══════════════ verdict ═══════════════ */

console.log('')
if (failures > 0) {
  console.error(`✗ ${failures} of ${checks} checks failed`)
  process.exit(1)
}
console.log(`✓ ${checks}/${checks} checks passed`)
