'use client'

/**
 * MY CLOVER — the Games hub a signed-in player lands on.
 *
 * ── It asks; it does not know ────────────────────────────────────────────────────────────────────
 * Which games exist for this person is decided in three places already (the RLS policies,
 * `GamesService`'s SQL, and `lib/games/registry.ts` for rendering) and this is not a fourth. It calls
 * `GET /api/v1/games` **with the browser's own token**, so an admin previewing a dark section sees it
 * and nobody else does, and a game flipped live from `/admin/games` appears on the next load with
 * nothing to deploy. The failure direction is the same as everywhere else in this section: an
 * unreachable API renders "nothing here", never a half-open door.
 *
 * ── Why the counts are fetched separately, and why their failure is silent ──────────────────────
 * `/api/v1/games/{slug}/lobby` is the anonymous, counts-only view the public landing page already
 * uses — nobody is named and no match is priced. It is decoration on this page: a card whose live
 * line never arrives is still a complete card, so a rejected lobby call leaves that one line out and
 * nothing else changes.
 */

import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import GameCard from '@/components/games/GameCard'
import { useDarkDashboard } from '../useDarkDashboard'
import {
  EMPTY_REGISTRY, canPlay, gameDescription, gameName, rakePercent, stakeRangeLabel,
  type GameSummary, type GamesRegistry,
} from '@/lib/games/registry'
import '@/components/games/game-card.css'
import './hub.css'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

/** Counts only — the same payload `lib/games/public.ts` reads for the logged-out landing page. */
interface LobbyCounts {
  open_challenges: number
  in_progress: number
  players_24h: number
}

type Load = 'loading' | 'ready'

export default function PlayHubClient() {
  const t = useTranslations('games.hub')
  const locale = useLocale()
  const [registry, setRegistry] = useState<GamesRegistry>(EMPTY_REGISTRY)
  const [counts, setCounts] = useState<Record<string, LobbyCounts>>({})
  const [phase, setPhase] = useState<Load>('loading')

  // This page paints its own deep forest, which leaves the dashboard header's dark icons invisible.
  useDarkDashboard()

  useEffect(() => {
    let alive = true

    ;(async () => {
      let games: GameSummary[] = []
      try {
        const { data: { session } } = await createClient().auth.getSession()
        const res = await fetch(`${API}/api/v1/games`, {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          cache: 'no-store',
        })
        if (res.ok) {
          const payload = (await res.json()) as GamesRegistry
          games = payload.games ?? []
          if (alive) setRegistry(payload)
        }
      } catch {
        /* leaves EMPTY_REGISTRY in place — see the header */
      }
      if (!alive) return
      setPhase('ready')

      // Counts come after the cards are already on screen, one request per playable game. A game you
      // cannot start has nothing live to report, so it is not asked.
      await Promise.all(games.filter(canPlay).map(async (g) => {
        try {
          const res = await fetch(`${API}/api/v1/games/${encodeURIComponent(g.slug)}/lobby`, { cache: 'no-store' })
          if (!res.ok || !alive) return
          const lobby = (await res.json()) as LobbyCounts
          if (alive) setCounts((prev) => ({ ...prev, [g.slug]: lobby }))
        } catch {
          /* the live line is decoration; its absence must not mark the card broken */
        }
      }))
    })()

    return () => { alive = false }
  }, [])

  const games = registry.games

  return (
    <div className="hub">
      <div className="hub-in">
        <header className="hub-head">
          <span className="hub-mark" aria-hidden="true"><IconDice /></span>
          <div>
            <h1 className="hub-title">{t('title')}</h1>
            <p className="hub-lede">{t('lede')}</p>
          </div>
        </header>

        {phase === 'loading' && (
          <div className="gc-grid" aria-hidden="true">
            <div className="hub-skel" /><div className="hub-skel" />
          </div>
        )}

        {phase === 'ready' && games.length === 0 && (
          <div className="hub-empty">
            <span aria-hidden="true">🎲</span>
            <h2>{t('emptyTitle')}</h2>
            <p>{t('emptyBody')}</p>
          </div>
        )}

        {phase === 'ready' && games.length > 0 && (
          <>
            <div className="gc-grid">
              {games.map((g) => (
                <GameCard
                  key={g.id}
                  href={canPlay(g) ? `/play/${g.slug}` : undefined}
                  name={gameName(g, locale)}
                  description={gameDescription(g, locale)}
                  icon={g.icon}
                  cover={g.cover_image_url}
                  badge={badgeFor(g, t)}
                  facts={factsFor(g, t)}
                  now={canPlay(g) ? liveLine(counts[g.slug], t) : null}
                  cta={canPlay(g) ? t('ctaPlay') : t('ctaSoon')}
                  umamiEvent={`play-hub-${g.slug}`}
                />
              ))}

              {/* Honest about the shape of the section without naming a game that does not exist. */}
              <div className="gc-soon">
                <span className="gc-soon-mark" aria-hidden="true">✦</span>
                <h3>{t('moreTitle')}</h3>
                <p>{t('moreBody')}</p>
              </div>
            </div>

            <section className="hub-trust">
              <div className="hub-trust-tile">
                <h3>{t('trust1Title')}</h3>
                <p>{t('trust1Body')}</p>
              </div>
              <div className="hub-trust-tile">
                <h3>{t('trust2Title')}</h3>
                <p>{t('trust2Body')}</p>
              </div>
              <div className="hub-trust-tile">
                <h3>{t('trust3Title')}</h3>
                <p>{t('trust3Body')}</p>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  )
}

/* ───────────────────────── card inputs ───────────────────────── */

type T = ReturnType<typeof useTranslations<'games.hub'>>

/**
 * The badge states the two derived flags the API sends, not the raw status — `staking` and
 * `free_play` are the server's reading of what a status MEANS, and re-deriving that here is how a
 * fifth status would one day be shown wrong.
 */
function badgeFor(g: GameSummary, t: T) {
  if (g.staking) return { label: t('badgeStaked'), tone: 'live' as const }
  if (g.free_play) return { label: t('badgeFree'), tone: 'free' as const }
  return { label: t('badgeSoon'), tone: 'soon' as const }
}

function factsFor(g: GameSummary, t: T) {
  const facts = [{ label: t('factPlayers'), value: '2' }]
  if (g.staking) {
    facts.push({ label: t('factStakes'), value: stakeRangeLabel(g) })
    facts.push({ label: t('factRake'), value: `${rakePercent(g)}%` })
  }
  return facts
}

/**
 * One line of truth about the game right now. "Somebody is waiting" is the only state worth
 * highlighting, because it is the only one where arriving means playing immediately.
 */
function liveLine(c: LobbyCounts | undefined, t: T) {
  if (!c) return null
  if (c.open_challenges > 0) return { text: t('nowWaiting', { count: c.open_challenges }), hot: true }
  if (c.in_progress > 0) return { text: t('nowPlaying', { count: c.in_progress }), hot: false }
  return { text: t('nowIdle'), hot: false }
}

function IconDice() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="15.5" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  )
}
