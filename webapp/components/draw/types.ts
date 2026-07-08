/**
 * Live Glass Draw — shared client types + event parsing.
 *
 * The wire shapes come straight from the backend:
 *   GET /api/v1/lottery/:id/draw   → DrawStateResponse (bootstrap)
 *   Realtime INSERT on public.lottery_draw_events → one DrawEventRow at a time
 *
 * Event payloads (backend DrawShowService.BuildTimeline):
 *   show_start    { winner_count }
 *   place_start   { place, digit_width, spin_seconds }
 *   place_result  { place, winning_number, total_weight, digit_width,
 *                   winner{ user_id, display_name, username, avatar_url, ticket_code, weight },
 *                   prize_amount, prize_percent }
 *   show_complete { winner_count }
 */

export type DrawEventType = 'show_start' | 'place_start' | 'place_result' | 'show_complete'

export interface DrawEventRow {
  seq: number
  type: string
  payload: unknown
  created_at?: string | null
}

export interface DrawBeacon {
  network: string | null // chains.code, e.g. 'tron_nile'
  block_height: number | null
  block_hash: string | null
}

export interface DrawStateResponse {
  status: string // active | sealed | drawing | completed | cancelled
  draw_scheduled_at: string | null
  sealed_at: string | null
  drawn_at: string | null
  winner_count: number
  commitment: string | null
  participants_hash: string | null
  beacon: DrawBeacon
  server_seed: string | null // null until completed
  master_seed: string | null // null until completed
  events: DrawEventRow[]
}

export interface DrawWinner {
  userId: string | null
  displayName: string | null
  username: string | null
  avatarUrl: string | null
  ticketCode: string | null
  weight: string
}

/** A fully-resolved place (a place_result was emitted). */
export interface RevealedPlace {
  place: number
  digitWidth: number
  winningNumber: string // zero-padded to digitWidth
  totalWeight: string
  winner: DrawWinner
  prizeAmount: number // native smallest unit (e.g. sun)
  prizePercent: number
}

export type DrawPhase = 'countdown' | 'live' | 'complete'

export interface DrawFair {
  commitment: string | null
  participantsHash: string | null
  beacon: DrawBeacon
  serverSeed: string | null
  masterSeed: string | null
}

/** Everything the presenter (<DrawStage>) needs — a pure projection of the raw state. */
export interface DrawViewModel {
  /** true when there is a live-draw show to render (sealed/drawing, or a completed draw that
   *  actually ran the new engine). false → an old completed draw with no commitment/events. */
  hasShow: boolean
  phase: DrawPhase
  drawScheduledAt: string | null
  winnerCount: number
  /** the place whose reels are currently spinning (a place_start with no place_result yet). */
  spinning: { place: number; digitWidth: number } | null
  /** all resolved places, sorted by place ascending (grand prize / place 1 first). */
  revealed: RevealedPlace[]
  fair: DrawFair
}

// ── payload parsing (defensive: Realtime can deliver jsonb as an object OR a string) ──────────

function asObject(payload: unknown): Record<string, unknown> {
  if (typeof payload === 'string') {
    try {
      return JSON.parse(payload) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return (payload ?? {}) as Record<string, unknown>
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : fallback
}

function str(v: unknown): string {
  return v == null ? '' : String(v)
}

export interface PlaceStartPayload {
  place: number
  digitWidth: number
  spinSeconds: number
}

export function parsePlaceStart(payload: unknown): PlaceStartPayload {
  const p = asObject(payload)
  return {
    place: num(p.place),
    digitWidth: Math.max(1, num(p.digit_width, 1)),
    spinSeconds: Math.max(1, num(p.spin_seconds, 6)),
  }
}

export function parsePlaceResult(payload: unknown): RevealedPlace {
  const p = asObject(payload)
  const digitWidth = Math.max(1, num(p.digit_width, 1))
  const w = asObject(p.winner)
  return {
    place: num(p.place),
    digitWidth,
    winningNumber: str(p.winning_number).padStart(digitWidth, '0'),
    totalWeight: str(p.total_weight) || '0',
    winner: {
      userId: (w.user_id as string | null) ?? null,
      displayName: (w.display_name as string | null) ?? null,
      username: (w.username as string | null) ?? null,
      avatarUrl: (w.avatar_url as string | null) ?? null,
      ticketCode: (w.ticket_code as string | null) ?? null,
      weight: str(w.weight) || '0',
    },
    prizeAmount: num(p.prize_amount),
    prizePercent: num(p.prize_percent),
  }
}

/** winner.weight / totalWeight as a percentage (BigInt-exact, so huge weighted lines never overflow). */
export function weightSharePercent(weight: string, totalWeight: string): number {
  try {
    const w = BigInt(weight || '0')
    const t = BigInt(totalWeight || '0')
    if (t === BigInt(0)) return 0
    return Number((w * BigInt(10000)) / t) / 100
  } catch {
    return 0
  }
}
