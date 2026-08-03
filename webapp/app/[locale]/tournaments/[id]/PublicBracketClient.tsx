'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  getPublicTournament, getPublicBracket, getPublicEntries,
} from '@/lib/games/tournaments-public'
import { roundKey, playedForSun, prizeRows, trxLabel, placeIcon } from '@/lib/games/tournament-display'
import type {
  Tournament, TournamentBracket, TournamentEntry, BracketNode, TournamentUser,
} from '@/lib/games/tournaments'

/**
 * /tournaments/[id] — the public live bracket. Tournaments Phase 5.
 *
 * This is a READER and nothing else. It never posts, never authenticates and never derives a pairing:
 * the tree comes from `GET /{id}/bracket`, which the provably-fair draw wrote whole. A page that
 * recomputed pairings from the published seed would be a second opinion about who is playing whom —
 * and `/verify/tournament/[id]` already exists to be the FIRST opinion, checked independently.
 *
 * ⚠️ No `postgres_changes` subscription, and that is a decision rather than an omission — see the
 * header of `lib/games/tournaments-public.ts`. An anonymous browser cannot read
 * `game_tournament_matches` (granted `TO authenticated` only), and granting it would let a logged-out
 * client read a tournament from a surface the operator has switched off, because RLS cannot see that
 * switch. So this polls, on the engine's own 10-second cadence.
 */

/** The engine ticks every 10 s. Asking faster only asks the same question twice. */
const LIVE_POLL_MS = 10_000
/** Registration moves at human speed — a seat every few minutes at best. */
const SLOW_POLL_MS = 30_000

interface Loaded {
  t: Tournament
  tree: TournamentBracket | null
  entries: TournamentEntry[]
}

