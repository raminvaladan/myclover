/**
 * MY CLOVER — the match socket (Games Phase 3).
 *
 * A thin, typed wrapper over the SignalR connection to `GameHub`. It knows how to authenticate, how to
 * reconnect, and what a snapshot looks like; it knows nothing about backgammon. Chess reuses it as-is.
 *
 * ── Why the official client and not a hand-rolled WebSocket ──────────────────────────────────────
 * Phase 2 concluded that a motion library would only HOST animations we were going to author anyway,
 * and refused it. This is the opposite case, and the difference is worth stating because the two look
 * alike from the dependency count. A realtime client authors nothing: it implements the exact wire
 * protocol the ASP.NET hub speaks — handshake, invocation framing, keep-alive, transport negotiation,
 * reconnect backoff. Writing that by hand means owning a protocol we do not define, versioned against a
 * server we do not control, on a surface that will carry staked matches from Phase 5. And the fallback
 * alone earns it: the proxy in front of this API is not yet configured to pass WebSocket Upgrade
 * headers, so a raw socket would simply fail there, where negotiation quietly drops to SSE and the game
 * still works.
 *
 * ── The token in the URL ─────────────────────────────────────────────────────────────────────────
 * A browser cannot put an Authorization header on a WebSocket handshake, so `accessTokenFactory`'s
 * value ends up in the query string, and nginx logs query strings. Sending the Supabase JWT there would
 * write a one-hour full-account credential into a plaintext log on every connection. So this fetches a
 * short-lived HUB TICKET instead — see `HubTicketStore` on the API for the reasoning; the real token
 * never leaves the Authorization header.
 */

import * as signalR from '@microsoft/signalr'
import { createClient } from '@/lib/supabase/client'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/** Mirrors `Clover.Api.Services.MatchSnapshot`. One payload, both seats — backgammon hides nothing. */
export interface MatchSnapshot {
  matchId: string
  gameSlug: string
  status: 'open_challenge' | 'matched' | 'in_progress' | 'finished' | 'cancelled' | 'staking' | 'adjudicating' | 'voided'
  stakeSun: number
  /**
   * Who an open challenge is FOR (Games Phase 9). `public` = anyone may take it, `link` = only someone
   * holding the match id, `direct` = only `invited`. Meaningless once the match is claimed, and the
   * three are not derivable from `status`, which says `open_challenge` for all of them.
   */
  visibility: 'public' | 'link' | 'direct'
  playerA: MatchPlayer | null
  playerB: MatchPlayer | null
  /** The player a `direct` challenge names, so a waiting table can say who it is waiting for. */
  invited: MatchPlayer | null
  /** The position in the engine's canonical form — parsed with the same parser the verifier uses. */
  board: string
  turn: 'a' | 'b' | null
  ply: number
  /**
   * The GAME on the board is over. In a match to N this is not the same as the match being over —
   * between games it is false, because the next game is dealt in the same transaction that ended the
   * last one. See `matchOver`.
   */
  over: boolean
  winner: 'a' | 'b' | null
  resultKind: string | null
  /** Points that win the MATCH. 1 = a single game, which is every match created before match play. */
  matchTo: number
  scoreA: number
  scoreB: number
  /** Which game inside the match is on the board, 0-based. */
  gameIndex: number
  /** The MATCH is decided. Distinct from `over`, which is about one game. */
  matchOver: boolean
  /** The doubling cube (Phase 8). Null on a match played without one — which is every match today. */
  cube: MatchCube | null
  /**
   * The game that JUST ended, on the message that announces it and on no other (Phase 8).
   *
   * Sent because it cannot be worked out here: by the time this arrives the next game has been dealt,
   * so `over`/`winner`/`resultKind` describe the new game. The table used to infer the result from the
   * change in the score — 1 normal, 2 gammon, 3 backgammon — which stopped being exact the moment a
   * cube could multiply points. `resultKind` here is the server's word for what actually happened.
   */
  lastGame: FinishedGame | null
  dice: [number, number] | null
  diceSpent: number[]
  played: MatchMove[]
  canRoll: boolean
  /** What the side on roll may do next. Computed by the engine; the client only filters it. */
  legalMoves: MatchMove[]
  clock: MatchClockView | null
  /** Where the dice come from. Null until the match is dealt. */
  fairness: MatchFairness | null
  /** Where the money is. Null on free play — which is every match until a game is set `live`. */
  stake: MatchStake | null
  presence: { a: boolean; b: boolean }
  problem: string | null
}

