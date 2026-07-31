/* eslint-disable @typescript-eslint/no-explicit-any */
import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveNetwork } from './network'
import { VISIBILITY_GROUPS, type GameStatus, type VisibilityGroup } from '@/lib/games/registry'

/**
 * MY CLOVER — Games admin data layer (Games Phase 7). SERVER-ONLY, read-only.
 *
 * Every query here runs on the service-role client, so RLS is bypassed and the panel sees the whole
 * truth — including games that are hidden from everyone and matches neither player may read. That is
 * the point of an admin surface, and it is also why nothing in this file writes: writes belong to the
 * capability-gated executors in `registry.ts`, which is where the approval workflow and the audit log
 * live.
 *
 * ── The rule this module is careful about ────────────────────────────────────────────────────────
 * A match with money on it ends through `settle_game_match` / `void_game_match` / `award_game_match`
 * and nothing else. So this file never computes what a match "should" pay — it reports what the
 * ledger already says. Where a number could be derived two ways (the payout, the rake), the ledger
 * row wins, because that is the row the invariant was asserted against at write time.
 */

/* ═══════════════════════════════ shared shapes ═══════════════════════════════ */

export const SUN = 1_000_000
export const sunToTrx = (sun: number | null | undefined): number => (Number(sun) || 0) / SUN

/** Matches that are still alive in some sense — nothing here has a final result yet. */
export const OPEN_STATUSES = ['open_challenge', 'matched', 'staking', 'in_progress', 'adjudicating'] as const
/** Matches that are running right now: both seats taken, the clock is the only thing still to speak. */
export const LIVE_STATUSES = ['matched', 'staking', 'in_progress'] as const

export interface GamesClockKnobs {
  perMoveSeconds: number
  reserveSeconds: number
  graceTriggerSeconds: number
  graceFloorSeconds: number
  /**
   * The two alternative clocks a player may choose when they create a challenge (lobby redesign
   * Phase 4). **Standard is deliberately absent**: standard IS `perMoveSeconds`/`reserveSeconds`
   * above, so there is one number per knob rather than two that can disagree.
   *
   * Fixed names rather than a free list, because the lobby carries a translated label per name in 22
   * locales — a preset an operator invented would render as its own raw name.
   */
  speedPerMoveSeconds: number
  speedReserveSeconds: number
  casualPerMoveSeconds: number
  casualReserveSeconds: number
}

export interface GamesSettingsView {
  /** The master switch. False ⇒ the whole section is dark for everyone but admins. */
  enabled: boolean
  clock: GamesClockKnobs
  /** Per-user, per-day ceiling on staked play, in sun. 0 = no cap. */
  dailyStakeCapSun: number
  abuseTimeoutLimit: number
  abuseWindowHours: number
  abandonMatchedSeconds: number
  challengeExpirySeconds: number
  /**
   * The match lengths the lobby offers, ascending — `games_settings.match.lengths`. Match play Phase 10.
   *
   * Normalised exactly the way `MatchSettings.MatchLengthsFrom` normalises it in C# and the registry's
   * `match_lengths` CTE normalises it in SQL, because this is the third reader of one allow-list and a
   * panel showing a fourth answer would be the place an operator learns the wrong thing.
   */
  matchLengths: number[]
  /** Does the section play with the doubling cube? `games_settings.match.cube`, absent meaning no. */
  cubeEnabled: boolean
  updatedAt: string | null
}

/** Ramin's ladder — the same list `MatchSettings.DefaultMatchLengths` falls back to. */
export const DEFAULT_MATCH_LENGTHS = [1, 3, 5, 7, 9, 11, 13, 15]
/** The CHECK on `game_matches.match_to`, and `BackgammonMatchScore.MaxMatchTo`. */
export const MAX_MATCH_TO = 99

export interface AdminGameRow {
  id: string
  slug: string
  name: string
  icon: string | null
  status: GameStatus
  hiddenForGroups: VisibilityGroup[]
  minStakeSun: number
  maxStakeSun: number
  rakeBps: number
  sortOrder: number
  updatedAt: string | null
  /** Live counters so the operator can see what a status change would land on. */
  liveMatches: number
  openChallenges: number
  disputes: number
}

export interface GamesReadiness {
  /** The network the platform is currently on — a match's escrow must exist on THIS one. */
  networkLabel: string
  networkDbValue: string
  isTestnet: boolean
  /** The active per-game wallet (`{slug}_wallet`) on the active network. Staked play refuses without it. */
  escrowWallet: { address: string; label: string | null } | null
  /** Matches sitting in adjudication with stakes still held. */
  disputes: number
  /** Rows `game_settlement_audit()` cannot explain. Empty is the healthy answer. */
  ledgerProblems: number
}

export interface GamesOverview {
  settings: GamesSettingsView
  games: AdminGameRow[]
  readiness: GamesReadiness
}

/* ═══════════════════════════════ registry + settings ═══════════════════════════════ */

