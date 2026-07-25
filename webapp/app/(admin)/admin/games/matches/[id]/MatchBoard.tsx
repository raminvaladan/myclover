'use client'

import { useMemo } from 'react'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { parseGame, pipCount } from '@/lib/games/backgammon-board'

/**
 * The stored position, drawn with the real table (Games Phase 7).
 *
 * Read-only in the strongest sense available: no `onPointClick`, no `legalTargets`, no dice handed in.
 * The board component is a pure presenter — it holds no game and decides no rules — so an inspector
 * that passes it nothing interactive genuinely cannot move a checker.
 *
 * The canonical string is parsed with the SAME parser the public verifier uses. If it throws, the
 * failure is reported rather than swallowed: a board that quietly renders the opening position for an
 * unreadable state is how an operator ends up voiding the wrong match.
 */
export default function MatchBoard({
  canonical, clock, playerA, playerB,
}: {
  canonical: string
  clock: any
  playerA: string
  playerB: string
}) {
  const parsed = useMemo(() => {
    try {
      return { game: parseGame(canonical), error: null as string | null }
    } catch (e) {
      return { game: null, error: (e as Error)?.message || 'The stored position could not be parsed.' }
    }
  }, [canonical])

  if (!parsed.game) {
    return (
      <div className="adm-warn">
        <b>This position cannot be drawn.</b> {parsed.error} The transcript below is still authoritative —
        the recovery sweep rebuilds from it, and a match it cannot rebuild is voided rather than guessed at.
      </div>
    )
  }

  const g = parsed.game
  // camelCase because every jsonb a match writes goes through GameJson's single naming policy.
  const reserveA = Number(clock?.reserveMsA)
  const reserveB = Number(clock?.reserveMsB)

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '.6rem', marginBottom: '.6rem' }}>
        <span className="adm-statusline">
          <b>{playerA}</b> (A) · pip {pipCount(g.board, 'a')} · off {g.board.off.a}
          {Number.isFinite(reserveA) && <> · reserve {Math.round(reserveA / 1000)}s</>}
        </span>
        <span className="adm-statusline">
          <b>{playerB}</b> (B) · pip {pipCount(g.board, 'b')} · off {g.board.off.b}
          {Number.isFinite(reserveB) && <> · reserve {Math.round(reserveB / 1000)}s</>}
        </span>
      </div>

      {/* Always shown from A's seat: an operator comparing two matches needs one fixed orientation,
          unlike a player, who must never be asked to read their own board upside-down. */}
      <BackgammonBoard board={g.board} viewer="a" turn={g.over ? null : g.turn} />

      <p className="adm-statusline" style={{ marginTop: '.6rem' }}>
        Drawn from player A’s seat. Ply {g.ply} · {g.over ? `over — ${g.winner ?? '?'} wins${g.result ? ` (${g.result})` : ''}` : `${g.turn} to play`}.
      </p>
    </>
  )
}
