'use client'

/**
 * MY CLOVER — the backgammon table's sound engine (Games Phase 2, rebuilt in mobile-table Phase 4).
 *
 * This file is the **player**. What each cue actually consists of lives next door in
 * `lib/games/table-sound-design.ts` as plain data — a list of noise bursts and struck resonant modes
 * with times, levels, pitches and stereo positions — and the split is what lets the design be
 * measured offline (`npm run games:sound-check`) instead of tuned by ear on one laptop.
 *
 * Every cue is still SYNTHESISED rather than loaded from a file, and Phase 4 kept it that way on
 * purpose. That is not cleverness for its own sake:
 *   • nothing to download, so the first checker you move already clicks;
 *   • nothing for the Content-Security-Policy to allow, and nothing served from another origin;
 *   • a click can be pitched, shortened or roughened by changing a number, which is how you actually
 *     tune a sound to a board rather than hunting for a different sample;
 *   • and a sample is the same recording every time, which is precisely what makes a game feel cheap
 *     after ten minutes. Twenty checkers here are twenty slightly different checkers.
 *
 * ── What Phase 4 added, and why each one earns its nodes ─────────────────────────────────────────
 *  • **A mixer.** Everything used to connect straight to `ctx.destination`, so four checkers of a
 *    double landing at once simply added up and clipped. There is now one bus with a compressor on
 *    it: overlapping cues get quieter together instead of tearing.
 *  • **A room.** A 260 ms convolution reverb, its impulse response GENERATED here from noise rather
 *    than fetched, on a per-grain send. A board in a room has a size; a board with no room is a
 *    diagram that makes noises. This is most of the difference a player will actually hear.
 *  • **Stereo that follows the board.** A checker landing on the left of the screen sounds slightly
 *    left, through the quarter turn the board takes on a phone (see `boardPan`).
 *  • **Spacing for repeats.** Two identical bursts on the same instant are not two checkers, they are
 *    one loud checker with a comb filter on it. A repeat is nudged a few milliseconds later and
 *    attenuated — which matters most under `prefers-reduced-motion`, where a flight lasts 1 ms and a
 *    whole turn's cues can otherwise arrive together.
 *  • **Silence when the tab is hidden.** The context is suspended and cues are dropped rather than
 *    queued, so a backgrounded match does not spend battery or replay a burst of sound on return.
 *
 * ── On by default, and why that changed ─────────────────────────────────────────────────────────
 * It used to default to OFF, out of the reasonable instinct that a page which makes noise unbidden is
 * rude. On a games table that instinct is wrong: a checker that lands in silence, dice that roll in
 * silence and a clock that runs out in silence make a beautifully drawn board feel like a diagram.
 * Sound here is not an announcement — it is the physical feedback that the board is a board — and a
 * player who does not want it turns it off in the table menu, where it is one tap away.
 *
 * The AudioContext is created lazily on the first gesture rather than up front, because a mobile
 * browser refuses to start one outside one.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { MAKEUP_GAIN, renderCue, type Grain, type TableCue } from '@/lib/games/table-sound-design'

export type { TableCue }

const STORAGE_KEY = 'clover.games.sound'
/** Shared by the client reader and the server snapshot, so hydration only corrects a real preference. */
const DEFAULT_ON = true

/** Where a cue happened, if the caller knows. Everything is optional: a cue with no place is centred. */
export interface CuePlacement {
  /** −1 hard left … +1 hard right, already in SCREEN space. `boardPan()` produces it. */
  pan?: number
}

export interface TableSound {
  enabled: boolean
  setEnabled: (on: boolean) => void
  play: (cue: TableCue, where?: CuePlacement) => void
}

/* ───────────────────────── the preference, as an external store ─────────────────────────
 * localStorage IS an external store, so it is read with the API meant for one rather than copied
 * into component state by an effect. That is not pedantry: the effect version renders once with the
 * wrong value and then again with the right one, so the sound toggle visibly flips on load — and it
 * only works at all because the server and the first client render happen to agree. `getServerSnapshot`
 * makes that agreement explicit and React reconciles to the real value without a hydration mismatch.
 * It also means every board on the page shares one preference. */

