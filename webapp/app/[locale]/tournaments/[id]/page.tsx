import type { Metadata } from 'next'
import { Suspense } from 'react'
import { getTranslations } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { tournamentJsonLd } from '@/lib/seo/jsonld'
import { getPublicTournament, getPublicEntries } from '@/lib/games/tournaments-public'
import { playedForSun } from '@/lib/games/tournament-display'
import GamesChrome from '../../games/GamesChrome'
import PublicBracketClient from './PublicBracketClient'
import SsrTournamentHero from './SsrTournamentHero'
import '../../games/games.css'
import '../tournaments-public.css'

/**
 * /tournaments/[id] — the PUBLIC live bracket page, no login. Tournaments Phase 5.
 *
 * ⚠️ Nothing is awaited in the page BODY except `params`. A server page that fetches in its body
 * keeps its client sibling in the same streaming boundary, and this app's async next-intl root layout
 * never finishes hydrating it — a blank screen with no console error. `generateMetadata` is a
 * different boundary and may fetch; the body may not. The locale comes from `params`, not
 * `getLocale()`, for the same reason: one less await beside a client component.
 *
 * ⚠️ Route shape: `/tournaments` is PUBLIC marketing-side and shares no prefix with the authed
 * `/play/backgammon/tournaments`, which is what keeps `proxy.ts` from swallowing an authed route into
 * the intl middleware. Neither prefix contains the other — the same arrangement `/games` vs `/play`
 * and `/lottery` vs `/lotteries` already use.
 *
 * ⚠️ A dark surface answers 404 through the API, so this page renders "not available" rather than a
 * teaser while `games_settings.tournaments.enabled` is false. That is the intended behaviour, not a
 * bug to route around: opening the surface is an operator's decision.
 */

type Params = { params: Promise<{ locale: string; id: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, id } = await params
  const [t, tr] = await Promise.all([
    getPublicTournament(id),
    getTranslations({ locale, namespace: 'tournaments' }),
  ])

  // Unknown, draft or dark → not-found metadata. The status stays 200 (this app's async root layout
  // streams the shell before notFound() could set a header); noindex is what keeps it de-indexed.
  if (!t) return { title: tr('detail.notFoundTitle'), robots: { index: false, follow: false } }

  const title = `${t.title} — ${tr('detail.titleSuffix')}`
  const description = (t.description?.trim() || tr('detail.descriptionFallback', { players: t.capacity }))
    .slice(0, 300)
  const alternates = localizedAlternates(locale, `/tournaments/${t.id}`)

  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      url: alternates.canonical as string,
      type: 'website',
      siteName: 'MY CLOVER',
      ...(t.cover_image_url ? { images: [{ url: t.cover_image_url }] } : {}),
    },
    twitter: { card: 'summary_large_image', title, description },
  }
}

/**
 * The server-rendered snapshot, isolated inside <Suspense> so the page body stays instant and the
 * client sibling hydrates. `JsonLd` is a SIBLING of the hero rather than a child: the hero is
 * display:none after hydration, and structured data must survive that.
 */
async function Hero({ id, locale, lp }: { id: string; locale: string; lp: string }) {
  const t = await getPublicTournament(id)
  if (!t) return null
  const [entries, tr] = await Promise.all([
    getPublicEntries(t.id),
    getTranslations({ locale, namespace: 'tournaments' }),
  ])
  const champion = entries.find((e) => e.placement === 1)?.user ?? null

  return (
    <>
      <JsonLd
        data={tournamentJsonLd({
          id: t.id,
          title: t.title,
          description: t.description,
          status: t.status,
          creatorUsername: t.creator?.username ?? null,
          buyInTrx: t.buy_in_sun / 1_000_000,
          prizePoolTrx: playedForSun(t) / 1_000_000,
          capacity: t.capacity,
          entriesConfirmed: t.entries_confirmed,
          startsAt: t.starts_at,
          registrationClosesAt: t.registration_closes_at,
          finishedAt: t.finished_at,
          championUsername: champion?.username ?? null,
          championName: null,
          labels: {
            home: tr('crumbs.home'),
            games: tr('crumbs.games'),
            tournaments: tr('crumbs.tournaments'),
          },
        })}
      />
      <SsrTournamentHero t={t} entries={entries} lp={lp} />
    </>
  )
}

export default async function PublicTournamentPage({ params }: Params) {
  const { locale, id } = await params
  const lp = localePrefix(locale)

  // ⚠️ `showTournaments` is passed unconditionally here, and only here: reaching this page at all
  // means the visitor already followed a tournament link, so the back-link to the list gives nothing
  // away. Confirming it properly would need an await in this body — the one thing this page may not
  // do. The label is deliberately not translated for the same reason (no await); it is chrome, and
  // the page's own content is fully localised.
  return (
    <GamesChrome lp={lp} current="tournaments" showTournaments>
      <Suspense fallback={null}>
        <Hero id={id} locale={locale} lp={lp} />
      </Suspense>
      <PublicBracketClient id={id} lp={lp} />
    </GamesChrome>
  )
}
