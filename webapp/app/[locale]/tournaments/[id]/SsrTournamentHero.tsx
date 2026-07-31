import { getTranslations } from 'next-intl/server'
import type { Tournament, TournamentEntry } from '@/lib/games/tournaments'
import { playedForSun, trxLabel } from '@/lib/games/tournament-display'

/**
 * The server-rendered above-the-fold block for /tournaments/[id] — the real HTML a crawler (or a
 * first paint before JS) sees. Once the client tree mounts it adds `ssr-hydrated` to <html>, which
 * flips this to display:none and the live bracket takes over with no duplicated content.
 *
 * Deliberately STATIC: title, host, status, field, pool, champion. No countdown, no relative time,
 * nothing that would differ between the server's clock and the reader's — that is what makes it safe
 * to render here at all. The bracket itself is not repeated: a 1023-node tree rendered twice would
 * double the HTML for no crawler benefit, and the round-by-round detail is what the live component is
 * for. What a crawler needs is what this page IS, and the champion when there is one.
 */
export default async function SsrTournamentHero({ t, entries, lp }: {
  t: Tournament
  entries: TournamentEntry[]
  lp: string
}) {
  const tr = await getTranslations('tournaments')
  const pool = playedForSun(t)
  const champion = entries.find((e) => e.placement === 1)?.user ?? null

  return (
    <div className="ssr-hero tp-head" style={{ display: 'block' }}>
      <p className="tp-eyebrow">
        <a href={`${lp}/games`}>{tr('crumbs.games')}</a>
        {' · '}
        <a href={`${lp}/tournaments`}>{tr('crumbs.tournaments')}</a>
      </p>

      <h1>{t.title}</h1>

      {t.creator?.username && (
        <p className="tp-sub">
          {tr('detail.hostedBy')} <a href={`${lp}/u/${t.creator.username}`}>@{t.creator.username}</a>
        </p>
      )}

      <p className="tp-sub">
        {tr(`status.${t.status}`)}
        {' · '}
        <b>{t.entries_confirmed} / {t.capacity}</b> {tr('facts.field')}
        {pool > 0 && <> {' · '}<b>{trxLabel(pool)} TRX</b> {tr('facts.prizePool')}</>}
        {t.is_free && <> {' · '}{tr('facts.free')}</>}
      </p>

      {t.description && <p className="tp-desc">{t.description}</p>}

      {t.status === 'finished' && champion?.username && (
        <p className="tp-sub">
          <b>{tr('champion.label')}:</b>{' '}
          <a href={`${lp}/u/${champion.username}`}>@{champion.username}</a>
        </p>
      )}

      <p className="tp-sub">
        <a href={`${lp}/verify/tournament/${t.id}`}>{tr('verify.cta')} →</a>
      </p>
    </div>
  )
}
