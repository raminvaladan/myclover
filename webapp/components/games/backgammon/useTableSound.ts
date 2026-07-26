'use client'

/**
 * MY CLOVER — the backgammon table's sound set (Games Phase 2).
 *
 * Every cue is SYNTHESISED with the Web Audio API rather than loaded from a file. That is not
 * cleverness for its own sake:
 *   • nothing to download, so the first checker you move already clicks;
 *   • nothing for the Content-Security-Policy to allow, and nothing served from another origin;
 *   • a click can be pitched, shortened or roughened by changing a number, which is how you actually
 *     tune a sound to a board rather than hunting for a different sample.
 *
 * A dice roll built from a handful of randomised transients also never sounds like the same recording
 * twice — a looped sample on every roll is exactly what makes a game feel cheap after ten minutes.
 *
 * ── On by default, and why that changed ─────────────────────────────────────────────────────────
 * It used to default to OFF, out of the reasonable instinct that a page which makes noise unbidden is
 * rude. On a games table that instinct is wrong: a checker that lands in silence, dice that roll in
 * silence and a clock that runs out in silence make a beautifully drawn board feel like a diagram.
 * Sound here is not an announcement — it is the physical feedback that the board is a board — and a
 * player who does not want it turns it off in the table menu, where it is one tap away.
 *
 * The AudioContext is created lazily on the first cue rather than up front, because a mobile browser
 * refuses to start one outside a user gesture — and every cue is downstream of a tap.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'

export type TableCue = 'checker' | 'dice' | 'hit' | 'bearOff' | 'tick'

const STORAGE_KEY = 'clover.games.sound'
/** Shared by the client reader and the server snapshot, so hydration only corrects a real preference. */
const DEFAULT_ON = true

export interface TableSound {
  enabled: boolean
  setEnabled: (on: boolean) => void
  play: (cue: TableCue) => void
}

/* ───────────────────────── the preference, as an external store ─────────────────────────
 * localStorage IS an external store, so it is read with the API meant for one rather than copied
 * into component state by an effect. That is not pedantry: the effect version renders once with the
 * wrong value and then again with the right one, so the sound toggle visibly flips on load — and it
 * only works at all because the server and the first client render happen to agree. `getServerSnapshot`
 * makes that agreement explicit (the server always says "off") and React reconciles to the real value
 * without a hydration mismatch. It also means every board on the page shares one preference. */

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

