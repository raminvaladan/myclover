import type { Tournament } from './tournaments'

/**
 * Pure display arithmetic for a tournament, shared by the server pages and the browser. Tournaments
 * Phase 5.
 *
 * No directive and no imports with side effects, deliberately: the public page renders the same
 * numbers twice — once on the server for a crawler, once in the browser once it goes live — and two
 * copies of "what is this actually played for" would eventually disagree. Everything here is a
 * projection for DISPLAY; `settle_game_tournament` owns the money.
 */

/**
 * Named by DEPTH, not by index, so it reads right at every field size: the last round is the final
 * whether the bracket holds 4 players or 1024. The same rule the players' own page uses — a public
 * page that called round 3 of 4 "Round 3" while the authed one called it "Semifinals" would be two
 * names for one thing.
 */
export function roundKey(round: number, rounds: number): 'final' | 'semis' | 'quarters' | 'other' {
  if (round >= rounds) return 'final'
  if (round === rounds - 1) return 'semis'
  if (round === rounds - 2) return 'quarters'
  return 'other'
}

/**
 * What is actually played for: the collected pool less the platform's and the host's locked cuts.
 *
 * 🚨 A DISPLAY figure only. The real division happens in `settle_game_tournament` against the money
 * that provably arrived on chain, and this must never become the thing that decides a payout. While
 * registration is open nothing has been collected yet, so it is PROJECTED from the confirmed field —
 * which is why the page labels those two cases with different words.
 */
export function playedForSun(t: Tournament): number {
  const collected = t.status === 'registration' ? t.entries_confirmed * t.buy_in_sun : t.prize_pool_sun
  return Math.max(0, collected - Math.floor((collected * (t.rake_bps + t.creator_fee_bps)) / 10000))
}

/**
 * The prize table as advertised: one row per place with its share of `playedForSun`.
 *
 * ⚠️ Places TIE in this bracket — both losing semifinalists finish third and nobody is fourth — and
 * settlement POOLS tied slices before dividing them equally. This projection deliberately does not
 * model that: it shows the split as the creator locked it, which is what a visitor was promised. The
 * page carries a line saying so, because a table that quietly disagreed with the payout would be
 * worse than no table.
 */
export function prizeRows(t: Tournament): { place: number; bps: number; sun: number }[] {
  const pool = playedForSun(t)
  return (t.prize_split ?? [])
    .slice()
    .sort((a, b) => a.place - b.place)
    .map((s) => ({ place: s.place, bps: s.bps, sun: Math.floor((pool * s.bps) / 10000) }))
}

/**
 * The medal for a finishing place, as a path under `public/`.
 *
 * Three places have a medal and everything below shares the cup — which is the truth about a podium
 * rather than a shortcut: there is no fourth-place medal to draw. Keyed on the PLACE and never on a
 * row index, because a split is a list of places and a page is free to render them in any order; an
 * index would hand the silver to whoever happened to be printed second.
 *
 * ⚠️ These four files live in `webapp/public/icons/`. The medals are 350×512 and the cup is 64×64,
 * so anything rendering them needs a fixed box with `object-fit: contain` — one shared width and
 * height would squash the cup.
 */
export function placeIcon(place: number): string {
  return place === 1 ? '/icons/1st.png'
    : place === 2 ? '/icons/2nd.png'
    : place === 3 ? '/icons/3rd.png'
    : '/icons/cup.png'
}

/** TRX from sun for display, trimmed of trailing zeros. Money is never COMPUTED here, only printed. */
export function trxLabel(sun: number, locale?: string): string {
  return (sun / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 6 })
}
