'use client'

import { useCallback, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { countryName, flagClass, isCountryCode } from '@/lib/countries'
import type {
  BracketNode, TournamentBracket, TournamentEntry, TournamentUser,
} from '@/lib/games/tournaments'

/**
 * The knockout tree. Rebuilt 2026-08-01 from a list-of-lists into an actual bracket.
 *
 * ── What was wrong with the old one ──────────────────────────────────────────────────────────────
 * Columns of small boxes with no lines between them. A bracket's entire job is to show that THESE
 * two people played and the winner went on to face THAT one, and a tree with no edges says none of
 * it — the reader has to reconstruct the topology by counting rows.
 *
 * ── How the connectors work, because it is not obvious ───────────────────────────────────────────
 * Each round is a flex column with `justify-content: space-around` and every match `flex: 1`, over
 * one shared height. That alone makes the alignment exact and needs no measurement: round 1's four
 * matches centre at 12.5 / 37.5 / 62.5 / 87.5 % of the height, and round 2's two centre at 25 / 75 %
 * — which are precisely the midpoints of their feeding pairs. The geometry falls out of the layout
 * rather than being computed, so it stays correct at 8 players and at 1024.
 *
 * ── 2026-08-03: the match stopped being a box, and the edges learned to curve ─────────────────────
 * `flex: 1` over a shared height means a later round's SLOT is enormous — in an 8-player tree the
 * final's is four times a quarterfinal's. The old card painted that slot, so two names sat marooned
 * in a huge grey rectangle and the whole tree read as three columns of boxes. Now nothing paints
 * the slot: the two SEATS are the cards and everything between them is air.
 *
 * The edges changed with it. Each match draws ONE rounded elbow out of its own right side — a short
 * horizontal, a quarter-arc corner, then a vertical run to the point where it meets its sibling.
 * Both halves stand on the same x and touch, so a pair still reads as one continuous line, but each
 * belongs to its own match: the line leaving a DECIDED match lights up, which makes a player's route
 * through the tree traceable at a glance. That is the whole reason it is two elements instead of the
 * one spanning bracket it used to be.
 *
 * ── The tooltip is `position: fixed`, and that is not a style choice ─────────────────────────────
 * 🩸 `.br-scroll` sets `overflow-x: auto`, and per spec a non-visible overflow on one axis computes
 * the other to `auto` as well — so an absolutely-positioned tooltip inside a match card is clipped
 * on BOTH axes by its own scroll container. The card nearest the edge, which is exactly the one a
 * reader reaches for, would lose its tooltip. So the tooltip is one fixed-position element at the
 * component root, placed from the hovered card's bounding rect. Measuring happens in the pointer
 * handler, never in a render.
 */
export default function Bracket({ tree, meId, entries = [] }: {
  tree: TournamentBracket
  meId: string | null
  /** Seeds and finishing places, for the tooltip. The detail page already holds them. */
  entries?: TournamentEntry[]
}) {
  const tr = useTranslations('tournaments.room')
  // Memoised, not a bare `?? []`. A fresh array literal is a new dependency identity on every
  // render, which re-runs the useMemo below every time and quietly undoes it — the same note
  // `PublicBracketClient` already carries, and eslint catches it here for the same reason.
  const rounds = useMemo(() => tree.rounds ?? [], [tree])

  /** user id → seed, so the tooltip can name the seeding the draw actually published. */
  const seeds = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of entries) if (e.seed != null) m.set(e.user.id, e.seed)
    return m
  }, [entries])

  /**
   * Which round the phone shows. Defaults to the one being PLAYED — that is why someone opened it —
   * and falls back to the last, which is the final once everything is over.
   */
  const defaultRound = useMemo(() => {
    if (rounds.length === 0) return 1
    const playing = rounds.find((r) => r.nodes.some((n) => !isTerminal(n.status)))
    return playing?.round ?? rounds[rounds.length - 1].round
  }, [rounds])
  const [active, setActive] = useState<number | null>(null)
  const shown = active ?? defaultRound

  const [tip, setTip] = useState<Tip | null>(null)

  /** Placed from the hovered card's rect, clamped so a card at either edge still shows it whole. */
  const openTip = useCallback((node: BracketNode, round: number, el: HTMLElement) => {
    const b = el.getBoundingClientRect()
    setTip({ node, round, x: b.left + b.width / 2, y: b.top, below: b.top < 200 })
  }, [])
  const closeTip = useCallback(() => setTip(null), [])

  if (rounds.length === 0) return null

  return (
    <>
      <div className="br-chips" role="tablist" aria-label={tr('bracketTab')}>
        {rounds.map((r) => (
          <button
            key={r.round}
            type="button"
            role="tab"
            aria-selected={r.round === shown}
            className={`br-chip${r.round === shown ? ' is-active' : ''}`}
            onClick={() => setActive(r.round)}
          >
            <RoundName round={r.round} rounds={rounds.length} />
          </button>
        ))}
      </div>

      <div className="br-scroll" onScroll={closeTip}>
        <div className="br">
          {rounds.map((r, i) => (
            <div
              className={`br-round${r.round === shown ? ' is-active' : ''}${i > 0 ? ' has-feeders' : ''}`}
              key={r.round}
            >
              <h3 className="br-round-name"><RoundName round={r.round} rounds={rounds.length} /></h3>
              <div className="br-col">
                {r.nodes.map((n) => (
                  <Match
                    key={n.slot} node={n} round={r.round} meId={meId} hasFeeders={i > 0}
                    onOpen={openTip} onClose={closeTip}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {tip && <Tooltip tip={tip} rounds={rounds.length} seeds={seeds} />}
    </>
  )
}

/* ───────────────────────── one match ───────────────────────── */

interface Tip { node: BracketNode; round: number; x: number; y: number; below: boolean }

/**
 * A finished match whose board still exists links to the PUBLIC replay — `/verify/game/[id]`, the
 * same page anyone can already reach for any finished match on this platform. It adds a route to
 * this page, not an exposure.
 *
 * ⚠️ Only FINISHED matches link. A match still in progress has no replay to show, and offering a
 * button that lands on "not available" is worse than not offering one. Live spectating of a running
 * board is a real feature and it does not exist yet.
 */
function Match({ node, round, meId, hasFeeders, onOpen, onClose }: {
  node: BracketNode
  round: number
  meId: string | null
  hasFeeders: boolean
  onOpen: (n: BracketNode, round: number, el: HTMLElement) => void
  onClose: () => void
}) {
  const tn = useTranslations('tournaments.node')
  const mine = !!meId && (node.player_a?.id === meId || node.player_b?.id === meId)
  const decided = !!node.winner || node.status === 'bye' || node.status === 'walkover'
  const replay = node.status === 'finished' && node.match_id ? `/verify/game/${node.match_id}` : null

  /**
   * Which way this match's outgoing elbow turns. `TournamentDraw.FeedFrom` is the authority and it
   * is unambiguous: node (r, s) feeds (r+1, s/2), an EVEN slot into that node's player_a. So an even
   * slot is the upper feeder of its pair and curves down towards the meeting point; an odd one
   * curves up. Read off `slot` rather than the array index because the slot is what the draw
   * published — an index would agree only for as long as the round is dense.
   */
  const isLowerFeeder = node.slot % 2 === 1
  /** Has anyone actually arrived in this match? Then the edge that carried them is lit. */
  const arrived = !!(node.player_a || node.player_b)

  /**
   * WHICH SEAT the outgoing line leaves from — the winner's, never the pair's midpoint.
   *
   * 🩸 Leaving from the midpoint is the classic bracket idiom and it reads WRONG here: when the
   * winner is the upper seat, the line emerges beside the LOWER one, so every quarterfinal looked
   * like it was sending the player who had just lost onwards. Ramin's reference draws it from the
   * winner's pill, with a dot at the departure point — the same dot this card already carries.
   * Undecided matches keep the midpoint, because there is nobody to leave from yet.
   */
  const wonTop = !!node.winner && node.winner === node.player_a?.id
  const wonBottom = !!node.winner && node.winner === node.player_b?.id

  const cls = `br-m br-m-${node.status}${mine ? ' is-mine' : ''}${replay ? ' is-watchable' : ''}`
    + `${isLowerFeeder ? ' is-up' : ''}${decided ? ' is-advanced' : ''}`
    + `${wonTop ? ' is-won-a' : wonBottom ? ' is-won-b' : ''}`
  // Pointer AND keyboard: a tooltip only a mouse can open is a tooltip half the readers never see.
  const handlers = {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => onOpen(node, round, e.currentTarget),
    onMouseLeave: onClose,
    onFocus: (e: React.FocusEvent<HTMLElement>) => onOpen(node, round, e.currentTarget),
    onBlur: onClose,
  }

  const inner = (
    <>
      {/* The last stretch of the incoming edge: the short horizontal from where the two feeders
          meet into this match. The rest of that path — the corner and the vertical run — is drawn
          by each FEEDER as its own elbow, so that half can be lit on its own. Only rounds past the
          first have one; round 1's players come from the draw, not from a match. */}
      {hasFeeders && <i className={`br-join${arrived ? ' is-lit' : ''}`} aria-hidden="true" />}

      <Seat
        player={node.player_a}
        score={node.score_a}
        won={!!node.winner && node.winner === node.player_a?.id}
        lost={!!node.winner && node.winner !== node.player_a?.id}
        me={!!meId && node.player_a?.id === meId}
      />
      <Seat
        player={node.player_b}
        score={node.score_b}
        won={!!node.winner && node.winner === node.player_b?.id}
        lost={!!node.winner && node.winner !== node.player_b?.id}
        me={!!meId && node.player_b?.id === meId}
        bye={node.status === 'bye'}
      />

      {/* The status line is only drawn when it says something the two seats do not. A finished match
          already shows its scores and its winner; repeating "finished" under them is noise — but a
          watchable one earns a line, because nothing else on the card says it can be opened. */}
      {node.status !== 'finished' ? (
        <span className="br-m-tag">
          {node.status === 'bye' ? tn('bye')
            : node.status === 'walkover' ? tn('walkover')
            : node.status === 'in_progress' ? <><i className="br-live" />{tn('live')}</>
            : node.status === 'ready' ? tn('ready')
            : node.status === 'void' ? tn('void')
            : tn('upcoming', { n: node.match_to })}
        </span>
      ) : replay ? (
        <span className="br-m-tag br-m-watch">{tn('watch')}<i className="br-m-out" aria-hidden="true">↗</i></span>
      ) : null}
    </>
  )

  return replay
    ? <a className={cls} href={replay} target="_blank" rel="noopener noreferrer" {...handlers}>{inner}</a>
    : <div className={cls} tabIndex={0} {...handlers}>{inner}</div>
}

/**
 * One seat: avatar, name, score.
 *
 * The avatar is a CSS `background-image` rather than an `<img>`, deliberately. A broken or missing
 * URL then degrades to the monogram tile underneath instead of a browser's broken-image glyph, and
 * there is no `next/image` domain configuration to keep in step with whatever the storage bucket
 * serves. The monogram is always rendered underneath, so it is the fallback for free.
 */
function Seat({ player, score, won, lost, me, bye }: {
  player: TournamentUser | null
  score: number | null
  won: boolean
  lost: boolean
  me: boolean
  bye?: boolean
}) {
  const tn = useTranslations('tournaments.node')
  const cc = isCountryCode(player?.country) ? player!.country!.toUpperCase() : null
  const name = player?.username ?? (bye ? null : tn('tbd'))

  return (
    <div className={`br-seat${won ? ' is-won' : ''}${lost ? ' is-lost' : ''}${me ? ' is-me' : ''}${player ? '' : ' is-empty'}`}>
      <span
        className="br-ava"
        style={player?.avatar_url ? { backgroundImage: `url(${JSON.stringify(player.avatar_url)})` } : undefined}
        aria-hidden="true"
      >
        {initial(player?.username)}
      </span>
      <span className="br-seat-name">{name ?? '—'}</span>
      {cc && <span className={`br-seat-flag ${flagClass(cc)}`} aria-hidden="true" />}
      {score != null && <span className="br-seat-score">{score}</span>}
      {/* The winner's mark, the one piece of the reference layout that carries meaning rather than
          decoration: it is what lets you follow one person rightwards through the tree at a glance. */}
      {won && <span className="br-seat-dot" aria-hidden="true" />}
    </div>
  )
}

/* ───────────────────────── the tooltip ───────────────────────── */

/**
 * What the card cannot fit: the round by name, the match length, each player's SEED (the number the
 * published draw assigned them, which is the whole reason the pairing is checkable), the outcome in
 * words, and — for a scheduled pairing — when it is due.
 *
 * Fixed-position, and clamped to the viewport by CSS `max-width` plus a transform that keeps it
 * centred on the card without ever running off the left or right edge.
 */
function Tooltip({ tip, rounds, seeds }: {
  tip: Tip
  rounds: number
  seeds: Map<string, number>
}) {
  const tn = useTranslations('tournaments.node')
  const { node } = tip

  return (
    <div
      className={`br-tip${tip.below ? ' is-below' : ''}`}
      role="tooltip"
      style={{ left: tip.x, top: tip.y }}
    >
      <p className="br-tip-head">
        <RoundName round={tip.round} rounds={rounds} />
        <span className="br-tip-len">{tn('toPoints', { n: node.match_to })}</span>
      </p>

      <div className="br-tip-players">
        <TipPlayer p={node.player_a} score={node.score_a} seed={seeds.get(node.player_a?.id ?? '')}
                   won={!!node.winner && node.winner === node.player_a?.id} />
        <TipPlayer p={node.player_b} score={node.score_b} seed={seeds.get(node.player_b?.id ?? '')}
                   won={!!node.winner && node.winner === node.player_b?.id}
                   bye={node.status === 'bye'} />
      </div>

      <p className="br-tip-note">{outcomeOf(node, tn)}</p>

      {/* Rendered in the reader's own locale from an instant — a tournament that runs for days is
          watched from more than one timezone, and a server wall clock would be wrong for most of it. */}
      {node.status === 'pending' && node.scheduled_at && (
        <p className="br-tip-note">{tn('dueAt', { when: new Date(node.scheduled_at).toLocaleString() })}</p>
      )}

      {node.status === 'finished' && node.match_id && (
        <p className="br-tip-cta">{tn('watchHint')}</p>
      )}
    </div>
  )
}

function TipPlayer({ p, score, seed, won, bye }: {
  p: TournamentUser | null
  score: number | null
  seed: number | undefined
  won: boolean
  bye?: boolean
}) {
  const tn = useTranslations('tournaments.node')
  const cc = isCountryCode(p?.country) ? p!.country!.toUpperCase() : null

  return (
    <div className={`br-tip-p${won ? ' is-won' : ''}`}>
      <span
        className="br-ava"
        style={p?.avatar_url ? { backgroundImage: `url(${JSON.stringify(p.avatar_url)})` } : undefined}
        aria-hidden="true"
      >
        {initial(p?.username)}
      </span>
      <span className="br-tip-p-id">
        <span className="br-tip-p-name">{p?.username ?? (bye ? '—' : tn('tbd'))}</span>
        <span className="br-tip-p-meta">
          {seed != null && tn('seedN', { n: seed })}
          {seed != null && cc ? ' · ' : ''}
          {cc && countryName(cc, 'en') !== cc ? countryName(cc, 'en') : cc}
        </span>
      </span>
      {score != null && <span className="br-tip-p-score">{score}</span>}
    </div>
  )
}

/* ───────────────────────── helpers ───────────────────────── */

const isTerminal = (s: BracketNode['status']) =>
  s === 'finished' || s === 'walkover' || s === 'bye' || s === 'void'

/** The outcome in words. A bye and a walkover reach the same result from opposite facts — say which. */
function outcomeOf(node: BracketNode, tn: (k: string, v?: Record<string, string | number>) => string): string {
  switch (node.status) {
    case 'bye': return tn('tipBye')
    case 'walkover': return tn('tipWalkover')
    case 'in_progress': return tn('tipLive')
    case 'ready': return tn('tipReady')
    case 'void': return tn('tipVoid')
    case 'finished': return tn('tipFinished')
    default: return tn('tipPending')
  }
}

/** First character of a username, for the avatar fallback. Never a blank circle. */
function initial(username: string | null | undefined): string {
  const c = username?.trim()?.[0]
  return c ? c.toUpperCase() : '·'
}

/**
 * Named by DEPTH, exactly like the match-length ladder, so it reads right at every field size. It
 * reuses `tournaments.rounds`, the namespace the public bracket page already fills — two names for
 * the same round is how one tournament ends up called different things on two of its own pages.
 */
function RoundName({ round, rounds }: { round: number; rounds: number }) {
  const t = useTranslations('tournaments.rounds')
  if (round >= rounds) return <>{t('final')}</>
  if (round === rounds - 1) return <>{t('semis')}</>
  if (round === rounds - 2) return <>{t('quarters')}</>
  return <>{t('other', { n: round })}</>
}