/**
 * The doubling cube (match play, Phase 8). Mirrors `Clover.Api.Services.CubeView`.
 *
 * ⚠️ The cube multiplies POINTS, never money. `stake` is untouched by everything here: the pot is flat,
 * held once and settled once at the end of the match, so a cube at 64 moves exactly the coin a cube at
 * 1 does. Any copy rendered near this should say so rather than leave a player to wonder.
 *
 * `canDoubleA`/`canDoubleB` and `veto` come from the engine. The client renders that answer and never
 * recomputes legality — a browser that decided when a double was allowed is a browser that can be
 * edited into deciding differently.
 */
export interface MatchCube {
  /** What the game in flight is worth: 1, 2, 4, 8, 16, 32 or 64. */
  value: number
  /** Who may turn it next; null = centred, either may. */
  owner: 'a' | 'b' | null
  /** A double awaiting an answer, by the side that offered it. */
  offer: 'a' | 'b' | null
  /** Whose decision it is. While this is set, THEIR clock is the one running. */
  answerer: 'a' | 'b' | null
  /** What the game becomes worth if the pending offer is taken. */
  offeredValue: number
  canDoubleA: boolean
  canDoubleB: boolean
  /** Why not — `crawfordGame`, `notOnRoll`, `alreadyRolled`, … Empty when a double is available. */
  veto: string
  /** The game on the board is the Crawford game, played without the cube. */
  crawford: boolean
}

/** A game that just finished inside a match. Mirrors `Clover.Api.Services.FinishedGameView`. */
export interface FinishedGame {
  gameIndex: number
  winner: 'a' | 'b'
  /** normal | gammon | backgammon | resign | drop — the KIND, not something derived from the points. */
  resultKind: string
  cube: number
  points: number
  scoreA: number
  scoreB: number
}

/**
 * The money on a match (Games Phase 5). Mirrors `Clover.Api.Services.StakeView`.
 *
 * `payoutSun` is what the WINNER ends up with in total — both stakes minus the rake. Only part of it
 * ever moves on-chain, because half of it is the winner's own stake, which never left their wallet.
 *
 * `held` says the stake is still reserved; `paid` is the stronger claim and is only true once the chain
 * has confirmed the transfer. The gap between `settled` and `paid` is the ~minute the chain takes, and
 * the UI says so rather than pretending the money is already there.
 */
export interface MatchStake {
  stakeSun: number
  potSun: number
  rakeBps: number
  rakeSun: number
  payoutSun: number
  held: boolean
  settled: boolean
  paid: boolean
}

/**
 * The published dice commitment. Everything here except `serverSeed` is visible from the first roll —
 * that is what a commitment IS. `serverSeed` arrives only once the match is over; while it is being
 * played, holding it would let either player compute every roll still to come.
 */
export interface MatchFairness {
  version: number | null
  commit: string | null
  clientSeedA: string | null
  clientSeedB: string | null
  beaconNetwork: string | null
  beaconBlockNumber: number | null
  beaconBlockHash: string | null
  rollIndex: number
  serverSeed: string | null
}

export interface MatchPlayer {
  id: string
  username: string | null
  displayName: string | null
  avatarUrl: string | null
}

/** In the MOVER's own numbering: 25 = the bar, 0 = borne off. */
export interface MatchMove {
  from: number
  to: number
  die: number
  hit: boolean
}

export interface MatchClockView {
  perMoveMs: number
  perMoveRemainingMs: number
  reserveMsA: number
  reserveMsB: number
  turnStartedAt: string
  serverNow: string
  /**
   * Milliseconds of reconnection floor still protecting the side on roll, or 0 (Games Phase 6).
   *
   * The floor is spent once per match, when a player's socket drops while it is their turn and their
   * reserve is nearly gone. The clock does not stop — the deadline is simply pushed out — so the UI
   * says why, because a clock that appears to have frozen for no reason is worse than one that hasn't.
   */
  graceRemainingMs: number
}

export type ConnectionPhase = 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'superseded'

export interface GameConnectionHandlers {
  onState: (snapshot: MatchSnapshot) => void
  onPhase: (phase: ConnectionPhase) => void
  onError: (message: string) => void
}

/**
 * The Supabase access token for the current session. Every call here goes through it, so a session that
 * refreshed while the tab was asleep is picked up on the next request rather than 401-ing forever.
 */
async function accessToken(): Promise<string> {
  const { data: { session } } = await createClient().auth.getSession()
  if (!session?.access_token) throw new Error('Not signed in.')
  return session.access_token
}

