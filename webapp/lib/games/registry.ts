/**
 * MY CLOVER — Games section registry: shared types + the visibility rule (Phase 0).
 *
 * Pure data + pure functions, importable from BOTH server and client (no server-only imports,
 * no JSX) — same contract as `lib/admin/capabilities.ts`.
 *
 * ── Where the visibility rule lives ──────────────────────────────────────────────────────────
 * The same rule is stated in three places, on purpose, because each guards a different door:
 *
 *   1. RLS policies in `supabase/migrations/20260725120000_games_p0_…sql` — guards the BROWSER
 *      reading the table directly through PostgREST.
 *   2. `Clover.Api/Services/GamesService.cs` — guards the API. The backend connects as `postgres`,
 *      which owns the tables and bypasses RLS entirely, so without this the API would serve hidden
 *      games to anyone.
 *   3. Here — for rendering only. This is the ONLY one of the three that is not a security boundary:
 *      by the time a game reaches this code the server has already decided the caller may see it.
 *
 * So treat 1 and 2 as the enforcement and this as presentation. If the rule ever changes, change
 * all three in the same commit — a divergence here shows up as a UI that promises something the
 * API then refuses.
 */

/** Lifecycle of a game in the registry. Admins always see every state; everyone else, see below. */
export type GameStatus = 'hidden' | 'coming_soon' | 'free_only' | 'live'

/** Audience buckets an admin can hide a game from. `admin` is not one: the panel always sees all. */
export type VisibilityGroup = 'guest' | 'authenticated' | 'creator'

/** The resolved audience of the current viewer, as the API reports it. */
export type ViewerGroup = VisibilityGroup | 'admin'

export const VISIBILITY_GROUPS: readonly VisibilityGroup[] = ['guest', 'authenticated', 'creator'] as const

/** A locale→text map (`{ en: "Backgammon", fa: "تخته‌نرد", … }`), as stored in `games.*_i18n`. */
export type I18nMap = Record<string, string>

/** One game as `GET /api/v1/games` returns it. `hidden_for_groups` is admin config and is not sent. */
export interface GameSummary {
  id: string
  slug: string
  name: I18nMap
  description: I18nMap
  icon: string | null
  cover_image_url: string | null
  status: GameStatus
  /** Derived server-side so no client re-implements what a status means. */
  playable: boolean
  free_play: boolean
  staking: boolean
  min_stake_sun: number
  max_stake_sun: number
  rake_bps: number
  sort_order: number
  meta: Record<string, unknown>
}

export interface GamesRegistry {
  /** Master switch (`platform_settings.games_settings.enabled`). Off ⇒ the section is dark. */
  section_enabled: boolean
  viewer_group: ViewerGroup
  games: GameSummary[]
}

/** What an empty/unreachable registry looks like — render this rather than a spinner that never ends. */
export const EMPTY_REGISTRY: GamesRegistry = { section_enabled: false, viewer_group: 'guest', games: [] }

/* ───────────────────────── viewer group ───────────────────────── */

/**
 * Which audience bucket a viewer falls into. Mirrors the CASE in GamesService.
 * `role` is `users.role` ('user' | 'creator' | 'admin'); pass null/undefined for a logged-out visitor.
 */
export function resolveViewerGroup(role: string | null | undefined, isLoggedIn = !!role): ViewerGroup {
  if (!isLoggedIn) return 'guest'
  if (role === 'admin') return 'admin'
  if (role === 'creator') return 'creator'
  return 'authenticated'
}

/* ───────────────────────── visibility ───────────────────────── */

/**
 * The rule: visible ⇔ the section is on, the status is not `hidden`, and the viewer's group is not
 * in `hidden_for_groups`. Admins bypass all three.
 *
 * Note the argument shape: `hiddenForGroups` is passed separately because the public API payload
 * deliberately omits it. Only admin surfaces (Phase 7), which read the row with the service-role
 * client, have it — everywhere else the server already applied this and the answer is "yes".
 */
export function isVisibleTo(
  game: Pick<GameSummary, 'status'>,
  viewer: ViewerGroup,
  hiddenForGroups: readonly string[] = [],
  sectionEnabled = true,
): boolean {
  if (viewer === 'admin') return true
  if (!sectionEnabled) return false
  if (game.status === 'hidden') return false
  return !hiddenForGroups.includes(viewer)
}

/** Can this viewer actually start a match — free or staked? `coming_soon` is a teaser, not a game. */
export const canPlay = (game: Pick<GameSummary, 'status'>): boolean =>
  game.status === 'free_only' || game.status === 'live'

/** Can this game be played FOR MONEY? Only when fully live. */
export const canStake = (game: Pick<GameSummary, 'status'>): boolean => game.status === 'live'

/* ───────────────────────── i18n maps ───────────────────────── */

/**
 * Resolve a locale→text map: exact locale → base language (`pt-BR` → `pt`) → English → fallback.
 * Admin-created rows may be missing any given locale, so every step here is reachable in practice.
 */
export function localized(map: I18nMap | null | undefined, locale: string, fallback = ''): string {
  if (!map) return fallback
  if (map[locale]) return map[locale]
  const base = locale.split('-')[0]
  if (base && map[base]) return map[base]
  // Some maps key the regional form only (e.g. only `pt-BR` exists) — accept any variant of the base.
  const variant = Object.keys(map).find((k) => k.split('-')[0] === base)
  if (variant && map[variant]) return map[variant]
  return map.en || fallback
}

export const gameName = (game: GameSummary, locale: string): string => localized(game.name, locale, game.slug)
export const gameDescription = (game: GameSummary, locale: string): string => localized(game.description, locale)

/* ───────────────────────── stakes ───────────────────────── */

export const SUN_PER_TRX = 1_000_000

/** sun → whole TRX for display. Stakes are stored in sun (integer) and never in floats. */
export const sunToTrx = (sun: number): number => sun / SUN_PER_TRX

/**
 * Human stake range. `max_stake_sun = 0` means UNBOUNDED, not zero — reading it as a ceiling would
 * silently forbid every stake, which is what the DB comment warns about.
 */
export function stakeRangeLabel(game: Pick<GameSummary, 'min_stake_sun' | 'max_stake_sun'>): string {
  const min = sunToTrx(game.min_stake_sun)
  if (game.max_stake_sun === 0) return `${min}+ TRX`
  return `${min} – ${sunToTrx(game.max_stake_sun)} TRX`
}

/** Platform cut on a staked match, as a percentage, from basis points. */
export const rakePercent = (game: Pick<GameSummary, 'rake_bps'>): number => game.rake_bps / 100