const int = (v: unknown, fallback: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

/**
 * Read `platform_settings.games_settings` into a typed view.
 *
 * Defaults mirror the Phase 0 seed field by field — deliberately the same numbers `MatchSettings.Defaults`
 * falls back to in C#. A half-written blob therefore shows the operator the value the engine would
 * actually use, not a zero that looks like a setting.
 *
 * Two seeded keys are NOT surfaced: `matchmaking.queue_timeout_seconds` and `default_rake_bps`. Nothing
 * reads either one (rake comes from `games.rake_bps` per game), and a knob in an admin panel that moves
 * nothing is worse than no knob at all.
 */
export function parseGamesSettings(value: any, updatedAt: string | null = null): GamesSettingsView {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, any>
  const c = (v.clock && typeof v.clock === 'object' ? v.clock : {}) as Record<string, any>
  const mm = (v.matchmaking && typeof v.matchmaking === 'object' ? v.matchmaking : {}) as Record<string, any>
  // Same rule as the knobs above: an absent preset shows the number the Phase 4 migration seeds, so
  // the operator is looking at what the engine would use rather than at a zero that looks like a
  // setting. A platform whose blob really has no presets simply offers standard alone until this form
  // is saved, which is what writes them.
  const pre = (c.presets && typeof c.presets === 'object' ? c.presets : {}) as Record<string, any>
  const speed = (pre.speed && typeof pre.speed === 'object' ? pre.speed : {}) as Record<string, any>
  const casual = (pre.casual && typeof pre.casual === 'object' ? pre.casual : {}) as Record<string, any>
  const match = (v.match && typeof v.match === 'object' ? v.match : {}) as Record<string, any>
  return {
    enabled: v.enabled === true,
    clock: {
      perMoveSeconds: int(c.per_move_seconds, 20),
      reserveSeconds: int(c.reserve_seconds, 120),
      graceTriggerSeconds: int(c.grace_trigger_seconds, 15),
      graceFloorSeconds: int(c.grace_floor_seconds, 30),
      speedPerMoveSeconds: int(speed.per_move_seconds, 10),
      speedReserveSeconds: int(speed.reserve_seconds, 60),
      casualPerMoveSeconds: int(casual.per_move_seconds, 30),
      casualReserveSeconds: int(casual.reserve_seconds, 180),
    },
    dailyStakeCapSun: int(v.daily_stake_cap_sun, 0),
    abuseTimeoutLimit: int(v.abuse_timeout_limit, 3),
    abuseWindowHours: int(v.abuse_window_hours, 24),
    abandonMatchedSeconds: int(v.abandon_matched_seconds, 300),
    challengeExpirySeconds: int(mm.challenge_expiry_seconds, 900),
    matchLengths: matchLengthsOf(match.lengths),
    cubeEnabled: match.cube === true,
    updatedAt,
  }
}

/**
 * The offered lengths, normalised — a port of `MatchSettings.MatchLengthsFrom`.
 *
 * Three rules, all of them load-bearing and none of them this panel's invention: **1 is always
 * offered** (it is the single game the platform played before match play existed, and the one option
 * that cannot be wrong), a value outside 1–99 is DROPPED rather than fatal, and a list with nothing
 * usable in it reads as the defaults — because an empty list is a mistake, not an instruction to offer
 * one length. Change any of them here and the panel starts showing an operator something the lobby and
 * the server do not agree with.
 */
function matchLengthsOf(raw: unknown): number[] {
  if (!Array.isArray(raw)) return DEFAULT_MATCH_LENGTHS
  const usable = Array.from(
    new Set(
      raw
        .map((n) => Math.trunc(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= MAX_MATCH_TO)
        .concat(1),
    ),
  ).sort((a, b) => a - b)
  return usable.length > 1 ? usable : DEFAULT_MATCH_LENGTHS
}

const asGroups = (v: unknown): VisibilityGroup[] =>
  Array.isArray(v) ? (v.filter((g) => (VISIBILITY_GROUPS as readonly string[]).includes(g)) as VisibilityGroup[]) : []

/** The registry screen: the switches, the games, and whether staking could actually work today. */
export async function getGamesOverview(): Promise<GamesOverview> {
  const db = createAdminClient()
  const network = await getActiveNetwork()

  const [settingsRes, gamesRes, matchesRes, escrowRes, auditRes] = await Promise.all([
    db.from('platform_settings').select('value, updated_at').eq('key', 'games_settings').maybeSingle(),
    db.from('games').select('id, slug, name_i18n, icon, status, hidden_for_groups, min_stake_sun, max_stake_sun, rake_bps, sort_order, updated_at').order('sort_order'),
    // One scan of the open matches rather than three counts per game: the table is small by
    // construction (everything terminal leaves these statuses) and this keeps it to a single round trip.
    db.from('game_matches').select('game_id, status').in('status', OPEN_STATUSES as unknown as string[]),
    // Phase 10: one wallet PER GAME, role `{slug}_wallet`. Backgammon is still the only game with money,
    // so this screen reads its wallet by name; when a second staking game ships this becomes the
    // `game_wallets_on_network()` listing that Finance already uses.
    db.from('platform_wallets').select('address, label').eq('role', 'backgammon_wallet').eq('network', network.dbValue).eq('is_active', true).maybeSingle(),
    db.rpc('game_settlement_audit'),
  ])

  const perGame = new Map<string, { live: number; open: number; disputed: number }>()
  for (const m of (matchesRes.data || []) as any[]) {
    const e = perGame.get(m.game_id) || { live: 0, open: 0, disputed: 0 }
    if (m.status === 'open_challenge') e.open++
    else if (m.status === 'adjudicating') e.disputed++
    else e.live++
    perGame.set(m.game_id, e)
  }

  const games: AdminGameRow[] = ((gamesRes.data || []) as any[]).map((g) => {
    const c = perGame.get(g.id) || { live: 0, open: 0, disputed: 0 }
    return {
      id: g.id,
      slug: g.slug,
      name: (g.name_i18n as Record<string, string>)?.en || g.slug,
      icon: g.icon ?? null,
      status: g.status as GameStatus,
      hiddenForGroups: asGroups(g.hidden_for_groups),
      minStakeSun: Number(g.min_stake_sun) || 0,
      maxStakeSun: Number(g.max_stake_sun) || 0,
      rakeBps: Number(g.rake_bps) || 0,
      sortOrder: Number(g.sort_order) || 0,
      updatedAt: g.updated_at ?? null,
      liveMatches: c.live,
      openChallenges: c.open,
      disputes: c.disputed,
    }
  })

  return {
    settings: parseGamesSettings(settingsRes.data?.value, settingsRes.data?.updated_at ?? null),
    games,
    readiness: {
      networkLabel: network.label,
      networkDbValue: network.dbValue,
      isTestnet: network.isTestnet,
      escrowWallet: escrowRes.data ? { address: escrowRes.data.address, label: escrowRes.data.label ?? null } : null,
      disputes: games.reduce((s, g) => s + g.disputes, 0),
      ledgerProblems: (auditRes.data || []).length,
    },
  }
}

/* ═══════════════════════════════ matches ═══════════════════════════════ */

export interface MatchPlayerView {
  id: string | null
  username: string | null
  displayName: string | null
  avatarUrl: string | null
}

export interface MatchRow {
  id: string
  gameSlug: string
  status: string
  stakeSun: number
  network: string
  playerA: MatchPlayerView
  playerB: MatchPlayerView | null
  winnerId: string | null
  resultKind: string | null
  plyCount: number
  startedAt: string | null
  finishedAt: string | null
  createdAt: string | null
  updatedAt: string | null
  disputedAt: string | null
  disputeReason: string | null
  recoveredAt: string | null
  settledAt: string | null
  disbursedAt: string | null
  rakeSun: number
  payoutSun: number
}

export type MatchFilter = 'live' | 'disputed' | 'open' | 'recent' | 'all'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MATCH_SELECT =
  'id, status, stake_sun, network, player_a, player_b, winner, result_kind, ply_count, ' +
  'started_at, finished_at, created_at, updated_at, disputed_at, dispute_reason, recovered_at, ' +
  'settled_at, disbursed_at, rake_sun, payout_sun, game:games!game_matches_game_id_fkey(slug)'

const oneOf = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null))