export function useTableSound(): TableSound {
  const enabled = useSyncExternalStore(subscribe, readEnabled, () => DEFAULT_ON)
  const ctxRef = useRef<AudioContext | null>(null)

  const setEnabled = useCallback((on: boolean) => {
    writeEnabled(on)
    // Turning sound ON is itself a user gesture, which is the moment a mobile browser will let us
    // create and resume a context. Doing it here means the very next cue is audible.
    if (on) void ensureContext(ctxRef)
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
    const unlock = () => { void ensureContext(ctxRef) }
    const opts = { once: true, passive: true } as const
    window.addEventListener('pointerdown', unlock, opts)
    window.addEventListener('keydown', unlock, opts)
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [enabled])

  useEffect(() => () => { void ctxRef.current?.close() }, [])

  /**
   * 🩸 Rewritten twice, and the second time is the one that matters: **nothing is scheduled until the
   * context is actually RUNNING.**
   *
   * The first version bailed when no context existed — and since sound became on-by-default, the only
   * code that ever created one was a toggle nobody had to touch, so the table was silent forever. The
   * second created one on demand and then scheduled immediately. That is still wrong: a context created
   * outside a gesture starts SUSPENDED, `resume()` is asynchronous, and `ctx.currentTime` does not
   * advance while suspended — so every node was scheduled against a clock that was not moving, and the
   * cue was lost rather than delayed. Awaiting the resume and checking the state is the difference
   * between "the sound is late" and "there is no sound".
   */
  const play = useCallback((cue: TableCue) => {
    if (!enabled) return
    void (async () => {
      await ensureContext(ctxRef)
      const ctx = ctxRef.current
      if (!ctx) return
      if (ctx.state !== 'running') {
        try { await ctx.resume() } catch { return }
      }
      if (ctx.state === 'running') render(ctx, cue)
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

async function ensureContext(ref: React.RefObject<AudioContext | null>): Promise<void> {
  if (ref.current) {
    if (ref.current.state === 'suspended') await ref.current.resume()
    return
  }
  try {
    ref.current = new AudioContext()
    if (ref.current.state === 'suspended') await ref.current.resume()
  } catch {
    ref.current = null
  }
}

/* ───────────────────────── synthesis ───────────────────────── */

/** Short burst of filtered noise — the "click" half of a checker landing. */
function noiseBurst(ctx: AudioContext, when: number, ms: number, gain: number, hz: number, q = 1): void {
  const frames = Math.max(1, Math.floor((ctx.sampleRate * ms) / 1000))
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < frames; i++) {
    // Linearly-decaying white noise. A decay envelope on the SAMPLES (not just the gain node) is what
    // makes it read as an impact rather than a hiss that was cut short.
    data[i] = (Math.random() * 2 - 1) * (1 - i / frames)
  }

  const src = ctx.createBufferSource()
  src.buffer = buffer

  const filter = ctx.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = hz
  filter.Q.value = q

  const amp = ctx.createGain()
  amp.gain.setValueAtTime(gain, when)
  amp.gain.exponentialRampToValueAtTime(0.0001, when + ms / 1000)

  src.connect(filter).connect(amp).connect(ctx.destination)
  src.start(when)
  src.stop(when + ms / 1000 + 0.02)
}

/** A pitched tone with a percussive envelope — the "body" half, and the chimes. */
function tone(ctx: AudioContext, when: number, hz: number, ms: number, gain: number, type: OscillatorType = 'sine'): void {
  const osc = ctx.createOscillator()
  osc.type = type
  osc.frequency.setValueAtTime(hz, when)

  const amp = ctx.createGain()
  amp.gain.setValueAtTime(0.0001, when)
  amp.gain.exponentialRampToValueAtTime(gain, when + 0.006)
  amp.gain.exponentialRampToValueAtTime(0.0001, when + ms / 1000)

  osc.connect(amp).connect(ctx.destination)
  osc.start(when)
  osc.stop(when + ms / 1000 + 0.02)
}

function render(ctx: AudioContext, cue: TableCue): void {
  const t = ctx.currentTime

  switch (cue) {
    case 'checker':
      // A click with a body: the noise is the contact, the low sine is the felt underneath it.
      noiseBurst(ctx, t, 42, 0.16, 2400, 1.2)
      tone(ctx, t, 140, 70, 0.05)
      break

    case 'hit':
      // The same impact, pitched down and roughened, plus a bare fifth — dissonant enough to register
      // as "that was not good for someone" without being a cartoon sting.
      noiseBurst(ctx, t, 60, 0.22, 1500, 0.9)
      tone(ctx, t, 104, 120, 0.07)
      tone(ctx, t + 0.02, 156, 110, 0.045, 'triangle')
      break

    case 'dice': {
      // 4–6 transients at irregular gaps, then two settle clicks. The randomness is the point: real
      // dice never rattle the same way twice, and a fixed rhythm is what makes a rolled die sound fake.
      const bounces = 4 + Math.floor(Math.random() * 3)
      let at = t
      for (let i = 0; i < bounces; i++) {
        noiseBurst(ctx, at, 26, 0.13 - i * 0.014, 3000 + Math.random() * 1800, 1.6)
        at += 0.045 + Math.random() * 0.055
      }
      noiseBurst(ctx, at + 0.05, 34, 0.1, 2200, 1.1)
      noiseBurst(ctx, at + 0.12, 28, 0.07, 1900, 1.1)
      break
    }

    case 'bearOff':
      // Rising two-note chime — the only genuinely "good news" sound on the board, so it is the only
      // one with a melodic interval.
      tone(ctx, t, 660, 150, 0.09, 'triangle')
      tone(ctx, t + 0.09, 880, 220, 0.075, 'triangle')
      break

    case 'tick':
      // 🩸 This was an 880Hz SQUARE wave, and Ramin heard it for what it was: the system beep. A
      // square is the harshest timbre there is — all odd harmonics, no decay shape — and firing one
      // once a second at a player who is already out of time is the opposite of helping them.
      //
      // A wood block instead: a very short filtered click with a low body under it, at a third of the
      // volume. It reads as a clock, not as an error.
      noiseBurst(ctx, t, 14, 0.055, 1400, 2.4)
      tone(ctx, t, 320, 55, 0.022)
      break
  }
}
