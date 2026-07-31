import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { gamesHubJsonLd } from '@/lib/seo/jsonld'
import { getPublicRegistry } from '@/lib/games/public'
import { listPublicTournaments } from '@/lib/games/tournaments-public'
import { canPlay, gameName, gameDescription, stakeRangeLabel, rakePercent } from '@/lib/games/registry'
import SsrBoard from '@/components/games/backgammon/SsrBoard'
import GameCard from '@/components/games/GameCard'
import GamesChrome from './GamesChrome'
import '@/components/games/game-card.css'
import './games.css'

/**
 * /games — the public hub. Games Phase 8.
 *
 * ⚠️ **100% server components, zero client components — and that is what lets the body `await`.**
 * A server page that fetches in its body keeps its client siblings inside the same streaming
 * boundary, and this app's async next-intl root layout never finishes hydrating them: a blank screen
 * with no console error. `/browse` reached the same conclusion first; the hero board here is the
 * server-rendered `SsrBoard` for exactly this reason.
 *
 * ⚠️ **Route shape.** `/games` is the PUBLIC prefix; the authed table lives at `/play/backgammon`.
 * They deliberately share no prefix, because `proxy.ts` matches localized public routes by prefix and
 * returns BEFORE the auth check — an authed route under `/games/` would be served with no guard.
 *
 * Visibility is not decided here. The registry is fetched with no credentials, so the API answers as
 * it would answer a crawler: a dark section comes back empty and this page 404s. There is no branch
 * in this file that could show a hidden game, because it never receives one.
 *
 * Copy is English-only for now; the 22-locale pass is Phase 9. The page lives under `[locale]`
 * anyway, for the canonical + hreflang cluster — the same arrangement `/how-it-works` uses.
 */

export const revalidate = 60

const TITLE = 'Games — play backgammon for free or for TRX'
const DESCRIPTION =
  'Play live backgammon on MY CLOVER, free or for a TRX stake, with provably-fair dice you can ' +
  'recompute yourself. Server-authoritative rules, a public verification page for every finished ' +
  'match, and stakes that settle on-chain.'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const registry = await getPublicRegistry()
  const alternates = localizedAlternates(locale, '/games')

  // A dark section must not be indexed, and must not be describable from its own <head> either.
  if (registry.games.length === 0) {
    return { title: 'Not found', robots: { index: false, follow: false } }
  }

  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates,
    openGraph: { title: TITLE, description: DESCRIPTION, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
  }
}

export default async function GamesHubPage() {
  const registry = await getPublicRegistry()
  // Empty means either the master switch is off or every game is hidden from guests. Both are "there
  // is nothing here", which is 404 — not an empty page that confirms a section exists.
  if (registry.games.length === 0) notFound()

  const lp = localePrefix(await getLocale())
  const games = registry.games
  // Tournaments Phase 5: offer the link only when a logged-out visitor can actually reach the
  // section. `listPublicTournaments` asks the API with no credentials, so a dark surface returns
  // nothing and this hub never announces it.
  const hasTournaments = (await listPublicTournaments()).length > 0

  return (
    <>
      <JsonLd
        data={gamesHubJsonLd(games.map((g) => ({
          slug: g.slug,
          name: gameName(g, 'en'),
          description: gameDescription(g, 'en'),
        })))}
      />

      <GamesChrome lp={lp} current="hub" showTournaments={hasTournaments}>
        <section className="gx-hero">
          <div className="gx-hero-copy">
            <p className="gx-eyebrow">Games on MY CLOVER</p>
            <h1>
              Play for real, <em>prove it was fair</em>
            </h1>
            <p className="gx-lede">
              Skill games against real people — free, or for a stake in TRX. The dice are committed
              before they are rolled and anchored to a blockchain block that had not been mined yet, so
              nobody can shop for a good seed. Every finished match gets a public page where anyone can
              recompute the whole thing.
            </p>
            <div className="gx-cta-row">
              <a className="gx-btn gx-btn-primary" href="/register" data-umami-event="games-hub-register">
                Create an account
              </a>
              <a className="gx-btn gx-btn-ghost" href={`${lp}/how-it-works`}>How MY CLOVER works</a>
            </div>
            <p className="gx-fineprint">
              Playing needs an account. Anyone can look — and anyone, account or not, can verify a
              finished match.
            </p>
          </div>
          <div className="gx-hero-board">
            <SsrBoard ariaLabel="A backgammon board in its opening position" />
          </div>
        </section>

        {/* The card is `components/games/GameCard`, the same component the signed-in hub at /play
            draws — so the tile someone clicks before registering is the tile they meet again after.
            The art is `cover_image_url` from the registry row: a new game arrives with its own
            picture by being a row, and a row with no picture gets a designed fallback rather than a
            hole. */}
        <section className="gx-section">
          <h2>Available now</h2>
          <div className="gc-grid">
            {games.map((g) => (
              <GameCard
                key={g.id}
                href={`${lp}/games/${g.slug}`}
                name={gameName(g, 'en')}
                description={gameDescription(g, 'en')}
                icon={g.icon}
                cover={g.cover_image_url}
                badge={
                  g.staking
                    ? { label: 'Free & staked', tone: 'live' }
                    : g.free_play
                      ? { label: 'Free play', tone: 'free' }
                      : { label: 'Coming soon', tone: 'soon' }
                }
                facts={[
                  { label: 'Players', value: '2' },
                  ...(g.staking
                    ? [
                        { label: 'Stakes', value: stakeRangeLabel(g) },
                        { label: 'House cut', value: `${rakePercent(g)}%` },
                      ]
                    : []),
                ]}
                cta={canPlay(g) ? 'Read more and play' : 'Read more'}
                umamiEvent={`games-hub-card-${g.slug}`}
              />
            ))}

            <div className="gc-soon">
              <span className="gc-soon-mark" aria-hidden="true">✦</span>
              <h3>More games are coming</h3>
              <p>The same rules apply to every one of them: two people, a server that decides, and a result anyone can recompute.</p>
            </div>
          </div>
        </section>

        <section className="gx-section">
          <h2>Why this is different</h2>
          <div className="gx-grid3">
            <div className="gx-tile">
              <h3>The dice are checkable</h3>
              <p>
                Before the first roll the server publishes a hash of its secret seed and pins the match
                to a future blockchain block. It cannot change its mind afterwards, and it cannot
                pre-compute a favourable seed either — that would mean simulating a block nobody has
                mined. Both players also contribute their own seed.
              </p>
            </div>
            <div className="gx-tile">
              <h3>The server decides, not your browser</h3>
              <p>
                Every roll, every legal move and every clock tick is computed on the server by one rules
                engine. Your browser draws the board and asks; a client that requests something illegal
                is refused rather than trusted. That is the whole anti-cheat foundation.
              </p>
            </div>
            <div className="gx-tile">
              <h3>Only the clock takes a game away</h3>
              <p>
                Losing your connection never loses a match by itself. Your reserve time absorbs the
                drop, and if it falls while you are on roll there is a one-time grace floor. A match
                that cannot be finished is voided and both stakes go straight back.
              </p>
            </div>
          </div>
        </section>
      </GamesChrome>
    </>
  )
}