/** Hydrate the two player columns in one lookup rather than two joins on the same table. */
async function loadPlayers(ids: (string | null)[]): Promise<Map<string, MatchPlayerView>> {
  const unique = Array.from(new Set(ids.filter(Boolean) as string[]))
  const map = new Map<string, MatchPlayerView>()
  if (unique.length === 0) return map
  const { data } = await createAdminClient()
    .from('users').select('id, username, display_name, avatar_url').in('id', unique)
  for (const u of (data || []) as any[]) {
    map.set(u.id, { id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url })
  }
  return map
}

const toMatchRow = (r: any, players: Map<string, MatchPlayerView>): MatchRow => ({
  id: r.id,
  gameSlug: oneOf<any>(r.game)?.slug ?? '—',
  status: r.status,
  stakeSun: Number(r.stake_sun) || 0,
  network: r.network,
  playerA: players.get(r.player_a) || { id: r.player_a, username: null, displayName: null, avatarUrl: null },
  playerB: r.player_b ? players.get(r.player_b) || { id: r.player_b, username: null, displayName: null, avatarUrl: null } : null,
  winnerId: r.winner ?? null,
  resultKind: r.result_kind ?? null,
  plyCount: Number(r.ply_count) || 0,
  startedAt: r.started_at ?? null,
  finishedAt: r.finished_at ?? null,
  createdAt: r.created_at ?? null,
  updatedAt: r.updated_at ?? null,
  disputedAt: r.disputed_at ?? null,
  disputeReason: r.dispute_reason ?? null,
  recoveredAt: r.recovered_at ?? null,
  settledAt: r.settled_at ?? null,
  disbursedAt: r.disbursed_at ?? null,
  rakeSun: Number(r.rake_sun) || 0,
  payoutSun: Number(r.payout_sun) || 0,
})

export interface MatchesPage {
  rows: MatchRow[]
  total: number
  page: number
  perPage: number
  counts: { live: number; disputed: number; open: number; all: number }
}

/**
 * The live-ops list. Ordered by "most recently touched" for every filter, because the operator's
 * question is always "what is happening / what just happened", never "what is oldest".
 */
export async function listGameMatches(params: {
  filter?: MatchFilter
  search?: string
  page?: number
  perPage?: number
} = {}): Promise<MatchesPage> {
  const db = createAdminClient()
  const { filter = 'live', search = '', page = 1, perPage = 40 } = params

  let q = db.from('game_matches').select(MATCH_SELECT, { count: 'exact' })
  if (filter === 'live') q = q.in('status', LIVE_STATUSES as unknown as string[])
  else if (filter === 'disputed') q = q.eq('status', 'adjudicating')
  else if (filter === 'open') q = q.eq('status', 'open_challenge')
  else if (filter === 'recent') q = q.in('status', ['finished', 'voided', 'cancelled'])

  const s = search.trim()
  // A uuid is the only search that can be right here: usernames live on another table and a partial
  // match across two player columns is a join the operator did not ask for. The match id is what an
  // alert, a support ticket and the audit log all carry.
  //
  // The shape is checked HERE rather than left to Postgres: `id=eq.not-a-uuid` is a 400 from PostgREST,
  // which would reach the page as an exception and blank the whole screen over a typo. An id that is
  // well-formed but unknown is a legitimate "no results".
  if (s) q = UUID_RE.test(s) ? q.eq('id', s) : q.eq('id', '00000000-0000-0000-0000-000000000000')

  const start = (page - 1) * perPage
  const { data, count, error } = await q.order('updated_at', { ascending: false }).range(start, start + perPage - 1)
  if (error) throw new Error(error.message)

  const rows = (data || []) as any[]
  const players = await loadPlayers(rows.flatMap((r) => [r.player_a, r.player_b]))

  // Chip counts: one two-column scan, same shape as the audit log's tally.
  const { data: allStatuses } = await db.from('game_matches').select('status')
  const counts = { live: 0, disputed: 0, open: 0, all: 0 }
  for (const r of (allStatuses || []) as any[]) {
    counts.all++
    if (r.status === 'adjudicating') counts.disputed++
    else if (r.status === 'open_challenge') counts.open++
    else if ((LIVE_STATUSES as readonly string[]).includes(r.status)) counts.live++
  }

  return { rows: rows.map((r) => toMatchRow(r, players)), total: count || 0, page, perPage, counts }
}

export interface MatchMoveRow {
  ply: number
  side: string
  kind: string
  dice: number[] | null
  move: any
  stateHashAfter: string | null
  serverTs: string
}

/**
 * One row of `game_ledger`. The kinds are open on purpose: Tournaments Phase 4 added five more, and a
 * union that had to be edited to display a new one is how a money row silently renders as a blank pill.
 */
export interface MatchLedgerRow {
  id: string
  kind: string
  userId: string | null
  amountSun: number
  releasedAt: string | null
  transactionId: string | null
  note: string | null
  createdAt: string
}

/** What a ledger row is ABOUT: exactly one of a match or a tournament — `game_ledger_one_subject`. */
export interface LedgerSubject {
  matchId: string | null
  tournamentId: string | null
  tournamentTitle: string | null
}