async function post<T>(path: string, body?: unknown): Promise<T | null> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 204) return null
  const text = await res.text()
  if (!res.ok) throw new Error(errorMessage(text, res.status))
  return text ? (JSON.parse(text) as T) : null
}

async function get<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${await accessToken()}` },
  })
  if (res.status === 204) return null
  const text = await res.text()
  if (!res.ok) throw new Error(errorMessage(text, res.status))
  return text ? (JSON.parse(text) as T) : null
}

/** The API's error body is `{ statusCode, message, error }` — surface `message`, never the raw JSON. */
function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body)
    const message = parsed?.message
    if (Array.isArray(message)) return message.join(' ')
    if (typeof message === 'string') return message
  } catch {
    /* not JSON — fall through */
  }
  return `Request failed (${status}).`
}

/* ───────────────────────── REST: everything before the socket ───────────────────────── */

export const matchApi = {
  /**
   * Resume, join or open — the server decides which, and says so in `status`.
   *
   * `clientSeed` is this player's own contribution to every die they will see. Optional: omitting it
   * gets a random one rather than none, so a player who does not care is never worse off than one who
   * does — the point is that the bytes were not chosen FOR them by whoever runs the platform.
   */
  quick: (slug: string, stakeSun = 0, clientSeed?: string) =>
    post<MatchSnapshot>('/api/v1/games/matches/quick', { slug, stakeSun, clientSeed: clientSeed || null }),
  /** The match this player is already in, or null. */
  active: (slug: string) =>
    get<MatchSnapshot>(`/api/v1/games/matches/active?slug=${encodeURIComponent(slug)}`),
  cancel: (matchId: string) => post<MatchSnapshot>(`/api/v1/games/matches/${matchId}/cancel`),
  /**
   * The registry entry for one game: whether it takes stakes, within what bounds, at what rake.
   *
   * The play page uses it to decide whether to OFFER a stake at all. That is a render decision and only
   * a render decision — the server re-checks the same rule, the same bounds and both players' balances
   * before a single sun is held, so a client that lied here would get a 400.
   *
   * Note it reads the DERIVED `staking` flag rather than testing `status === 'live'`: what a status
   * means is the registry's business, and re-implementing it here is how a fifth status would silently
   * open staking one day.
   */
  game: (slug: string) => get<GameRegistryEntry>(`/api/v1/games/${encodeURIComponent(slug)}`),

  /* ── Games Phase 9: challenges with a name on them, and the record of what was played ── */

  /**
   * The challenges this player may act on: public ones from other people, ones addressed to them, and
   * their own. Deliberately NOT the same thing as the public landing page's lobby, which is counts only
   * and names nobody — this one is authenticated and names the challenger, because "play @someone" and
   * "rematch" cannot mean anything otherwise.
   */
  challenges: (slug: string) =>
    get<LobbyView>(`/api/v1/games/matches/lobby?slug=${encodeURIComponent(slug)}`),

  /**
   * Post a challenge that is not for whoever arrives first. `link` hands back a match whose id is the
   * invitation; `direct` names one player. Unlike `quick`, this refuses when the player is already at a
   * table rather than resuming — asking to challenge someone and being handed an unrelated game in
   * progress is not an answer to the question.
   *
   * ⚠️ `speed` is a preset NAME — one of `SpeedPreset.name` — and never a number. The server resolves it
   * against its own allow-list and refuses anything else; sending milliseconds from here would be this
   * browser setting a term of a staked match, since the clock is what decides a timeout. It is also the
   * only entry point that takes one: `quick` posts a public challenge that a stranger claims, and two
   * strangers cannot have agreed a clock.
   */
  challenge: (
    slug: string,
    stakeSun: number,
    visibility: 'link' | 'direct',
    invitedUsername?: string,
    clientSeed?: string,
    speed?: string,
    matchTo?: number,
  ) =>
    post<MatchSnapshot>('/api/v1/games/matches/challenge', {
      slug,
      stakeSun,
      visibility,
      invitedUsername: invitedUsername || null,
      clientSeed: clientSeed || null,
      speed: speed || null,
      // Match play. Sent as a NUMBER, and the server resolves it against its own allow-list exactly as
      // it does the speed name — an unoffered length is refused, never rounded to the nearest one. Null
      // means a single game, which is what every client sent before this existed.
      matchTo: matchTo && matchTo > 1 ? matchTo : null,
    }),

  /** Take one named challenge — the lobby's join button, a shared link, an accepted rematch. */
  join: (matchId: string, clientSeed?: string) =>
    post<MatchSnapshot>(`/api/v1/games/matches/${matchId}/join`, { clientSeed: clientSeed || null }),

  history: (slug: string, limit = 20, offset = 0) =>
    get<HistoryView>(
      `/api/v1/games/matches/history?slug=${encodeURIComponent(slug)}&limit=${limit}&offset=${offset}`,
    ),

  stats: (slug: string) =>
    get<PlayerStats>(`/api/v1/games/matches/stats?slug=${encodeURIComponent(slug)}`),

  /**
   * USD per native coin, for the "≈ $3.32" under a stake.
   *
   * ⚠️ **A hint, never an input.** A game's stake is denominated in TRX and settled in sun; this number
   * exists so a player typing an amount knows roughly what they are risking. It is deliberately allowed
   * to be null — the endpoint answers 200 with `usdPerNative: null` when the oracle is momentarily
   * unavailable, because a missing hint should cost a player nothing, and every path that genuinely
   * depends on a price still fails closed on its own.
   */
  rate: async (symbol = 'TRX'): Promise<number | null> => {
    const r = await get<{ usdPerNative: number | null }>(
      `/api/v1/games/rate?symbol=${encodeURIComponent(symbol)}`)
    return r?.usdPerNative ?? null
  },
}

/* ───────────────────────── Phase 9 payloads ───────────────────────── */

/**
 * One waiting challenge, as the authenticated lobby reports it.
 *
 * The challenger is named by username / display name / avatar — all three are already public at
 * `/u/[username]`. What is absent is their user id, which appears on no other public surface. See
 * `GameMatchService.ListChallengesJsonAsync` for the full argument about what a lobby may reveal.
 */
export interface LobbyChallenge {
  matchId: string
  stakeSun: number
  visibility: 'public' | 'link' | 'direct'
  /**
   * Points that win the match — 1 is the single game this platform played before match play existed.
   *
   * It belongs on a lobby row because it is a TERM of the offer, and on a staked challenge the biggest
   * one after the stake itself: taking a fifteen-pointer holds your coin for as long as it runs.
   */
  matchTo: number
  /** This is my own challenge — the page shows a share link and a withdraw button instead of "join". */
  mine: boolean
  /** Somebody named me in it. */
  forMe: boolean
  createdAt: string
  challenger: { username: string | null; displayName: string | null; avatarUrl: string | null }
}

export interface LobbyView {
  slug: string
  challenges: LobbyChallenge[]
}

/** One row of a player's own history. `netSun` is what the match did to their balance. */
export interface HistoryMatch {
  matchId: string
  status: MatchSnapshot['status']
  resultKind: string | null
  stakeSun: number
  payoutSun: number
  rakeSun: number
  plyCount: number
  network: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  /** null = no result stands (voided, cancelled, being adjudicated) — not the same as a loss. */
  won: boolean | null
  netSun: number
  /** The public verify page will serve this match. Mirrors the API's own gate, not a guess. */
  verifiable: boolean
  opponent: { username: string | null; displayName: string | null; avatarUrl: string | null } | null
}

export interface HistoryView {
  slug: string
  total: number
  matches: HistoryMatch[]
}

/** Derived on every read, never stored — see `GameMatchService.GetStatsJsonAsync`. */
export interface PlayerStats {
  slug: string
  played: number
  won: number
  lost: number
  voided: number
  stakedPlayed: number
  stakedWon: number
  wageredSun: number
  netSun: number
  lastPlayedAt: string | null
}

/**
 * One clock a player may choose when they create a challenge. Lobby redesign Phase 4.
 *
 * `name` is the token the server resolves — it is what gets sent back on `challenge`, and the only
 * thing that may be. The two numbers are for DISPLAY: they come from the server so the lobby states the
 * clock that will actually be played rather than a copy of it, which matters because the clock decides
 * when a staked match times out.
 */
export interface SpeedPreset {
  name: string
  per_move_seconds: number
  reserve_seconds: number
}

/** The subset of the registry payload the table needs. Full shape: `lib/games/registry.ts`. */
export interface GameRegistryEntry {
  slug: string
  status: 'hidden' | 'coming_soon' | 'free_only' | 'live'
  /** Derived server-side: this game takes stakes. */
  staking: boolean
  min_stake_sun: number
  max_stake_sun: number
  rake_bps: number
  /** Fastest first, `standard` always present. Absent on an API that predates Phase 4. */
  speed_presets?: SpeedPreset[]
  /**
   * Match lengths on offer, ascending, `1` always present. Absent on an API that predates match play —
   * which reads as "a single game", the only length that existed then.
   *
   * Like the speeds, this is the server projecting the same allow-list it resolves against, so the
   * lobby cannot offer a length the server would refuse.
   */
  match_lengths?: number[]
}

/* ───────────────────────── the socket ───────────────────────── */

export class GameConnection {
  private hub: signalR.HubConnection | null = null
  private closedByUs = false

  constructor(private readonly matchId: string, private readonly handlers: GameConnectionHandlers) {}

  async start(): Promise<void> {
    this.closedByUs = false
    this.handlers.onPhase('connecting')

    const hub = new signalR.HubConnectionBuilder()
      .withUrl(`${API_BASE}/api/v1/hubs/game`, {
        // Called for the negotiate request AND for every transport connect, including after a
        // reconnect — so each gets its own fresh ticket and a stale one is never retried.
        accessTokenFactory: async () => {
          const issued = await post<{ ticket: string; expiresIn: number }>('/api/v1/games/matches/hub-ticket')
          if (!issued) throw new Error('Could not authorise the game connection.')
          return issued.ticket
        },
      })
      // Backoff rather than a tight retry: a server that is restarting comes back in seconds, and
      // hammering it is how a deploy turns into an outage. `null` ends the attempts and reports it.
      .withAutomaticReconnect([0, 1000, 3000, 6000, 10000, 15000])
      .configureLogging(signalR.LogLevel.Warning)
      .build()

    hub.on('matchState', (snapshot: MatchSnapshot) => this.handlers.onState(snapshot))

    // The seat was taken by another tab. Stop trying to come back — two live sockets for one player
    // means the same move can be sent twice, which is what the server just prevented.
    hub.on('superseded', () => {
      this.closedByUs = true
      this.handlers.onPhase('superseded')
      void hub.stop()
    })

    hub.onreconnecting(() => this.handlers.onPhase('reconnecting'))
    hub.onreconnected(async () => {
      this.handlers.onPhase('connected')
      // A reconnect is a rejoin: the snapshot is complete, so there is no missed-delta problem to
      // solve — ask for the whole picture again and render it.
      await this.rejoin()
    })
    hub.onclose(() => { if (!this.closedByUs) this.handlers.onPhase('closed') })

    this.hub = hub

    try {
      await hub.start()
      this.handlers.onPhase('connected')
      await this.rejoin()
    } catch (e) {
      this.handlers.onPhase('closed')
      this.handlers.onError(e instanceof Error ? e.message : 'Could not connect to the table.')
    }
  }

  private async rejoin(): Promise<void> {
    const snapshot = await this.invoke<MatchSnapshot>('JoinMatch')
    if (snapshot) this.handlers.onState(snapshot)
  }

  roll = () => this.act('Roll')
  undo = () => this.act('Undo')
  resign = () => this.act('Resign')
  move = (from: number, to: number, die: number) => this.act('Move', from, to, die)

  // The cube (Phase 8). No arguments: the server knows whose cube it is and what it is worth, and a
  // client that could name the value could name the wrong one.
  double = () => this.act('Double')
  take = () => this.act('Take')
  drop = () => this.act('Drop')

  private async act(method: string, ...args: unknown[]): Promise<void> {
    const snapshot = await this.invoke<MatchSnapshot>(method, ...args)
    // The hub also broadcasts to the group, so this is belt and braces — but it removes the round-trip
    // of latency between "I moved" and "the board moved" for the player who acted.
    if (snapshot) this.handlers.onState(snapshot)
  }

  private async invoke<T>(method: string, ...args: unknown[]): Promise<T | null> {
    if (this.hub?.state !== signalR.HubConnectionState.Connected) {
      this.handlers.onError('Not connected to the table.')
      return null
    }
    try {
      return await this.hub.invoke<T>(method, this.matchId, ...args)
    } catch (e) {
      // A HubException's message arrives intact here — "It is not your turn.", "Illegal move 13/8." —
      // which is why the hub converts the API's typed exceptions rather than letting them through.
      this.handlers.onError(e instanceof Error ? e.message : 'That did not work.')
      return null
    }
  }

  async stop(): Promise<void> {
    this.closedByUs = true
    const hub = this.hub
    this.hub = null
    if (!hub) return
    try { await hub.stop() } catch { /* already gone */ }
  }
}
