'use client'

/**
 * MY CLOVER — a player's own backgammon record (Games Phase 9).
 *
 * Two things a player wants after a session: how they are doing, and the game they want to look at
 * again. So this is a tally and a list, and nothing else.
 *
 * ── What this page deliberately does NOT compute ─────────────────────────────────────────────────
 * Not the win rate's inputs, not the net TRX, not whether a match can be verified. All four arrive
 * from the API already decided. That matters most for `netSun`: it is the one number a player will
 * check against their wallet, and a browser that derived it from stake and payout would be a second
 * implementation of the settlement arithmetic — which is exactly the thing Phase 5 went to some
 * trouble to have only one of. The percentage below is the single exception, and it is a division.
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useFormatter, useTranslations } from 'next-intl'
import Avatar from '@/components/ui/Avatar'
import { matchApi, type HistoryMatch, type PlayerStats } from '@/lib/games/game-connection'
import './history.css'

const SLUG = 'backgammon'
const PAGE = 20

const trx = (sun: number) => (sun / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })

export default function HistoryClient() {
  const t = useTranslations('games')
  const format = useFormatter()

  const [stats, setStats] = useState<PlayerStats | null>(null)
  const [matches, setMatches] = useState<HistoryMatch[]>([])
  const [total, setTotal] = useState(0)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        // Both at once: they are independent reads and the page needs both before it is worth drawing.
        const [s, h] = await Promise.all([matchApi.stats(SLUG), matchApi.history(SLUG, PAGE, 0)])
        if (!alive) return
        setStats(s)
        setMatches(h?.matches ?? [])
        setTotal(h?.total ?? 0)
        setPhase('ready')
      } catch {
        if (alive) setPhase('error')
      }
    })()
    return () => { alive = false }
  }, [])

  const loadMore = useCallback(async () => {
    setLoadingMore(true)
    try {
      const more = await matchApi.history(SLUG, PAGE, matches.length)
      if (more) {
        // Concatenated by offset. Two pages cannot overlap because the ordering key (finished_at) is
        // fixed for a match the moment it ends, and this list holds only matches that have ended.
        setMatches((prev) => [...prev, ...more.matches])
        setTotal(more.total)
      }
    } catch {
      /* leave what is already on screen — a failed page 2 must not empty page 1 */
    } finally {
      setLoadingMore(false)
    }
  }, [matches.length])

  const rate = stats && stats.played > 0 ? Math.round((stats.won / stats.played) * 100) : 0

  return (
    <div className="gh-shell">
      <header className="gh-head">
        <div>
          <h1 className="gh-title">{t('history.title')}</h1>
          <p className="gh-sub">{t('history.subtitle')}</p>
        </div>
        <Link className="gh-btn" href="/play/backgammon">{t('history.backToTable')}</Link>
      </header>

      {phase === 'error' && <p className="gh-empty">{t('history.error')}</p>}

      {phase === 'ready' && stats && (
        <section className="gh-stats" aria-label={t('stats.heading')}>
          <Tile n={String(stats.played)} label={t('stats.played')} />
          <Tile n={String(stats.won)} label={t('stats.won')} />
          <Tile n={String(stats.lost)} label={t('stats.lost')} />
          <Tile n={`${rate}%`} label={t('stats.winRate')} />
          {stats.stakedPlayed > 0 && (
            <>
              <Tile n={String(stats.stakedPlayed)} label={t('stats.stakedPlayed')} />
              <Tile
                n={`${stats.netSun >= 0 ? '+' : '−'}${trx(Math.abs(stats.netSun))}`}
                label={t('stats.netTrx')}
                tone={stats.netSun >= 0 ? 'up' : 'down'}
              />
            </>
          )}
          {stats.voided > 0 && <Tile n={String(stats.voided)} label={t('stats.voided')} />}
        </section>
      )}

      {phase === 'ready' && matches.length === 0 && (
        <div className="gh-none">
          <p className="gh-empty">{t('history.none')}</p>
          <Link className="gh-btn gh-btn-primary" href="/play/backgammon">{t('history.playFirst')}</Link>
        </div>
      )}

      {matches.length > 0 && (
        <ul className="gh-list">
          {matches.map((m) => (
            <Row key={m.matchId} match={m} format={format} />
          ))}
        </ul>
      )}

      {matches.length > 0 && matches.length < total && (
        <button className="gh-btn gh-more" onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? t('history.loading') : t('history.loadMore', { shown: matches.length, total })}
        </button>
      )}
    </div>
  )
}

function Tile({ n, label, tone }: { n: string; label: string; tone?: 'up' | 'down' }) {
  return (
    <div className="gh-tile">
      <span className={`gh-tile-n ${tone ?? ''}`}>{n}</span>
      <span className="gh-tile-l">{label}</span>
    </div>
  )
}

/**
 * One match.
 *
 * The outcome has THREE states and they are drawn differently, because a voided match is not a loss:
 * the stakes went back and nothing was decided. Folding it into "lost" would be a small lie told to
 * every player whose opponent's connection died.
 */
function Row({ match, format }: { match: HistoryMatch; format: ReturnType<typeof useFormatter> }) {
  const t = useTranslations('games')
  const who = match.opponent?.displayName || match.opponent?.username || t('lobby.someone')
  const outcome = match.won === null ? 'none' : match.won ? 'won' : 'lost'
  const when = new Date(match.finishedAt ?? match.startedAt ?? match.createdAt)

  return (
    <li className={`gh-row ${outcome}`}>
      <span className={`gh-flag ${outcome}`} aria-hidden="true" />

      <Avatar src={match.opponent?.avatarUrl} name={who} size={38} />

      <div className="gh-row-main">
        <span className="gh-row-who">
          {t('history.versus', { name: who })}
        </span>
        <span className="gh-row-meta">
          {t(`history.outcome.${outcome}`)}
          {match.resultKind && ` · ${t(`result.${resultToken(match.resultKind)}`)}`}
          {` · ${t('history.plies', { count: match.plyCount })}`}
        </span>
      </div>

      <div className="gh-row-money">
        {match.stakeSun > 0 ? (
          <>
            <span className={`gh-net ${match.netSun > 0 ? 'up' : match.netSun < 0 ? 'down' : ''}`}>
              {match.netSun > 0 ? '+' : match.netSun < 0 ? '−' : ''}{trx(Math.abs(match.netSun))} TRX
            </span>
            <span className="gh-stake">{t('history.stake', { amount: trx(match.stakeSun) })}</span>
          </>
        ) : (
          <span className="gh-stake">{t('lobby.free')}</span>
        )}
      </div>

      <div className="gh-row-when">
        <time dateTime={when.toISOString()}>{format.dateTime(when, { dateStyle: 'medium' })}</time>
      </div>

      <div className="gh-row-actions">
        {match.verifiable ? (
          <Link className="gh-btn gh-btn-sm" href={`/play/backgammon/history/${match.matchId}`}>
            {t('history.watch')}
          </Link>
        ) : (
          <span className="gh-stake">{t('history.noReplay')}</span>
        )}
      </div>
    </li>
  )
}

/**
 * The DB stores `forfeit_abandon`; the copy calls it `forfeit`. Mapped here rather than adding a
 * locale key with an underscore in it — and anything unrecognised falls back to `over`, so a result
 * kind added later shows a sentence instead of a missing-message error in 22 languages.
 */
function resultToken(kind: string): string {
  switch (kind) {
    case 'normal':
    case 'gammon':
    case 'backgammon':
    case 'resign':
    case 'timeout':
      return kind
    case 'forfeit_abandon':
      return 'forfeit'
    default:
      return 'over'
  }
}