const listeners = new Set<() => void>()
let cached: boolean | null = null

function readEnabled(): boolean {
  if (cached === null) {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY)
      // Only an EXPLICIT '0' means off. An absent key is a player who has never expressed a
      // preference, and they get the default — not the falsy reading of "not found".
      cached = stored === null ? DEFAULT_ON : stored === '1'
    } catch {
      cached = DEFAULT_ON // private mode / storage disabled — the preference just is not remembered
    }
  }
  return cached
}

function writeEnabled(on: boolean): void {
  cached = on
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? '1' : '0')
  } catch {
    /* ignore */
  }
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/* ───────────────────────── timing policy ───────────────────────── */

/** Two cues of the same kind never start closer together than this. */
const REPEAT_MIN_GAP = 0.028
/** …and inside this window each one counts as a repeat, so the design attenuates it. */
const REPEAT_WINDOW = 0.35
/** However fast they arrive, a cue is never pushed further into the future than this. */
const MAX_DEFER = 0.2

export function useTableSound(): TableSound {
  const enabled = useSyncExternalStore(subscribe, readEnabled, () => DEFAULT_ON)
  const busRef = useRef<Bus | null>(null)
  /** When each cue last STARTED, on the audio clock, and how many landed in a row. */
  const recent = useRef<Partial<Record<TableCue, { at: number; count: number }>>>({})

  const setEnabled = useCallback((on: boolean) => {
    writeEnabled(on)
    // Turning sound ON is itself a user gesture, which is the moment a mobile browser will let us
    // create and resume a context. Doing it here means the very next cue is audible. Turning it OFF
    // suspends it, because an idle AudioContext still holds the audio device awake.
    if (on) void ensureBus(busRef)
    else void busRef.current?.ctx.suspend().catch(() => {})
  }, [])

  /**
   * Unlock the audio device on the first real gesture, whatever it was.
   *
   * 🩸 Lazily creating the context inside `play()` is not enough, and the reason is the whole point of
   * this hook: **most cues on a games table are not caused by the listener.** The opponent's checker
   * lands, the opponent's dice are thrown, the clock ticks — all of those arrive down a socket, and a
   * browser will not start an AudioContext for a socket message. It only ever grants the privilege
   * during a gesture. So the first tap anywhere on the table buys the permission, and every cue after
   * it is audible regardless of who caused it.
   *
   * Passive + once: it costs nothing and removes itself.
   */
  useEffect(() => {
    if (!enabled) return
    const unlock = () => { void ensureBus(busRef) }
    const opts = { once: true, passive: true } as const
    window.addEventListener('pointerdown', unlock, opts)
    window.addEventListener('keydown', unlock, opts)
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [enabled])

  /**
   * A hidden tab makes no sound and spends no battery.
   *
   * Suspending is the half that saves power; `play()` refusing to schedule while hidden is the half
   * that matters to the player. Without it a match left in a background tab accumulates cues against
   * a clock that is not advancing, and every one of them fires the instant the tab comes back — the
   * board silent for a minute and then a fistful of checkers at once.
   */
  useEffect(() => {
    const onVisibility = () => {
      const ctx = busRef.current?.ctx
      if (!ctx) return
      if (document.hidden) void ctx.suspend().catch(() => {})
      else if (enabled) void ctx.resume().catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [enabled])

  useEffect(() => () => { void busRef.current?.ctx.close().catch(() => {}) }, [])

  /**
   * 🩸 Rewritten twice before Phase 4, and the second time is the one that matters: **nothing is
   * scheduled until the context is actually RUNNING.**
   *
   * The first version bailed when no context existed — and since sound became on-by-default, the only
   * code that ever created one was a toggle nobody had to touch, so the table was silent forever. The
   * second created one on demand and then scheduled immediately. That is still wrong: a context created
   * outside a gesture starts SUSPENDED, `resume()` is asynchronous, and `ctx.currentTime` does not
   * advance while suspended — so every node was scheduled against a clock that was not moving, and the
   * cue was lost rather than delayed. Awaiting the resume and checking the state is the difference
   * between "the sound is late" and "there is no sound".
   */
  const play = useCallback((cue: TableCue, where?: CuePlacement) => {
    if (!enabled) return
    // Checked before the await, not after: by the time an async hop resolves the tab may have come
    // back, and a cue that was caused while nobody was watching should still not be heard.
    if (typeof document !== 'undefined' && document.hidden) return
    const pan = where?.pan

    void (async () => {
      const bus = await ensureBus(busRef)
      if (!bus || bus.ctx.state !== 'running' || document.hidden) return

      const now = bus.ctx.currentTime
      const prev = recent.current[cue]
      const repeat = prev && now - prev.at < REPEAT_WINDOW ? prev.count + 1 : 0
      // Never on top of the previous one of the same kind — see REPEAT_MIN_GAP — and never so far
      // behind that the sound stops belonging to the thing that caused it.
      const at = Math.min(Math.max(now, (prev?.at ?? 0) + REPEAT_MIN_GAP), now + MAX_DEFER)
      recent.current[cue] = { at, count: repeat }

      const { grains } = renderCue(cue, { pan, repeat })
      for (const grain of grains) schedule(bus, grain, at + grain.at)
    })()
  }, [enabled])

  /**
   * 🩸 A fresh object literal here is a performance bug, not a style one. Every consumer that lists
   * `sound` in a dependency array — and every `useCallback` that closes over it — is invalidated on
   * each render, which is how a memoized board stops being memoized: the props change every tick even
   * though nothing about the sound did. The two members are already stable; the wrapper has to be too.
   */
  return useMemo(() => ({ enabled, setEnabled, play }), [enabled, setEnabled, play])
}

/* ═══════════════════════ the mixer ═══════════════════════ */

interface Bus {
  ctx: AudioContext
  /** Where every dry voice lands, and where the room returns. */
  input: GainNode
  /** The room. Null only if `ConvolverNode` is unavailable, in which case the board is simply dry. */
  room: ConvolverNode | null
  /** Whether this browser has `StereoPannerNode`. Without it the board is mono and nothing breaks. */
  canPan: boolean
}

/**
 * One bus per table, built on the first gesture.
 *
 * `input → compressor → master → destination`, with the room hanging off the same input so its
 * return is compressed with everything else rather than sitting on top of it.
 *
 * 🎯 **The compressor is the reason four checkers can land at once.** A turn on a double is four
 * flights, and under reduced motion they can all land inside a few milliseconds; before this they
 * simply summed, and the sum of four impacts that each peak near a third of full scale is a clipped
 * one. A gentle 5:1 above −14 dB with a 4 ms attack costs nothing audible on a single checker and
 * makes the crowded case quieter rather than broken.
 */
async function ensureBus(ref: React.RefObject<Bus | null>): Promise<Bus | null> {
  if (ref.current) {
    if (ref.current.ctx.state === 'suspended') {
      try { await ref.current.ctx.resume() } catch { /* the next gesture will get it */ }
    }
    return ref.current
  }

  let ctx: AudioContext
  try {
    ctx = new AudioContext()
  } catch {
    return null
  }

  // The makeup, deliberately BEFORE the compressor — see MAKEUP_GAIN. The room returns into this same
  // node, so the whole board is lifted by exactly one number and the wet/dry balance does not move.
  const input = ctx.createGain()
  input.gain.value = MAKEUP_GAIN

  const compressor = ctx.createDynamicsCompressor()
  compressor.threshold.value = -14
  compressor.knee.value = 8
  compressor.ratio.value = 5
  compressor.attack.value = 0.004
  compressor.release.value = 0.18

  const master = ctx.createGain()
  master.gain.value = 0.9

  input.connect(compressor).connect(master).connect(ctx.destination)

  let room: ConvolverNode | null = null
  try {
    room = ctx.createConvolver()
    room.buffer = makeRoom(ctx)
    const wet = ctx.createGain()
    wet.gain.value = 0.55
    room.connect(wet).connect(input)
  } catch {
    room = null
  }

  ref.current = { ctx, input, room, canPan: typeof ctx.createStereoPanner === 'function' }
  if (ctx.state === 'suspended') {
    try { await ctx.resume() } catch { /* still suspended; play() checks before scheduling */ }
  }
  return ref.current
}

/**
 * The room, generated rather than downloaded.
 *
 * Decaying noise IS an impulse response — a real one is just a recording of the same thing happening
 * in an actual room — and for a space this small the difference between generated and recorded is not
 * something anyone can hear underneath a checker. What it buys is the zero-fetch promise: no file, no
 * CSP entry, no first cue waiting on a download.
 *
 * Two independently-generated channels rather than one copied to both, because identical channels are
 * a mono reverb and collapse the stereo image the pans just built. The first three milliseconds fade
 * in, which is a pre-delay: it keeps the direct impact distinct from its own reflections, and it is
 * the difference between a board in a room and a board underwater.
 */
function makeRoom(ctx: AudioContext): AudioBuffer {
  const seconds = 0.26
  const frames = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const preDelay = ctx.sampleRate * 0.003
  const buffer = ctx.createBuffer(2, frames, ctx.sampleRate)

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < frames; i++) {
      const t = i / frames
      const onset = Math.min(1, i / preDelay)
      data[i] = (Math.random() * 2 - 1) * onset * Math.pow(1 - t, 3.4)
    }
  }
  return buffer
}

/* ═══════════════════════ one grain ═══════════════════════ */

/**
 * Turn one grain of the design into nodes and start it.
 *
 * Noise grains carry a decay on the SAMPLES as well as on the gain, because the gain envelope alone
 * leaves an audible floor for the whole length and the result reads as a hiss that was cut short
 * rather than as an impact. Mode grains are a single oscillator with a fast attack and, usually, a
 * downward bend — a struck body loses pitch as the energy leaves it, and that droop is most of what
 * the ear reads as weight.
 */
function schedule(bus: Bus, grain: Grain, when: number): void {
  const { ctx } = bus
  const seconds = grain.ms / 1000
  const amp = ctx.createGain()
  const spent: AudioNode[] = [amp]
  let source: AudioScheduledSourceNode

  if (grain.kind === 'noise') {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * seconds))
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < frames; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / frames, grain.shape)
    }

    const src = ctx.createBufferSource()
    src.buffer = buffer

    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = grain.hz
    filter.Q.value = grain.q
    spent.push(filter)

    amp.gain.setValueAtTime(grain.gain, when)
    amp.gain.exponentialRampToValueAtTime(0.0001, when + seconds)

    src.connect(filter).connect(amp)
    source = src
  } else {
    const osc = ctx.createOscillator()
    osc.type = grain.type
    osc.frequency.setValueAtTime(grain.hz, when)
    if (grain.bend !== 1) osc.frequency.exponentialRampToValueAtTime(grain.hz * grain.bend, when + seconds)

    // Exponential all the way, which is why it starts at 0.0001 rather than 0 — an exponential ramp
    // from zero is undefined and silently does nothing.
    amp.gain.setValueAtTime(0.0001, when)
    amp.gain.exponentialRampToValueAtTime(grain.gain, when + grain.attack)
    amp.gain.exponentialRampToValueAtTime(0.0001, when + seconds)

    osc.connect(amp)
    source = osc
  }

  let out: AudioNode = amp
  if (bus.canPan && grain.pan !== 0) {
    const panner = ctx.createStereoPanner()
    panner.pan.value = grain.pan
    amp.connect(panner)
    spent.push(panner)
    out = panner
  }
  out.connect(bus.input)

  if (bus.room && grain.send > 0) {
    const send = ctx.createGain()
    send.gain.value = grain.send
    out.connect(send).connect(bus.room)
    spent.push(send)
  }

  source.start(when)
  source.stop(when + seconds + 0.02)
  // A finished node is collectable on its own, but a busy match schedules a few thousand of them and
  // "collectable" is not "collected". Cutting the chain when the source ends is one line and removes
  // the question.
  source.onended = () => { for (const node of spent) node.disconnect() }
}
