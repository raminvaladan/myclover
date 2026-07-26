'use client'

/**
 * MY CLOVER — the table's own preferences.
 *
 * Three switches that change how the table behaves for one player and nothing else: whether it rolls
 * for them, whether it plays a move that had no alternative, and whether it lights up where a picked-up
 * checker may go.
 *
 * ── Why these are local and not on the server ────────────────────────────────────────────────────
 * None of them can affect the game. Auto-roll asks the server to roll at the moment the player would
 * have pressed the button; auto-move sends a move the server had already listed as the only legal one;
 * showing targets draws a glow. The server would decide all three identically either way, so storing
 * them per-device is not a shortcut — it is the correct scope. A player's phone and their laptop are
 * allowed to disagree about whether they want the dice thrown for them.
 *
 * localStorage IS an external store, so it is read with the API meant for one rather than copied into
 * state by an effect — which renders once with the wrong value and again with the right one, so every
 * switch visibly flips on load. `getServerSnapshot` returns the defaults, so hydration only corrects a
 * preference the player actually expressed.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react'

export interface TablePrefs {
  /** Roll as soon as it is this player's turn, instead of waiting for the button. */
  autoRoll: boolean
  /** When a roll leaves exactly one legal move, play it rather than making them find it. */
  autoMove: boolean
  /** Light the points a picked-up checker may travel to. */
  showMoves: boolean
}

export type TablePrefKey = keyof TablePrefs

const DEFAULTS: TablePrefs = {
  autoRoll: false,
  // On by default: a roll with one legal move is not a decision, and making a player hunt for the
  // only thing they are allowed to do is a puzzle the game did not intend to set.
  autoMove: true,
  showMoves: true,
}

const STORAGE_KEY = 'clover.games.prefs'

const listeners = new Set<() => void>()
let cached: TablePrefs | null = null
/** Cached JSON of `cached`, so getSnapshot returns a stable reference and never loops a render. */
let snapshot: TablePrefs = DEFAULTS

function read(): TablePrefs {
  if (cached === null) {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      const parsed = raw ? (JSON.parse(raw) as Partial<TablePrefs>) : {}
      cached = {
        autoRoll: typeof parsed.autoRoll === 'boolean' ? parsed.autoRoll : DEFAULTS.autoRoll,
        autoMove: typeof parsed.autoMove === 'boolean' ? parsed.autoMove : DEFAULTS.autoMove,
        showMoves: typeof parsed.showMoves === 'boolean' ? parsed.showMoves : DEFAULTS.showMoves,
      }
    } catch {
      // Private mode, storage disabled, or a corrupted value somebody typed into devtools. A table
      // that refuses to render because a preference did not parse is worse than one that forgets.
      cached = { ...DEFAULTS }
    }
    snapshot = cached
  }
  return snapshot
}

function write(next: TablePrefs): void {
  cached = next
  snapshot = next
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* ignore — the preference applies for this session either way */
  }
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useTablePrefs(): TablePrefs & { set: (key: TablePrefKey, value: boolean) => void } {
  const prefs = useSyncExternalStore(subscribe, read, () => DEFAULTS)
  const set = useCallback((key: TablePrefKey, value: boolean) => {
    write({ ...read(), [key]: value })
  }, [])
  // Memoized for the same reason as the sound hook: a new object every render invalidates every
  // dependency array that mentions it, and one of those is what keeps the board from re-rendering
  // five times a second.
  return useMemo(() => ({ ...prefs, set }), [prefs, set])
}