export default function PublicBracketClient({ id, lp }: { id: string; lp: string }) {
  const tr = useTranslations('tournaments')

  const [data, setData] = useState<Loaded | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  /** null until the first load picks the round worth looking at; then it is the visitor's choice. */
  const [activeRound, setActiveRound] = useState<number | null>(null)

  const load = useCallback(async (): Promise<Loaded | null> => {
    const t = await getPublicTournament(id)
    if (!t) return null
    // The tree only exists after the draw, and the field is a separate call by design — a 1024-player
    // bracket has no business riding along on every poll of a header.
    const [tree, entries] = await Promise.all([
      t.drawn_at ? getPublicBracket(t.id) : Promise.resolve(null),
      getPublicEntries(t.id),
    ])
    return { t, tree, entries }
  }, [id])

  useEffect(() => {
    let alive = true
    void (async () => {
      const next = await load()
      if (!alive) return
      setData(next)
      setLoading(false)
      // Hide the server-rendered SEO hero now that the live view has something to put in its place —
      // see `SsrTournamentHero` and the `html.ssr-hydrated .ssr-hero` rule in globals.css. Flipped
      // here rather than on mount (which is what the older pages do) because mount happens before
      // this first read returns: hiding it then would replace a complete summary with "Loading…" for
      // as long as the API takes, and leave the page empty entirely if the API never answers.
      document.documentElement.classList.add('ssr-hydrated')
    })()
    return () => { alive = false }
  }, [load])

  /**
   * Re-read while there is something to re-read. A finished or cancelled tournament settles into a
   * plain page and stops asking — a spectator surface that polled a museum piece forever would be a
   * background cost paid by every visitor who left the tab open.
   */
  const status = data?.t.status
  const interval =
    status === 'running' || status === 'drawing' ? LIVE_POLL_MS
    : status === 'registration' ? SLOW_POLL_MS
    : 0

  useEffect(() => {
    if (!interval) return
    let alive = true
    const timer = setInterval(() => {
      void (async () => {
        const next = await load()
        // A dropped poll keeps the last good view rather than blanking it; the next tick retries.
        if (alive && next) setData(next)
      })()
    }, interval)
    return () => { alive = false; clearInterval(timer) }
  }, [interval, load])

  // Memoised, not a bare `?? []`: a fresh array literal on every render is a new dependency identity,
  // which would re-run the two useMemos below on every render and quietly undo them.
  const rounds = useMemo(() => data?.tree?.rounds ?? [], [data])

  /**
   * Which round to open on: the one being PLAYED, because that is why someone opened the page. A
   * round is "being played" when any node in it is still live or waiting; if none is, the tournament
   * is over and the final is the interesting column.
   */
  const defaultRound = useMemo(() => {
    if (rounds.length === 0) return 1
    const playing = rounds.find((r) => r.nodes.some((n) => !isTerminal(n.status)))
    return playing?.round ?? rounds[rounds.length - 1].round
  }, [rounds])

  const shownRound = activeRound ?? defaultRound

  /* ── the player search ──────────────────────────────────────────────────────
   * A tournament is watched one PERSON at a time. Matching is done on the node rather than by
   * deriving a path through the topology: a player appears in exactly the nodes they played, round by
   * round, so "every node holding this name" IS their path — no tree walk, and nothing that could
   * disagree with the bracket the server drew. */
  const q = query.trim().toLowerCase()
  const isHit = useCallback(
    (p: TournamentUser | null) => !!q && !!p?.username && p.username.toLowerCase().includes(q),
    [q])
  const hitCount = useMemo(() => {
    if (!q) return 0
    return rounds.reduce((sum, r) => sum + r.nodes.filter((n) => isHit(n.player_a) || isHit(n.player_b)).length, 0)
  }, [q, rounds, isHit])

  if (loading) return <div className="tp-empty">{tr('detail.loading')}</div>

  if (!data) {
    return (
      <div className="tp-empty">
        <p style={{ margin: '0 0 .3rem', fontWeight: 650 }}>{tr('detail.notFoundTitle')}</p>
        <p style={{ margin: 0 }}>{tr('detail.notFoundBody')}</p>
        <p style={{ marginTop: '1.2rem' }}>
          <a className="gx-btn gx-btn-ghost gx-btn-sm" href={`${lp}/tournaments`}>{tr('backToList')}</a>
        </p>
      </div>
    )
  }

  const { t, tree, entries } = data
  const pool = playedForSun(t)
  const prizes = prizeRows(t)
  /**
   * 🚨 Placements TIE, and a Map keyed by place would silently drop all but the last holder: both
   * losing semifinalists finish THIRD and nobody finishes fourth. A table that named one of them
   * beside the full third-place slice would be telling a visitor that person received money the
   * settlement never sent them — the pooled slice is split between the tied players. So the value is
   * a LIST, and a shared place says it is shared instead of naming a single winner.
   */
  const byPlacement = new Map<number, TournamentUser[]>()
  for (const e of entries) {
    if (e.placement == null) continue
    const at = byPlacement.get(e.placement) ?? []
    at.push(e.user)
    byPlacement.set(e.placement, at)
  }
  const champion = byPlacement.get(1)?.[0] ?? championOf(tree)

  return (
    <>
      <header className="tp-head">
        <div className="tp-head-copy">
          <p className="tp-eyebrow">
            <a href={`${lp}/games`}>{tr('crumbs.games')}</a>
            {' · '}
            <a href={`${lp}/tournaments`}>{tr('crumbs.tournaments')}</a>
          </p>
          <h1>{t.title}</h1>
          {t.creator?.username && (
            // The label and the name are separate rather than one interpolated sentence: a rich-text
            // <name> tag would have to survive 21 translations intact, and a link is not worth that
            // fragility on the one line that identifies who is accountable for this tournament.
            <p className="tp-sub">
              {tr('detail.hostedBy')}{' '}
              <a href={`${lp}/u/${t.creator.username}`}>@{t.creator.username}</a>
            </p>
          )}
          {t.description && <p className="tp-desc">{t.description}</p>}
        </div>
        <span className={`tp-pill tp-pill-${t.status}`}>{tr(`status.${t.status}`)}</span>
      </header>

      <div className="tp-facts">
        <Fact v={`${t.entries_held} / ${t.capacity}`} l={tr('facts.field')} />
        <Fact v={t.is_free ? tr('facts.free') : `${trxLabel(t.buy_in_sun)} TRX`} l={tr('facts.entry')} />
        {/* Gold, and only this one: it is the number most people opened the page to see. */}
        <Fact v={`${trxLabel(pool)} TRX`} l={tr('facts.prizePool')} gold={!t.is_free && pool > 0} />
        {/* Before the draw there is no bracket to name, so the fourth tile says what the field is
            playing FOR instead of inventing a size that could still change. */}
        {t.bracket_size
          ? <Fact v={tr('facts.playersValue', { count: t.bracket_size })} l={tr('facts.bracket')} />
          : <Fact v={`${t.capacity}`} l={tr('facts.capacity')} />}
        {/* Phase 6: which of the two formats this is. It changes what a visitor should expect to see
            — a live bracket resolves in an evening, a scheduled one takes days — so it is a fact
            about the event rather than a detail. */}
        <Fact v={tr(`format.${t.type}`)} l={tr('facts.format')} />
      </div>

      <p className="tp-sub" style={{ marginTop: '.7rem', fontSize: '.82rem' }}>
        {t.status === 'registration' ? tr('pool.projected') : tr('pool.advertised')}
      </p>

      {t.status === 'cancelled' && (
        <div className="tp-notice tp-notice-warn">
          <b>{tr('cancelled.label')}</b>{t.cancel_reason ? ` ${t.cancel_reason}` : ''} {tr('cancelled.note')}
        </div>
      )}

      {t.status === 'finished' && champion && (
        <div className="tp-champion">
          <div className="tp-champion-mark" aria-hidden>🏆</div>
          <div className="tp-champion-body">
            <h2>{tr('champion.label')}</h2>
            <p>
              {champion.username
                ? <a href={`${lp}/u/${champion.username}`}>@{champion.username}</a>
                : '—'}
            </p>
          </div>
        </div>
      )}

      {/* ── the bracket ── */}
      <section className="tp-section">
        <h2>{tr('bracket.heading')}</h2>

        {!tree || rounds.length === 0 ? (
          <div className="tp-notice">
            <b>{tr('beforeDraw.heading')}</b> {tr('beforeDraw.body')}
          </div>
        ) : (
          <>
            <div className="tp-controls">
              <input
                className="tp-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr('search.placeholder')}
                aria-label={tr('search.placeholder')}
              />
              {q && (
                <button type="button" className="tp-clear" onClick={() => setQuery('')}>
                  {tr('search.clear')}
                </button>
              )}
              <div className="tp-rounds" role="tablist" aria-label={tr('bracket.heading')}>
                {rounds.map((r) => (
                  <button
                    key={r.round}
                    type="button"
                    role="tab"
                    aria-selected={r.round === shownRound}
                    className={`tp-round-chip${r.round === shownRound ? ' is-active' : ''}`}
                    onClick={() => setActiveRound(r.round)}
                  >
                    {roundLabel(tr, r.round, rounds.length)}
                  </button>
                ))}
              </div>
            </div>

            {q && (
              <p className="tp-sub" style={{ margin: '0 0 .8rem', fontSize: '.85rem' }}>
                {hitCount > 0 ? tr('search.following', { name: query.trim() }) : tr('search.noMatch')}
              </p>
            )}

            <div className={`tp-bracket${q && hitCount > 0 ? ' is-searching' : ''}`}>
              {rounds.map((r) => (
                <div
                  className={`tp-round-col${r.round === shownRound ? ' is-active' : ''}`}
                  key={r.round}
                >
                  <h3>{roundLabel(tr, r.round, rounds.length)}</h3>
                  <div className="tp-round-nodes">
                    {r.nodes.map((n) => (
                      <Node key={n.slot} node={n} lp={lp} tr={tr} isHit={isHit}
                            scheduled={t.type === 'scheduled'}
                            /* Every round past the first is fed by two matches below it, and that
                               is what earns a connector. See `.tp-join` in the stylesheet. */
                            hasFeeders={r.round > rounds[0].round} />
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {interval > 0 && (
              <p className="tp-sub" style={{ marginTop: '.9rem', fontSize: '.8rem' }}>{tr('live.note')}</p>
            )}
          </>
        )}
      </section>

      {/* ── the prize table ── */}
      {prizes.length > 0 && pool > 0 && (
        <section className="tp-section">
          <h2>{tr('prizes.heading')}</h2>
          <div className="tp-prizes">
            {prizes.map((row) => {
              const holders = byPlacement.get(row.place) ?? []
              return (
                <div className="tp-prize-row" key={row.place}>
                  {/* Gold, silver, bronze, then the cup — keyed on the PLACE, never on a row index,
                      so a split printed in any order still hands each medal to its own place.
                      `alt=""` because the place is already spelled beside it in words. */}
                  <img className="tp-prize-medal" src={placeIcon(row.place)} alt="" aria-hidden="true" />
                  <span className="tp-prize-place">{tr('prizes.place', { place: row.place })}</span>
                  <span className="tp-prize-who">
                    {holders.length === 0
                      // Nobody holds this place: either the tournament has not finished, or the band
                      // tied into the one above it and settlement pooled it. Show the share, not a name.
                      ? `${(row.bps / 100).toFixed(row.bps % 100 === 0 ? 0 : 2)}%`
                      : holders.map((h, i) => (
                          <span key={h.id}>
                            {i > 0 && ', '}
                            {h.username ? <a href={`${lp}/u/${h.username}`}>@{h.username}</a> : '—'}
                          </span>
                        ))}
                  </span>
                  <span className="tp-prize-amt">
                    {trxLabel(row.sun)} TRX
                    {/* The amount is the BAND's, not one person's. Saying so is the difference between
                        a prize table and a false statement about who was paid what. */}
                    {holders.length > 1 && <em className="tp-prize-shared"> {tr('prizes.shared')}</em>}
                  </span>
                </div>
              )
            })}
          </div>
          <p className="tp-sub" style={{ marginTop: '.7rem', fontSize: '.8rem' }}>{tr('prizes.note')}</p>
        </section>
      )}

      {/* ── the field ── */}
      {entries.length > 0 && (
        <section className="tp-section">
          <h2>{tr('field.heading')}</h2>
          <div className="tp-field">
            {entries.map((e) => (
              <span className="tp-player" key={e.user.id}>
                {e.seed != null && <span className="tp-player-seed">{tr('field.seed', { n: e.seed })}</span>}
                {e.user.username
                  ? <a href={`${lp}/u/${e.user.username}`}>@{e.user.username}</a>
                  : '—'}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* ── verify ── */}
      <section className="tp-section">
        <h2>{tr('verify.heading')}</h2>
        <p className="tp-desc" style={{ marginTop: 0 }}>{tr('verify.body')}</p>
        <div className="tp-links">
          <a className="gx-btn gx-btn-ghost gx-btn-sm" href={`${lp}/verify/tournament/${t.id}`}>
            {tr('verify.cta')}
          </a>
          <a
            className="gx-btn gx-btn-primary gx-btn-sm"
            href="/register"
            data-umami-event="tournament-public-register"
          >
            {tr('playCta')}
          </a>
          <a className="gx-btn gx-btn-ghost gx-btn-sm" href={`${lp}/tournaments`}>{tr('backToList')}</a>
        </div>
      </section>
    </>
  )
}

/* ───────────────────────── pieces ───────────────────────── */

/**
 * One tile of the fact strip.
 *
 * ⚠️ The label is the SECOND child and the tile reverses them in CSS — so the value stays first in
 * the DOM for a screen reader (which wants the answer, not the caption) while the eye gets the name
 * first. Flipping the markup instead would have traded one reader's clarity for the other's.
 */
function Fact({ v, l, gold }: { v: string; l: string; gold?: boolean }) {
  return (
    <div className={`tp-fact${gold ? ' tp-fact-gold' : ''}`}>
      <div className="tp-fact-v">{v}</div>
      <div className="tp-fact-l">{l}</div>
    </div>
  )
}

type Tr = ReturnType<typeof useTranslations>

/**
 * One bracket node.
 *
 * A finished node whose board still exists links to the PUBLIC match replay — the same page anyone
 * can already reach for any finished match, so this adds a route, not an exposure. A bye and a
 * walkover reach the same outcome from opposite facts (nobody was drawn against you / somebody was
 * and did not come), and the two statuses exist precisely so this can say which.
 */
function Node({ node, lp, tr, isHit, scheduled, hasFeeders }: {
  node: BracketNode
  lp: string
  tr: Tr
  isHit: (p: TournamentUser | null) => boolean
  /** Phase 6: in a scheduled tournament a pending node has an APPOINTMENT worth showing. */
  scheduled: boolean
  /**
   * Is this match fed by two below it? Only then does it draw an incoming connector — the first
   * round's players come from the draw, not from a match, so a line into it would point at nothing.
   */
  hasFeeders: boolean
}) {
  const hitA = isHit(node.player_a)
  const hitB = isHit(node.player_b)
  const onPath = hitA || hitB
  const replay = node.status === 'finished' && node.match_id
    ? `${lp}/verify/game/${node.match_id}`
    : null

  // No comparison against "now", deliberately. `Date.now()` in a render body is impure — eslint
  // refuses it and it is right to: the value would change on a re-render nobody asked for. And the
  // check bought nothing, because a pending node's appointment is a true statement either way. One
  // that has just passed is being seated by the sweeper as you read it.
  const due = scheduled && node.status === 'pending' && node.scheduled_at
    ? new Date(node.scheduled_at)
    : null

  /**
   * Which way this match's outgoing elbow turns. `TournamentDraw.FeedFrom` is the authority and it
   * is unambiguous: node (r, s) feeds (r+1, s/2), an EVEN slot into that node's player_a. So an even
   * slot is the upper feeder of its pair and curves down towards the meeting point; an odd one
   * curves up. Read off `slot` rather than the array index because the slot is what the draw
   * published — an index would agree only for as long as the round is dense.
   */
  const isLowerFeeder = node.slot % 2 === 1
  const decided = !!node.winner || node.status === 'bye' || node.status === 'walkover'
  /** Has anyone actually arrived in this match? Then the edge that carried them is lit. */
  const arrived = !!(node.player_a || node.player_b)

  /**
   * WHICH SEAT the outgoing line leaves from — the winner's, never the pair's midpoint. Leaving from
   * the midpoint made every decided match look like it was sending the player who had just lost
   * onwards, whenever the winner happened to be the upper seat. Undecided matches keep the midpoint,
   * because there is nobody to leave from yet. Same change as the authed bracket's, same day.
   */
  const wonTop = !!node.winner && node.winner === node.player_a?.id
  const wonBottom = !!node.winner && node.winner === node.player_b?.id

  const inner = (
    <>
      {/* The last stretch of the incoming edge: the short horizontal from where the two feeders
          meet into this match. The rest of that path — the corner and the vertical run — is drawn
          by each FEEDER as its own elbow, so that half can be lit on its own and a player's route
          is traceable backwards through the tree as well as forwards. */}
      {hasFeeders && (
        <i className={`tp-join${arrived ? ' is-lit' : ''}`} aria-hidden="true" />
      )}

      <Seat
        player={node.player_a}
        score={node.score_a}
        won={!!node.winner && node.winner === node.player_a?.id}
        hit={hitA}
        tr={tr}
      />
      <Seat
        player={node.player_b}
        score={node.score_b}
        won={!!node.winner && node.winner === node.player_b?.id}
        hit={hitB}
        bye={node.status === 'bye'}
        tr={tr}
      />
      {/*
        * The status block is ONE element, and that is load-bearing rather than tidiness: on a wide
        * screen it is lifted out of flow so the connectors' `top: 50%` lands on the seats' midpoint
        * instead of being dragged below them. A scheduled pairing adds a second line here, so
        * positioning the tag and the due-time separately would mean two offsets to keep in step —
        * and the second one would land wherever the first one's height happened to be.
        */}
      <span className="tp-node-foot">
        <span className="tp-node-tag">
          {node.status === 'in_progress' && <span className="tp-live-dot" aria-hidden />}
          {tagFor(node, tr)}
          {replay && <> · {tr('node.replay')}</>}
        </span>
        {/* Rendered in the reader's own locale from an instant — a tournament that runs for days is
            watched from more than one timezone, and a server wall-clock would be wrong for most of it. */}
        {due && <span className="tp-node-due">{tr('node.dueAt', { when: due.toLocaleString() })}</span>}
      </span>
    </>
  )

  const className = `tp-node tp-node-${node.status}${onPath ? ' is-path' : ''}`
    + `${isLowerFeeder ? ' is-up' : ''}${decided ? ' is-advanced' : ''}`
    + `${wonTop ? ' is-won-a' : wonBottom ? ' is-won-b' : ''}`
  return replay
    ? <a className={className} href={replay}>{inner}</a>
    : <div className={className}>{inner}</div>
}

function tagFor(node: BracketNode, tr: Tr): string {
  switch (node.status) {
    case 'bye': return tr('node.bye')
    case 'walkover': return tr('node.walkover')
    case 'in_progress': return tr('node.live')
    case 'ready': return tr('node.ready')
    case 'void': return tr('node.void')
    default: return tr('node.upcoming', { n: node.match_to })
  }
}

function Seat({ player, score, won, hit, bye, tr }: {
  player: TournamentUser | null
  score: number | null
  won: boolean
  hit: boolean
  bye?: boolean
  tr: Tr
}) {
  return (
    <div className={`tp-seat${won ? ' is-winner' : ''}${hit ? ' is-hit' : ''}${player ? '' : ' is-empty'}`}>
      <span className="tp-seat-name">
        {player?.username ? `@${player.username}` : bye ? '—' : tr('node.tbd')}
      </span>
      <span className="tp-seat-score">{score ?? ''}</span>
    </div>
  )
}

/* ───────────────────────── helpers ───────────────────────── */

const isTerminal = (s: BracketNode['status']) =>
  s === 'finished' || s === 'walkover' || s === 'bye' || s === 'void'

function roundLabel(tr: Tr, round: number, rounds: number): string {
  const key = roundKey(round, rounds)
  return key === 'other' ? tr('rounds.other', { n: round }) : tr(`rounds.${key}`)
}

/**
 * The champion from the tree, used only when the field's `placement` has not been written yet — the
 * bracket knows who won the final the moment it is over, and settlement stamps placements a beat
 * later. Reading the final's winner is the earlier of the two truths, never a different one.
 */
function championOf(tree: TournamentBracket | null): TournamentUser | null {
  const last = tree?.rounds?.[tree.rounds.length - 1]
  const node = last?.nodes?.[0]
  if (!node?.winner) return null
  if (node.player_a?.id === node.winner) return node.player_a
  if (node.player_b?.id === node.winner) return node.player_b
  return null
}
