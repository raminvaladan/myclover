'use client'

/**
 * MY CLOVER — the furniture around the backgammon table: the two player chips, the settings menu and
 * the card that ends a game.
 *
 * These are the parts a player looks at when they are NOT looking at the board, which is most of the
 * time in a two-minute-per-move game. They are kept out of the board component on purpose: the board
 * is a pure presenter of a position, and none of this is a position.
 */

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import Avatar from '@/components/ui/Avatar'
import type { Side } from '@/lib/games/backgammon-board'

/* ═══════════════════════ the player chip ═══════════════════════ */

/**
 * Who is in a seat, and whether it is their turn.
 *
 * ── The turn indicator is a ring around the avatar, and that is the whole point ──────────────────
 * A player's eyes are on the board, and the board is the one place a turn indicator must NOT be — a
 * glowing edge or a tinted cloth competes with the checkers for the same attention. So the signal
 * lives on the face: a dashed ring that rotates around whoever is on roll. It is unmistakable in
 * peripheral vision, it costs the board nothing, and it answers "whose turn" and "who are they" in one
 * glance instead of two.
 *
 * It never rests on colour or motion alone: the chip also carries the word, and the clock beside it
 * only runs for the seat that is thinking.
 */
export function PlayerChip({
  name, avatarUrl, side, you, present, onRoll, won, clock, urgent, pip, compact = false,
}: {
  name: string
  avatarUrl?: string | null
  /** Which checkers they are playing — the pill under the name. */
  side: Side
  you: boolean
  present: boolean
  onRoll: boolean
  won: boolean
  /** Pre-formatted, because who owns the arithmetic of a server-authoritative clock is not this. */
  clock: { text: string; reserve: boolean } | null
  urgent: boolean
  pip: number
  compact?: boolean
}) {
  const t = useTranslations('games')

  return (
    <div className={`tc-chip ${onRoll ? 'on-roll' : ''} ${compact ? 'compact' : ''}`}>
      <div className="tc-face">
        <Avatar src={avatarUrl} name={name} size={compact ? 38 : 52} />
        {/* Two rings: a static track and a rotating dashed one. Drawn as SVG rather than a dashed
            border so the gaps are even and the rotation is about the true centre. */}
        {onRoll && (
          <svg className="tc-ring" viewBox="0 0 100 100" aria-hidden="true">
            <circle className="tc-ring-track" cx="50" cy="50" r="45" />
            <circle className="tc-ring-live" cx="50" cy="50" r="45" />
          </svg>
        )}
        <span className={`tc-presence ${present ? 'on' : 'off'}`} title={present ? t('table.connected') : t('table.disconnected')} />
      </div>

      <div className="tc-who">
        <span className="tc-name">{name}</span>
        <span className="tc-tags">
          <span className={`tc-colour ${side === 'a' ? 'light' : 'dark'}`}>
            <i aria-hidden="true" />
            {side === 'a' ? t('table.colourLight') : t('table.colourDark')}
          </span>
          {you && <span className="tc-you">{t('table.youTag')}</span>}
          {won && <span className="tc-won">{t('table.wonTag')}</span>}
        </span>
      </div>

      <div className="tc-nums">
        {clock && (
          <span className={`tc-clock ${urgent ? 'urgent' : ''} ${onRoll ? 'live' : ''}`}>
            {clock.reserve && <i className="tc-clock-flag">+</i>}{clock.text}
          </span>
        )}
        <span className="tc-pip">{t('table.pip', { count: pip })}</span>
      </div>
    </div>
  )
}

/* ═══════════════════════ the settings menu ═══════════════════════ */

export interface MenuSwitch {
  key: string
  icon: React.ReactNode
  label: string
  note: string
  on: boolean
  set: (on: boolean) => void
}

/**
 * A sheet over the board: scrim, panel, a heading with a way back.
 *
 * One implementation for the settings and for the money-and-dice panel, because they are the same
 * gesture — "show me something that is not the game, then get out of the way" — and two sheets that
 * dismiss differently is the kind of small inconsistency a player feels without being able to name.
 */
export function Sheet({
  open, onClose, title, children,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)

  // Escape closes, and focus moves into the sheet so a keyboard is not left behind on the board.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    panel.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="tc-scrim" onClick={onClose} role="presentation">
      <div
        ref={panel}
        className="tc-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tc-sheet-head">
          <button className="tc-back" onClick={onClose} aria-label={title}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <h2>{title}</h2>
        </div>
        {children}
      </div>
    </div>
  )
}

/**
 * The table's settings.
 *
 * A sheet rather than a rail, because every one of these is set once and then forgotten — a permanent
 * strip of switches beside a board is four controls competing with the game for the whole match in
 * exchange for four taps a player makes in their first minute.
 */