export interface MatchDetail {
  match: MatchRow
  /** The engine's canonical game string, pulled out of `state` so the panel can draw the position. */
  canonical: string | null
  /** Why the position could not be drawn, when it could not. A broken state is a fact, not a blank box. */
  stateProblem: string | null
  settings: { perMoveMs: number; reserveMs: number; rakeBps: number } | null
  clock: any
  moves: MatchMoveRow[]
  ledger: MatchLedgerRow[]
  /** Every ledger figure the panel shows, summed from the rows rather than recomputed from the stake. */
  money: { lockedSun: number; payoutSun: number; rakeSun: number; refundSun: number; heldSun: number; balanced: boolean }
  adjudication: { by: MatchPlayerView | null; at: string | null; note: string | null }
  fairness: { commit: string | null; beaconNetwork: string | null; beaconBlock: number | null; rollIndex: number; revealed: boolean }
}

/** One match, in full: position, transcript, money and verdict history. */
export async function getGameMatch(id: string): Promise<MatchDetail | null> {
  const db = createAdminClient()
  const { data: raw } = await db
    .from('game_matches')
    .select(
      MATCH_SELECT +
      ', state, clock, settings, adjudicated_by, adjudicated_at, adjudication_note, ' +
      'server_seed_commit, beacon_network, beacon_block_number, roll_index, fairness_version, server_seed',
    )
    .eq('id', id)
    .maybeSingle()
  if (!raw) return null
  const r = raw as any

  const [{ data: moveRows }, { data: ledgerRows }] = await Promise.all([
    db.from('game_moves').select('ply, side, kind, dice, move, state_hash_after, server_ts').eq('match_id', id).order('ply'),
    db.from('game_ledger').select('id, kind, user_id, amount_sun, released_at, transaction_id, note, created_at').eq('match_id', id).order('created_at'),
  ])

  const players = await loadPlayers([r.player_a, r.player_b, r.adjudicated_by])

  // The state blob is `{ v, game, dice, played }` (BackgammonMatchState.StateDto). Only `game` is needed
  // to draw the position; a state this code cannot read is REPORTED rather than defaulted, because a
  // blank board that looks like an opening position is how an operator voids the wrong match.
  let canonical: string | null = null
  let stateProblem: string | null = null
  const state = r.state
  if (state && typeof state === 'object' && Object.keys(state).length > 0) {
    const g = (state as Record<string, any>).game
    if (typeof g === 'string' && g.length > 0) canonical = g
    else stateProblem = 'The stored state has no readable position — this match cannot be drawn.'
  }

  const sum = (kind: string) => (ledgerRows || []).filter((l: any) => l.kind === kind).reduce((s: number, l: any) => s + (Number(l.amount_sun) || 0), 0)
  const lockedSun = sum('stake_lock')
  const payoutSun = sum('payout')
  const rakeSun = sum('rake')
  const refundSun = sum('refund')
  const heldSun = (ledgerRows || [])
    .filter((l: any) => l.kind === 'stake_lock' && !l.released_at)
    .reduce((s: number, l: any) => s + (Number(l.amount_sun) || 0), 0)

  const s = r.settings && typeof r.settings === 'object' ? (r.settings as Record<string, any>) : null

  return {
    match: toMatchRow(r, players),
    canonical,
    stateProblem,
    settings: s && s.perMoveMs
      ? { perMoveMs: Number(s.perMoveMs) || 0, reserveMs: Number(s.reserveMs) || 0, rakeBps: Number(s.rakeBps) || 0 }
      : null,
    clock: r.clock && typeof r.clock === 'object' ? r.clock : null,
    moves: ((moveRows || []) as any[]).map((m) => ({
      ply: m.ply, side: m.side, kind: m.kind,
      dice: Array.isArray(m.dice) ? m.dice : null,
      move: m.move, stateHashAfter: m.state_hash_after ?? null, serverTs: m.server_ts,
    })),
    ledger: ((ledgerRows || []) as any[]).map((l) => ({
      id: l.id, kind: l.kind, userId: l.user_id ?? null, amountSun: Number(l.amount_sun) || 0,
      releasedAt: l.released_at ?? null, transactionId: l.transaction_id ?? null,
      note: l.note ?? null, createdAt: l.created_at,
    })),
    money: {
      lockedSun, payoutSun, rakeSun, refundSun, heldSun,
      // The same equality `settle_game_match` asserts before it commits. Shown, not trusted: a match
      // that reaches this screen unbalanced is exactly the one an operator needs to see flagged.
      balanced: lockedSun === payoutSun + rakeSun + refundSun,
    },
    adjudication: {
      by: r.adjudicated_by ? players.get(r.adjudicated_by) ?? null : null,
      at: r.adjudicated_at ?? null,
      note: r.adjudication_note ?? null,
    },
    fairness: {
      commit: r.server_seed_commit ?? null,
      beaconNetwork: r.beacon_network ?? null,
      beaconBlock: r.beacon_block_number != null ? Number(r.beacon_block_number) : null,
      rollIndex: Number(r.roll_index) || 0,
      // Whether the seed has been PUBLISHED, which is a property of the match being over — never a hint
      // that this screen should show it. It does not, and the public verify endpoint is the only reader.
      revealed: !!r.server_seed && !!r.finished_at,
    },
  }
}

/* ═══════════════════════════════ finance ═══════════════════════════════ */

export interface GamesFinance {
  /** Every stake still reserved on a live match — coin a player cannot spend elsewhere. */
  outstandingHoldsSun: number
  outstandingHoldCount: number
  rakeAllTimeSun: number
  rake30dSun: number
  payoutAllTimeSun: number
  refundAllTimeSun: number
  /** Rake earned per day, oldest first — the series the panel charts. */
  rakeSeries: { label: string; value: number }[]
  /** `game_settlement_audit()`: matches whose money does not add up. Empty is healthy. */
  problems: { matchId: string; status: string; stakeSun: number; lockedSun: number; disbursedSun: number; problem: string }[]
  /** `game_tournament_audit()`: tournaments whose money does not add up. Empty is healthy. */
  tournamentProblems: { tournamentId: string; title: string; status: string; collectedSun: number; bookedOutSun: number; unsentSun: number; problem: string }[]
  /** Buy-ins that reached finality, all time. The tournament side of "what came in". */
  tournamentEntriesSun: number
  /** Prizes + host fees booked, all time. */
  tournamentPrizesSun: number
  /** Booked and not yet provably sent — the part of the wallet a sweep must not touch. */
  tournamentUnsentSun: number
  /** Settled but not yet confirmed on-chain — the ~minute between the ledger and the block. */
  settlingCount: number
  escrow: { address: string; label: string | null } | null
  networkLabel: string
  recent: MatchLedgerRow[]
  /** Who each recent ledger row belongs to, so the table can name a person instead of a uuid. */
  users: Record<string, MatchPlayerView>
}

