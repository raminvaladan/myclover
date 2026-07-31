import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { tournamentListJsonLd } from '@/lib/seo/jsonld'
import { listPublicTournaments } from '@/lib/games/tournaments-public'
import { playedForSun, trxLabel } from '@/lib/games/tournament-display'
import GamesChrome from '../games/GamesChrome'
import '../games/games.css'
import './tournaments-public.css'

/**
 * /tournaments — every tournament a logged-out visitor may see. Tournaments Phase 5.
 *
 * Why this exists when the phase was scoped to `/tournaments/[id]`: without it every bracket page is
 * an ORPHAN, reachable only by someone who already has the link. That is the exact condition SEO
 * Phase 3 was written to fix for lotteries ("no public listing ⇒ every lottery page is an orphan"),
 * and shipping a new indexed page straight back into it would waste the phase's own SEO work. It is a
 * list, nothing more — the same reader, the same gate.
 *
 * The body may `await` here: there is no client component on this page holding page data (the only
 * client thing in the tree is the chrome's LocaleSwitcher, which holds none). That is the same rule
 * `games/page.tsx` states, and the reason `[id]/page.tsx` next door may NOT do it.
 */

export const revalidate = 30

type Params = { params: Promise<{ locale: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale } = await params
  const tr = await getTranslations({ locale, namespace: 'tournaments' })
  const title = tr('list.title')
  const description = tr('list.description')
  const alternates = localizedAlternates(locale, '/tournaments')

  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default async function PublicTournamentsPage({ params }: Params) {
  const { locale } = await params
  const lp = localePrefix(locale)
  const [tournaments, tr] = await Promise.all([
    listPublicTournaments(),
    getTranslations({ locale, namespace: 'tournaments' }),
  ])

  return (
    // The nav link is offered only when there is in fact something public to link to — the list this
    // page just fetched IS the confirmation, so there is no second call and no way to advertise a
    // dark surface.
    <GamesChrome
      lp={lp}
      current="tournaments"
      showTournaments={tournaments.length > 0}
      tournamentsLabel={tr('crumbs.tournaments')}
    >
      {tournaments.length > 0 && (
        <JsonLd data={tournamentListJsonLd(tournaments.map((t) => ({ id: t.id, title: t.title })))} />
      )}

      <header className="tp-head">
        <div className="tp-head-copy">
          <p className="tp-eyebrow">
            <a href={`${lp}/games`}>{tr('crumbs.games')}</a> · {tr('crumbs.tournaments')}
          </p>
          <h1>{tr('list.heading')}</h1>
          <p className="tp-desc">{tr('list.lede')}</p>
        </div>
      </header>

      <section className="tp-section">
        {tournaments.length === 0 ? (
          <div className="tp-empty">{tr('list.empty')}</div>
        ) : (
          <div className="tp-list">
            {tournaments.map((t) => {
              const pool = playedForSun(t)
              return (
                <a className="tp-card" key={t.id} href={`${lp}/tournaments/${t.id}`}>
                  <div className="tp-card-top">
                    <h3>{t.title}</h3>
                    <span className={`tp-pill tp-pill-${t.status}`}>{tr(`status.${t.status}`)}</span>
                  </div>
                  {t.creator?.username && (
                    <p className="tp-card-by">{tr('detail.hostedBy')} @{t.creator.username}</p>
                  )}
                  <div className="tp-card-facts">
                    <span><b>{t.entries_confirmed}/{t.capacity}</b> {tr('facts.field')}</span>
                    <span>
                      <b>{t.is_free ? tr('facts.free') : `${trxLabel(t.buy_in_sun)} TRX`}</b> {tr('facts.entry')}
                    </span>
                    {pool > 0 && <span><b>{trxLabel(pool)} TRX</b> {tr('facts.prizePool')}</span>}
                  </div>
                </a>
              )
            })}
          </div>
        )}
      </section>

      <section className="tp-section">
        <div className="tp-links">
          <a className="gx-btn gx-btn-primary gx-btn-sm" href="/register" data-umami-event="tournaments-list-register">
            {tr('playCta')}
          </a>
          <a className="gx-btn gx-btn-ghost gx-btn-sm" href={`${lp}/games/backgammon`}>{tr('crumbs.games')}</a>
        </div>
      </section>
    </GamesChrome>
  )
}
