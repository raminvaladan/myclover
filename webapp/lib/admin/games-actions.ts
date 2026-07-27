'use server'

import { gateAction } from './gate'
import type { GamesSettingsInput, GameRegistryInput } from './registry'

/**
 * MY CLOVER — Games admin Server Actions (Games Phase 7).
 *
 * Thin wrappers over the capability gate, exactly like `draw-actions.ts`. Nothing here does work: the
 * caller's state for the action's capability decides allow → run now, approval → queue for a senior
 * admin, block → denied, and the real executors live in `registry.ts`.
 *
 * The verdict actions (`game.open_dispute` / `game.void_match` / `game.award_match`) shipped in Phase 6
 * and are re-exported here so a single import serves the whole panel — they call database functions
 * that settle AND flip the status in one transaction. Nothing in the admin panel writes `game_matches`
 * directly, because that would be a second implementation of settlement that nothing holds to the first.
 */

export type ActionResult = { ok: true; data?: any; pending?: boolean } | { ok: false; error: string }
// NOTE: do NOT re-export the imported types from this 'use server' module — SWC emits a runtime
// reference into the server-reference manifest and the module throws on eval. They are imported purely
// as (erased) annotations; the client components declare their own local shapes.

/* ── registry & visibility (games.manage) ── */

/** The master switch for the whole section. Deliberately separate from every other setting. */
export async function adminSetGamesSectionEnabled(enabled: boolean): Promise<ActionResult> {
  return gateAction('game.set_section_enabled', { enabled })
}

/** Clock, fair-play and matchmaking knobs. Seconds in, seconds stored. */
export async function adminSaveGamesSettings(input: GamesSettingsInput): Promise<ActionResult> {
  return gateAction('game.save_settings', { input })
}

/**
 * One game's registry row. `slug` is carried for the approval queue's description only — the executor
 * re-reads the row it is about to write, so a stale slug in a queued payload cannot retarget it.
 */
export async function adminSaveGameRegistry(gameId: string, slug: string, input: GameRegistryInput): Promise<ActionResult> {
  return gateAction('game.save_registry', { gameId, slug, ...input })
}

/**
 * Mint a game's own wallet on the active network.
 *
 * It lives here rather than in the finance panel because this is where its absence is VISIBLE: the
 * staking-readiness card already knows the wallet is missing and already explains that staked matches
 * refuse to start without it. Telling an admin to go and find the right role in another screen, when
 * the screen they are on has already diagnosed the problem, is a instruction where a button belongs.
 *
 * It is the same gated action the finance panel uses — same capability, same approval path, same audit
 * row. Only the entry point is new.
 *
 * Phase 10: the role is `{slug}_wallet`, so each game's money is its own. Defaulted to backgammon
 * because that is the only game with stakes today, and named explicitly so the second one cannot
 * silently inherit the first one's wallet.
 */
export async function adminGenerateGamesEscrow(slug = 'backgammon'): Promise<ActionResult> {
  const name = slug.charAt(0).toUpperCase() + slug.slice(1).replace(/_/g, ' ')
  return gateAction('finance.generate_wallet', { role: `${slug}_wallet`, label: `${name} wallet` })
}

/* ── live ops & adjudication (games.moderate / games.adjudicate) ── */

/** Park an ambiguous match: stakes stay held, the clock stops deciding it, a human looks. */
export async function adminOpenGameDispute(matchId: string, reason: string): Promise<ActionResult> {
  return gateAction('game.open_dispute', { matchId, reason })
}

/** No result stands — both stakes go back. Costs nothing on-chain, because nothing ever moved. */
export async function adminVoidGameMatch(matchId: string, reason: string): Promise<ActionResult> {
  return gateAction('game.void_match', { matchId, reason })
}

/** Rule a disputed match. Moves real TRX, so `games.adjudicate` defaults to the approval state. */
export async function adminAwardGameMatch(matchId: string, winnerId: string, note?: string): Promise<ActionResult> {
  return gateAction('game.award_match', { matchId, winnerId, note })
}