const dayKey = (iso: string) => iso.slice(0, 10)
const dayLabel = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`

export async function getGamesFinance(days = 30): Promise<GamesFinance> {
  const db = createAdminClient()
  const network = await getActiveNetwork()
  const since = new Date(Date.now() - days * 86_400_000)

  const [ledgerRes, escrowRes, auditRes, settlingRes, tournamentAuditRes] = await Promise.all([
    // The whole ledger. It has one row per (match, kind, user) and only staked matches write to it, so
    // it stays small for a long time; when it stops being small this becomes a SQL aggregate.
    db.from('game_ledger').select('id, match_id, kind, user_id, amount_sun, released_at, transaction_id, note, created_at').order('created_at', { ascending: false }),
    // Phase 10: one wallet PER GAME, role `{slug}_wallet`. Backgammon is still the only game with money,
    // so this screen reads its wallet by name; when a second staking game ships this becomes the
    // `game_wallets_on_network()` listing that Finance already uses.
    db.from('platform_wallets').select('address, label').eq('role', 'backgammon_wallet').eq('network', network.dbValue).eq('is_active', true).maybeSingle(),
    db.rpc('game_settlement_audit'),
    db.from('game_matches').select('id', { count: 'exact', head: true }).not('settled_at', 'is', null).is('disbursed_at', null),
    // Tournaments Phase 4. Its own audit rather than a branch of the match one: the invariant is a
    // different equation (Σ entries = Σ prizes + fee + rake + refunds) over a different subject.
    db.rpc('game_tournament_audit'),
  ])

  const rows = (ledgerRes.data || []) as any[]
  const total = (kind: string, from?: Date) =>
    rows.filter((l) => l.kind === kind && (!from || new Date(l.created_at) >= from))
      .reduce((s, l) => s + (Number(l.amount_sun) || 0), 0)

  // A dense series: a day with no rake must render as a zero bar, not vanish and make the chart lie
  // about how long the platform has been earning.
  const buckets = new Map<string, number>()
  for (let i = days - 1; i >= 0; i--) buckets.set(dayKey(new Date(Date.now() - i * 86_400_000).toISOString()), 0)
  for (const l of rows) {
    // Both rakes: it is the same wallet's revenue, and an operator asking "what has backgammon
    // earned" means matches AND tournaments. `game_wallet_accounting()` was changed to agree.
    if (l.kind !== 'rake' && l.kind !== 'tournament_rake') continue
    const k = dayKey(l.created_at)
    if (buckets.has(k)) buckets.set(k, (buckets.get(k) || 0) + (Number(l.amount_sun) || 0))
  }

  const recent = rows.slice(0, 50)
  const users = await loadPlayers(recent.map((l) => l.user_id))

  return {
    outstandingHoldsSun: rows.filter((l) => l.kind === 'stake_lock' && !l.released_at).reduce((s, l) => s + (Number(l.amount_sun) || 0), 0),
    outstandingHoldCount: rows.filter((l) => l.kind === 'stake_lock' && !l.released_at).length,
    rakeAllTimeSun: total('rake') + total('tournament_rake'),
    rake30dSun: total('rake', since) + total('tournament_rake', since),
    payoutAllTimeSun: total('payout'),
    refundAllTimeSun: total('refund') + total('tournament_refund'),
    tournamentEntriesSun: total('tournament_entry'),
    tournamentPrizesSun: total('tournament_prize') + total('tournament_creator_fee'),
    // Owed and not provably sent. Deliberately computed the same way the SWEEP GATE computes it —
    // a row with no transaction at all counts as unsent — so the screen and the guard agree.
    tournamentUnsentSun: rows
      .filter((l) => ['tournament_prize', 'tournament_creator_fee', 'tournament_refund'].includes(l.kind) && !l.transaction_id)
      .reduce((a, l) => a + (Number(l.amount_sun) || 0), 0),
    tournamentProblems: ((tournamentAuditRes.data || []) as any[]).map((p) => ({
      tournamentId: p.tournament_id, title: p.title ?? '', status: p.status ?? '',
      collectedSun: Number(p.collected_sun) || 0, bookedOutSun: Number(p.booked_out_sun) || 0,
      unsentSun: Number(p.unsent_sun) || 0, problem: p.problem ?? '',
    })),
    rakeSeries: Array.from(buckets.entries()).map(([k, v]) => ({ label: dayLabel(k), value: sunToTrx(v) })),
    problems: ((auditRes.data || []) as any[]).map((p) => ({
      matchId: p.match_id, status: p.status, stakeSun: Number(p.stake_sun) || 0,
      lockedSun: Number(p.locked_sun) || 0, disbursedSun: Number(p.disbursed_sun) || 0, problem: p.problem,
    })),
    settlingCount: settlingRes.count || 0,
    escrow: escrowRes.data ? { address: escrowRes.data.address, label: escrowRes.data.label ?? null } : null,
    networkLabel: network.label,
    recent: recent.map((l) => ({
      id: l.id, kind: l.kind, userId: l.user_id ?? null, amountSun: Number(l.amount_sun) || 0,
      releasedAt: l.released_at ?? null, transactionId: l.transaction_id ?? null,
      note: l.note ?? null, createdAt: l.created_at,
    })),
    users: Object.fromEntries(users),
  }
}

/**
 * What each recent ledger row is about, so the finance table can link to it.
 *
 * 🩸 Tournaments Phase 4: every row used to be about a MATCH, and this returned a bare match id. A
 * tournament row has `match_id` NULL, so the old shape rendered it with no subject at all — a money
 * row on an admin screen pointing at nothing. Phase 0 wrote that down as a debt for exactly this
 * reason; it is paid here.
 */
export async function getLedgerSubjects(ids: string[]): Promise<Record<string, LedgerSubject>> {
  if (ids.length === 0) return {}
  const db = createAdminClient()
  const { data } = await db.from('game_ledger').select('id, match_id, tournament_id').in('id', ids)
  const rows = (data || []) as any[]

  const tournamentIds = Array.from(new Set(rows.map((l) => l.tournament_id).filter(Boolean)))
  const titles: Record<string, string> = {}
  if (tournamentIds.length > 0) {
    const { data: ts } = await db.from('game_tournaments').select('id, title').in('id', tournamentIds)
    for (const t of (ts || []) as any[]) titles[t.id] = t.title
  }

  return Object.fromEntries(rows.map((l) => [l.id, {
    matchId: l.match_id ?? null,
    tournamentId: l.tournament_id ?? null,
    tournamentTitle: l.tournament_id ? titles[l.tournament_id] ?? null : null,
  }]))
}

/* ═══════════════════════════════ metrics ═══════════════════════════════ */

export interface GamesMetrics {
  days: number
  matchesSeries: { label: string; value: number }[]
  totals: { matches: number; staked: number; free: number; players: number; avgStakeSun: number; stakedVolumeSun: number }
  /** How matches ended, over the window. The names are `result_kind` verbatim; the UI humanises them. */
  results: { label: string; value: number }[]
  /** Timeouts and abandonments as a share of finished matches — the disconnect health number. */
  timeoutRate: number
  forfeitRate: number
  voidRate: number
  /**
   * The abuse list, computed the same way `game_staked_timeout_count` computes it: STAKED losses on
   * time inside the window. It is a query and not a stored score on purpose — a stored score needs a
   * decay job, and a decay job that stops silently turns a 24h pause into a permanent ban.
   */
  abusers: { user: MatchPlayerView; timeouts: number; overLimit: boolean }[]
  abuseLimit: number
  abuseWindowHours: number
}

export async function getGamesMetrics(days = 30): Promise<GamesMetrics> {
  const db = createAdminClient()
  const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString()

  const [matchRes, settingsRes] = await Promise.all([
    db.from('game_matches')
      .select('id, status, stake_sun, player_a, player_b, winner, result_kind, created_at, finished_at')
      .gte('created_at', sinceIso),
    db.from('platform_settings').select('value').eq('key', 'games_settings').maybeSingle(),
  ])
  const settings = parseGamesSettings(settingsRes.data?.value)
  const rows = (matchRes.data || []) as any[]

  const buckets = new Map<string, number>()
  for (let i = days - 1; i >= 0; i--) buckets.set(dayKey(new Date(Date.now() - i * 86_400_000).toISOString()), 0)
  for (const m of rows) {
    const k = dayKey(m.created_at)
    if (buckets.has(k)) buckets.set(k, (buckets.get(k) || 0) + 1)
  }

  const staked = rows.filter((m) => Number(m.stake_sun) > 0)
  const playerIds = new Set<string>()
  for (const m of rows) { if (m.player_a) playerIds.add(m.player_a); if (m.player_b) playerIds.add(m.player_b) }

  const resultCounts = new Map<string, number>()
  for (const m of rows) {
    if (!m.result_kind) continue
    resultCounts.set(m.result_kind, (resultCounts.get(m.result_kind) || 0) + 1)
  }
  const decided = rows.filter((m) => !!m.result_kind).length || 0
  const share = (kind: string) => (decided > 0 ? ((resultCounts.get(kind) || 0) / decided) * 100 : 0)

  // The abuse window is its own, shorter window — reading it off the metrics range would report a
  // number the enforcement code never sees.
  const abuseSince = new Date(Date.now() - settings.abuseWindowHours * 3_600_000).toISOString()
  const { data: timeoutRows } = await db
    .from('game_matches')
    .select('player_a, player_b, winner, stake_sun, result_kind, finished_at')
    .eq('result_kind', 'timeout')
    .gt('stake_sun', 0)
    .gte('finished_at', abuseSince)

  const timeoutTally = new Map<string, number>()
  for (const m of (timeoutRows || []) as any[]) {
    // The LOSER of a staked match decided on time. Not the winner: being on the right side of someone
    // else's clock is not a strike against you.
    const loser = m.winner === m.player_a ? m.player_b : m.winner === m.player_b ? m.player_a : null
    if (!loser) continue
    timeoutTally.set(loser, (timeoutTally.get(loser) || 0) + 1)
  }
  const abuseUsers = await loadPlayers(Array.from(timeoutTally.keys()))

  return {
    days,
    matchesSeries: Array.from(buckets.entries()).map(([k, v]) => ({ label: dayLabel(k), value: v })),
    totals: {
      matches: rows.length,
      staked: staked.length,
      free: rows.length - staked.length,
      players: playerIds.size,
      avgStakeSun: staked.length ? Math.round(staked.reduce((s, m) => s + (Number(m.stake_sun) || 0), 0) / staked.length) : 0,
      stakedVolumeSun: staked.reduce((s, m) => s + (Number(m.stake_sun) || 0) * 2, 0),
    },
    results: Array.from(resultCounts.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
    timeoutRate: share('timeout'),
    forfeitRate: share('forfeit_abandon'),
    voidRate: share('void'),
    abusers: Array.from(timeoutTally.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([id, timeouts]) => ({
        user: abuseUsers.get(id) || { id, username: null, displayName: null, avatarUrl: null },
        timeouts,
        overLimit: timeouts >= settings.abuseTimeoutLimit,
      })),
    abuseLimit: settings.abuseTimeoutLimit,
    abuseWindowHours: settings.abuseWindowHours,
  }
}

/* ═══════════════════════════════ tournaments — Tournaments Phase 7 ═══════════════════════════════
 *
 * Until Phase 7 there was no admin view of a tournament at all: the finance page linked a tournament
 * ledger row to the PLAYER-FACING page, which is the same page the field sees and shows nothing an
 * operator needs — no ledger, no audit verdict, no fair-play signal, and nothing whatsoever while the
 * surface switch is off. This is the sibling of `getGameMatch`, and it keeps that file's posture:
 * READ-ONLY by construction. Nothing here writes. The two things an admin can do to a tournament
 * match are the verdicts on the MATCH inspector, which go through the settlement functions.
 */

export interface TournamentListRow {
  id: string
  title: string
  status: string
  type: string
  network: string
  capacity: number
  minPlayers: number
  bracketSize: number | null
  buyInSun: number
  prizePoolSun: number
  entriesConfirmed: number
  creator: MatchPlayerView | null
  registrationClosesAt: string | null
  createdAt: string
  finishedAt: string | null
}

/** Every tournament, newest first. Small by nature — this is an events list, not a matches feed. */
export async function listGameTournaments(limit = 100): Promise<TournamentListRow[]> {
  const db = createAdminClient()
  const { data } = await db
    .from('game_tournaments')
    .select('id, title, status, tournament_type, network, capacity, min_players, bracket_size, ' +
            'buy_in_sun, prize_pool_sun, creator_id, registration_closes_at, created_at, finished_at')
    .order('created_at', { ascending: false })
    .limit(limit)

  const rows = (data || []) as any[]
  if (rows.length === 0) return []

  // Confirmed entries counted from the rows, never read off `prize_pool_sun` — that column is an
  // ADVERTISED figure and the field it implies can be wrong by design.
  const { data: entries } = await db
    .from('game_tournament_entries')
    .select('tournament_id, status')
    .in('tournament_id', rows.map((r) => r.id))

  const confirmed: Record<string, number> = {}
  for (const e of (entries || []) as any[]) {
    if (e.status === 'confirmed') confirmed[e.tournament_id] = (confirmed[e.tournament_id] || 0) + 1
  }

  const players = await loadPlayers(rows.map((r) => r.creator_id))

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    type: r.tournament_type,
    network: r.network,
    capacity: Number(r.capacity) || 0,
    minPlayers: Number(r.min_players) || 0,
    bracketSize: r.bracket_size != null ? Number(r.bracket_size) : null,
    buyInSun: Number(r.buy_in_sun) || 0,
    prizePoolSun: Number(r.prize_pool_sun) || 0,
    entriesConfirmed: confirmed[r.id] || 0,
    creator: players.get(r.creator_id) ?? null,
    registrationClosesAt: r.registration_closes_at ?? null,
    createdAt: r.created_at,
    finishedAt: r.finished_at ?? null,
  }))
}

export interface TournamentEntryRow {
  user: MatchPlayerView
  status: string
  seed: number | null
  placement: number | null
  eliminatedInRound: number | null
  buyInSun: number
  prizeSun: number
  confirmedAt: string | null
}

export interface TournamentNodeRow {
  round: number
  slot: number
  status: string
  matchId: string | null
  playerA: MatchPlayerView | null
  playerB: MatchPlayerView | null
  winner: string | null
  matchTo: number
  walkoverReason: string | null
  scheduledAt: string | null
  windowEndsAt: string | null
  finishedAt: string | null
}

/**
 * One pair of entrants that share a login IP or a real device — and whether the draw put them
 * against each other. Tournaments Phase 7.
 *
 * 🎯 `met` is the column that matters. Two accounts on one IP who never played each other are
 * housemates; two who met, and especially two whose node resolved by WALKOVER, is the shape of a
 * dump. See `admin_tournament_fair_play` — the reasoning lives in that migration's header.
 */
export interface TournamentFairPlayPair {
  userA: string
  userB: string
  usernameA: string
  usernameB: string
  seedA: number | null
  seedB: number | null
  sharedIps: string[]
  sharedAgents: number
  met: boolean
  metRound: number | null
  metStatus: string | null
  metWinner: string | null
  metMatchId: string | null
}

export interface TournamentDetail {
  tournament: TournamentListRow
  description: string | null
  cancelReason: string | null
  speed: string | null
  cubeEnabled: boolean
  rakeBps: number
  creatorFeeBps: number
  roundWindowHours: number | null
  prizeSplit: { place: number; bps: number }[]
  matchLengths: Record<string, number>
  drawnAt: string | null
  /** The published commitment, so an operator can reconcile it against the public verifier. */
  fairness: {
    commitment: string | null
    entriesHash: string | null
    beaconNetwork: string | null
    beaconBlockHeight: number | null
    beaconBlockHash: string | null
    /** Whether the seed has been revealed — never the seed itself. This screen is not the verifier. */
    seedRevealed: boolean
  }
  entries: TournamentEntryRow[]
  nodes: TournamentNodeRow[]
  ledger: MatchLedgerRow[]
  /**
   * The same equation `settle_game_tournament` asserts before it commits, recomputed here from the
   * rows. 🩸 Shown as an invariant and NOT as a verdict: Phase 4 proved that a tournament can balance
   * perfectly while a quarter of the pool goes to the wrong person, so the per-recipient table beside
   * it is the thing an operator actually has to read.
   */
  money: {
    entriesSun: number
    prizesSun: number
    creatorFeeSun: number
    rakeSun: number
    refundsSun: number
    unsentSun: number
    balanced: boolean
  }
  fairPlay: TournamentFairPlayPair[]
  /** Why the fair-play report is missing, when it is. An empty table and a failed read are different facts. */
  fairPlayProblem: string | null
}

/** One tournament, in full: the field, the tree, the money and the fair-play signals. */
export async function getGameTournament(id: string): Promise<TournamentDetail | null> {
  const db = createAdminClient()
  const { data: raw } = await db
    .from('game_tournaments')
    .select('id, title, description, status, tournament_type, network, capacity, min_players, ' +
            'bracket_size, buy_in_sun, prize_pool_sun, prize_split, creator_fee_bps, rake_bps, ' +
            'match_lengths, cube_enabled, speed, round_window_hours, creator_id, cancel_reason, ' +
            'registration_closes_at, created_at, finished_at, drawn_at, draw_commitment, ' +
            'entries_hash, beacon_network, beacon_block_height, beacon_block_hash, server_seed')
    .eq('id', id)
    .maybeSingle()
  if (!raw) return null
  const r = raw as any

  const [{ data: entryRows }, { data: nodeRows }, { data: ledgerRows }] = await Promise.all([
    db.from('game_tournament_entries')
      .select('user_id, status, seed, placement, eliminated_in_round, buy_in_sun, prize_sun, confirmed_at')
      .eq('tournament_id', id).order('seed', { nullsFirst: false }),
    db.from('game_tournament_matches')
      .select('round, slot, status, match_id, player_a, player_b, winner, match_to, walkover_reason, ' +
              'scheduled_at, window_ends_at, finished_at')
      .eq('tournament_id', id).order('round').order('slot'),
    db.from('game_ledger')
      .select('id, kind, user_id, amount_sun, released_at, transaction_id, note, created_at')
      .eq('tournament_id', id).order('created_at'),
  ])

  const players = await loadPlayers([
    r.creator_id,
    ...((entryRows || []) as any[]).map((e) => e.user_id),
    ...((nodeRows || []) as any[]).flatMap((n) => [n.player_a, n.player_b]),
  ])

  const sum = (kind: string) => ((ledgerRows || []) as any[])
    .filter((l) => l.kind === kind)
    .reduce((s, l) => s + (Number(l.amount_sun) || 0), 0)

  const entriesSun = sum('tournament_entry')
  const prizesSun = sum('tournament_prize')
  const creatorFeeSun = sum('tournament_creator_fee')
  const rakeSun = sum('tournament_rake')
  const refundsSun = sum('tournament_refund')

  // 🔒 The fair-play read gets its own try/catch and its own failure message. It reaches into
  // `auth.sessions` through a service-role RPC, and an admin screen that silently rendered an empty
  // table when that call failed would be reporting "no signals" when it means "did not look".
  let fairPlay: TournamentFairPlayPair[] = []
  let fairPlayProblem: string | null = null
  try {
    const { data: fp, error } = await db.rpc('admin_tournament_fair_play', { p_tournament: id })
    if (error) fairPlayProblem = error.message
    else fairPlay = ((fp || []) as any[]).map((p) => ({
      userA: p.user_a, userB: p.user_b,
      usernameA: p.username_a, usernameB: p.username_b,
      seedA: p.seed_a != null ? Number(p.seed_a) : null,
      seedB: p.seed_b != null ? Number(p.seed_b) : null,
      sharedIps: Array.isArray(p.shared_ips) ? p.shared_ips : [],
      sharedAgents: Number(p.shared_agents) || 0,
      met: !!p.met,
      metRound: p.met_round != null ? Number(p.met_round) : null,
      metStatus: p.met_status ?? null,
      metWinner: p.met_winner ?? null,
      metMatchId: p.met_match_id ?? null,
    }))
  } catch (e) {
    fairPlayProblem = e instanceof Error ? e.message : 'The fair-play report could not be read.'
  }

  const confirmedCount = ((entryRows || []) as any[]).filter((e) => e.status === 'confirmed').length

  return {
    tournament: {
      id: r.id, title: r.title, status: r.status, type: r.tournament_type, network: r.network,
      capacity: Number(r.capacity) || 0, minPlayers: Number(r.min_players) || 0,
      bracketSize: r.bracket_size != null ? Number(r.bracket_size) : null,
      buyInSun: Number(r.buy_in_sun) || 0, prizePoolSun: Number(r.prize_pool_sun) || 0,
      entriesConfirmed: confirmedCount,
      creator: players.get(r.creator_id) ?? null,
      registrationClosesAt: r.registration_closes_at ?? null,
      createdAt: r.created_at, finishedAt: r.finished_at ?? null,
    },
    description: r.description ?? null,
    cancelReason: r.cancel_reason ?? null,
    speed: r.speed ?? null,
    cubeEnabled: !!r.cube_enabled,
    rakeBps: Number(r.rake_bps) || 0,
    creatorFeeBps: Number(r.creator_fee_bps) || 0,
    roundWindowHours: r.round_window_hours != null ? Number(r.round_window_hours) : null,
    prizeSplit: Array.isArray(r.prize_split)
      ? (r.prize_split as any[]).map((s) => ({ place: Number(s.place) || 0, bps: Number(s.bps) || 0 }))
      : [],
    matchLengths: r.match_lengths && typeof r.match_lengths === 'object' ? r.match_lengths : {},
    drawnAt: r.drawn_at ?? null,
    fairness: {
      commitment: r.draw_commitment ?? null,
      entriesHash: r.entries_hash ?? null,
      beaconNetwork: r.beacon_network ?? null,
      beaconBlockHeight: r.beacon_block_height != null ? Number(r.beacon_block_height) : null,
      beaconBlockHash: r.beacon_block_hash ?? null,
      seedRevealed: !!r.server_seed,
    },
    entries: ((entryRows || []) as any[]).map((e) => ({
      user: players.get(e.user_id) || { id: e.user_id, username: null, displayName: null, avatarUrl: null },
      status: e.status,
      seed: e.seed != null ? Number(e.seed) : null,
      placement: e.placement != null ? Number(e.placement) : null,
      eliminatedInRound: e.eliminated_in_round != null ? Number(e.eliminated_in_round) : null,
      buyInSun: Number(e.buy_in_sun) || 0,
      prizeSun: Number(e.prize_sun) || 0,
      confirmedAt: e.confirmed_at ?? null,
    })),
    nodes: ((nodeRows || []) as any[]).map((n) => ({
      round: Number(n.round) || 0,
      slot: Number(n.slot) || 0,
      status: n.status,
      matchId: n.match_id ?? null,
      playerA: n.player_a ? players.get(n.player_a) ?? null : null,
      playerB: n.player_b ? players.get(n.player_b) ?? null : null,
      winner: n.winner ?? null,
      matchTo: Number(n.match_to) || 1,
      walkoverReason: n.walkover_reason ?? null,
      scheduledAt: n.scheduled_at ?? null,
      windowEndsAt: n.window_ends_at ?? null,
      finishedAt: n.finished_at ?? null,
    })),
    ledger: ((ledgerRows || []) as any[]).map((l) => ({
      id: l.id, kind: l.kind, userId: l.user_id ?? null, amountSun: Number(l.amount_sun) || 0,
      releasedAt: l.released_at ?? null, transactionId: l.transaction_id ?? null,
      note: l.note ?? null, createdAt: l.created_at,
    })),
    money: {
      entriesSun, prizesSun, creatorFeeSun, rakeSun, refundsSun,
      unsentSun: ((ledgerRows || []) as any[])
        .filter((l) => ['tournament_prize', 'tournament_creator_fee', 'tournament_refund'].includes(l.kind) && !l.transaction_id)
        .reduce((s, l) => s + (Number(l.amount_sun) || 0), 0),
      balanced: entriesSun === prizesSun + creatorFeeSun + rakeSun + refundsSun,
    },
    fairPlay,
    fairPlayProblem,
  }
}
