'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { flagClass, isCountryCode } from '@/lib/countries'
import type { BracketNode, TournamentBracket, TournamentUser } from '@/lib/games/tournaments'

/**
 * The knockout tree. Rebuilt 2026-08-01 from a list-of-lists into an actual bracket.
 *
 * ── What was wrong with the old one ──────────────────────────────────────────────────────────────
 * Columns of small boxes with no lines between them. A bracket's entire job is to show that THESE
 * two people played and the winner went on to face THAT one, and a tree with no edges says none of
 * it — the reader has to reconstruct the topology by counting rows. It also gave the player who is
 * actually IN the tournament a weaker view than the public spectator page, which at least had a
 * round selector and a search.
 *
 * ── How the connectors work, because it is not obvious ───────────────────────────────────────────
 * Each round is a flex column with `justify-content: space-around` and every match `flex: 1`, over
 * one shared height. That alone makes the alignment exact and needs no measurement: round 1's four
 * matches centre at 12.5 / 37.5 / 62.5 / 87.5 % of the height, and round 2's two centre at 25 / 75 %
 * — which are precisely the midpoints of their feeding pairs. The geometry falls out of the layout
 * rather than being computed, so it stays correct at 8 players and at 1024.
 *
 * Two pieces draw the edges:
 *   • the FEEDING match's `::after` — a horizontal line out of its right edge, half the gap long
 *   • the RECEIVING match's `.br-join` — a vertical line in the middle of the gap spanning 25–75 %
 *     of its own box (= exactly its two feeders' centres), plus a short horizontal into its card
 * Nothing measures a DOM node, so there is no resize observer and nothing to go stale.
 *
 * ── Mobile ───────────────────────────────────────────────────────────────────────────────────────
 * Below 900px the tree becomes ONE round at a time, chosen by the chips, and the connectors are
 * hidden — a connector to a column that is not on screen is a line to nowhere. Same decision the
 * public bracket page made, for the same reason.
 */
export default function Bracket({ tree, meId }: { tree: TournamentBracket; meId: string | null }) {
  const tr = useTranslations('tournaments.room')
  // Memoised, not a bare `?? []`. A fresh array literal is a new dependency identity on every
  // render, which re-runs the useMemo below every time and quietly undoes it — the same note
  // `PublicBracketClient` already carries, and eslint catches it here for the same reason.
  const rounds = useMemo(() => tree.rounds ?? [], [tree])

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

      <div className="br-scroll">
        <div className="br">
          {rounds.map((r, i) => (
            <div
              className={`br-round${r.round === shown ? ' is-active' : ''}${i > 0 ? ' has-feeders' : ''}`}
              key={r.round}
            >
              <h3 className="br-round-name"><RoundName round={r.round} rounds={rounds.length} /></h3>
              <div className="br-col">
                {r.nodes.map((n) => (
                  <Match key={n.slot} node={n} meId={meId} hasFeeders={i > 0} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

/* ───────────────────────── one match ───────────────────────── */

function Match({ node, meId, hasFeeders }: {
  node: BracketNode
  meId: string | null
  hasFeeders: boolean
}) {
  const tn = useTranslations('tournaments.node')
  const mine = !!meId && (node.player_a?.id === meId || node.player_b?.id === meId)
  const decided = !!node.winner || node.status === 'bye' || node.status === 'walkover'

  return (
    <div className={`br-m br-m-${node.status}${mine ? ' is-mine' : ''}`}>
      {/* The incoming edge. Only rounds past the first have one, and it is a real element rather
          than a pseudo because it carries two strokes — the vertical spanning its feeders and the
          short horizontal into this card. */}
      {hasFeeders && <i className={`br-join${decided ? ' is-done' : ''}`} aria-hidden="true" />}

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
          already shows its scores and its winner; repeating "finished" under them is noise. */}
      {node.status !== 'finished' && (
        <span className="br-m-tag">
          {node.status === 'bye' ? tn('bye')
            : node.status === 'walkover' ? tn('walkover')
            : node.status === 'in_progress' ? <><i className="br-live" />{tn('live')}</>
            : node.status === 'ready' ? tn('ready')
            : node.status === 'void' ? tn('void')
            : tn('upcoming', { n: node.match_to })}
        </span>
      )}
    </div>
  )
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

/* ───────────────────────── helpers ───────────────────────── */

const isTerminal = (s: BracketNode['status']) =>
  s === 'finished' || s === 'walkover' || s === 'bye' || s === 'void'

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