export function TableMenu({
  open, onClose, switches, onResign, canResign,
}: {
  open: boolean
  onClose: () => void
  switches: MenuSwitch[]
  onResign: () => void
  canResign: boolean
}) {
  const t = useTranslations('games')

  return (
    <Sheet open={open} onClose={onClose} title={t('menu.title')}>
      <ul className="tc-switches">
          {switches.map((s) => (
            <li key={s.key}>
              <span className="tc-sw-icon" aria-hidden="true">{s.icon}</span>
              <span className="tc-sw-text">
                <span className="tc-sw-label">{s.label}</span>
                <span className="tc-sw-note">{s.note}</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={s.on}
                aria-label={s.label}
                className={`tc-toggle ${s.on ? 'on' : ''}`}
                onClick={() => s.set(!s.on)}
              >
                <i />
              </button>
            </li>
          ))}
        </ul>

      {canResign && (
        <button className="tc-resign" onClick={() => { onClose(); onResign() }}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="tc-flag">
            <path d="M5 21V4m0 0h11l-2 4 2 4H5" />
          </svg>
          {t('table.resign')}
        </button>
      )}
    </Sheet>
  )
}

/* ═══════════════════════ the end of a game ═══════════════════════ */

export interface ResultSummary {
  won: boolean
  /** Already-translated headline reason — "on time", "a gammon", … */
  reason: string
  me: { name: string; avatarUrl?: string | null }
  them: { name: string; avatarUrl?: string | null } | null
  /** Rows of the summary table: a label and a value, both already formatted. */
  rows: { label: string; value: string; strong?: boolean }[]
  verifyHref: string | null
  matchId: string
}

/**
 * What a finished game says.
 *
 * <b>Every number here is one this platform can prove.</b> The obvious model to copy shows a
 * performance rating, an error count and a blunder count — figures that come from a bot evaluating
 * every position. There is no such bot here, so there are no such figures: an invented "World Class
 * (0.00)" would be the single most dishonest pixel on a site whose whole argument is that you can
 * recompute what it tells you. What is shown instead is what was actually recorded — the result, the
 * money, the length of the game — and a link to the page where the dice can be checked.
 */
export function ResultCard({
  summary, onPlayAgain, onClose, canPlayAgain, busy,
}: {
  summary: ResultSummary
  onPlayAgain: () => void
  onClose: () => void
  canPlayAgain: boolean
  busy: boolean
}) {
  const t = useTranslations('games')

  return (
    <div className="tc-scrim" role="presentation">
      <div className="tc-result" role="dialog" aria-modal="true" aria-label={summary.won ? t('result.victory') : t('result.defeat')}>
        <button className="tc-close" onClick={onClose} aria-label={t('menu.close')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>

        <div className={`tc-verdict ${summary.won ? 'win' : 'lose'}`}>
          <h2>{summary.won ? t('result.victory') : t('result.defeat')}</h2>
          <p>{summary.reason}</p>
        </div>

        <div className="tc-versus">
          <Seatling player={summary.me} winner={summary.won} />
          <span className="tc-versus-v" aria-hidden="true">·</span>
          {summary.them && <Seatling player={summary.them} winner={!summary.won} flip />}
        </div>

        <dl className="tc-summary">
          {summary.rows.map((r) => (
            <div key={r.label} className={r.strong ? 'strong' : ''}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>

        <div className="tc-result-actions">
          <Link className="tc-btn ghost" href={`/play/backgammon/history/${summary.matchId}`}>
            <svg viewBox="0 0 24 24" aria-hidden="true" className="tc-ico">
              <path d="M4 20V10m5 10V4m5 16v-7m5 7V8" />
            </svg>
            {t('result.review')}
          </Link>
          {canPlayAgain && (
            <button className="tc-btn solid" onClick={onPlayAgain} disabled={busy}>
              {t('result.playAgain')}
            </button>
          )}
        </div>

        {summary.verifyHref && (
          <a className="tc-verify" href={summary.verifyHref} target="_blank" rel="noopener">
            {t('fair.verify')} ↗
          </a>
        )}
      </div>
    </div>
  )
}

function Seatling({
  player, winner, flip = false,
}: {
  player: { name: string; avatarUrl?: string | null }
  winner: boolean
  flip?: boolean
}) {
  const t = useTranslations('games')
  return (
    <div className={`tc-seatling ${flip ? 'flip' : ''}`}>
      <div className="tc-seatling-face">
        <Avatar src={player.avatarUrl} name={player.name} size={46} />
        {winner && <span className="tc-crown">{t('result.winnerTag')}</span>}
      </div>
      <span className="tc-seatling-name">{player.name}</span>
    </div>
  )
}
