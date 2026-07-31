import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { localePrefix } from '@/i18n/config'
import { localizedAlternates } from '@/lib/seo/hreflang'
import JsonLd from '@/components/seo/JsonLd'
import { gameJsonLd, faqSectionJsonLd } from '@/lib/seo/jsonld'
import { SITE_URL } from '@/lib/site'
import { getPublicGame, getPublicLobby, type PublicLobby } from '@/lib/games/public'
import { listPublicTournaments } from '@/lib/games/tournaments-public'
import { gameName, gameDescription, stakeRangeLabel, rakePercent, stakeTerms, sunToTrx, type GameSummary } from '@/lib/games/registry'
import SsrBoard from '@/components/games/backgammon/SsrBoard'
import GamesChrome from '../GamesChrome'
import '../games.css'

/**
 * /games/[slug] — the public landing page for one game. Games Phase 8.
 *
 * ⚠️ Same two rules as the hub, for the same reasons: the body may `await` because there is no client
 * component holding page data (see `games/page.tsx`), and this route is under `/games`, which shares
 * no prefix with the authed table at `/play/…` — `proxy.ts` matches localized public paths by prefix
 * and returns before the auth check.
 *
 * The page is a `[slug]` route rather than a hard-coded `/games/backgammon` because the registry is
 * data: chess arrives as a row, not as a new file. Anything the registry does not show a guest 404s
 * here, which is the same answer the API gives — a hidden game is reported absent, never forbidden.
 *
 * Copy is English-only; the 22-locale pass is Phase 9. It still lives under `[locale]` for the
 * canonical + hreflang cluster.
 */

export const revalidate = 60

type Params = { params: Promise<{ locale: string; slug: string }> }

/** Copy that is specific to a game lives here, keyed by slug; everything else is registry-driven. */
const RULES: Record<string, { blurb: string; steps: { h: string; p: string }[] }> = {
  backgammon: {
    blurb:
      'Backgammon is a race. You and your opponent each have fifteen checkers travelling in opposite ' +
      'directions around twenty-four points, and the first to bring all fifteen home and bear them off ' +
      'wins. The dice decide how far you may move; you decide what to do with them, which is why it is a ' +
      'game of skill played with random numbers rather than a game of chance.',
    steps: [
      { h: 'Roll and move', p: 'Each turn you roll two dice and move checkers that many points forward. Doubles are played twice — four moves, not two. If only one die can legally be played, you must play the higher one.' },
      { h: 'Hit and re-enter', p: 'A point holding a single enemy checker is a blot. Land on it and that checker goes to the bar and must re-enter from the start before its owner may do anything else. Two or more of your checkers make a point the opponent cannot land on.' },
      { h: 'Bear off', p: 'Once all fifteen of your checkers are in your home board you begin bearing them off. First player to remove all fifteen wins — and if the loser has borne none off it is a gammon, or a backgammon if they still have a checker on the bar.' },
      { h: 'The clock', p: 'Every turn has free thinking time; overrun it and you spend from a reserve bank. Run the reserve out and you lose on time. Losing your connection never loses a game by itself.' },
    ],
  },
}

async function load(slug: string): Promise<{
  game: GameSummary
  lobby: PublicLobby | null
  /** Tournaments Phase 5. Empty whenever the surface is dark — this cannot see one. */
  tournaments: { id: string; title: string; status: string }[]
} | null> {
  const game = await getPublicGame(slug)
  if (!game) return null
  const [lobby, tournaments] = await Promise.all([
    getPublicLobby(slug),
    listPublicTournaments(slug),
  ])
  return {
    game,
    lobby,
    tournaments: tournaments.map((t) => ({ id: t.id, title: t.title, status: t.status })),
  }
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, slug } = await params
  const game = await getPublicGame(slug)

  // Not visible to a guest ⇒ not describable either. noindex is what keeps a dark section out of the
  // index even though the response body will still be a 200 (this app's async root layout streams the
  // shell before notFound() could set a status).
  if (!game) return { title: 'Not found', robots: { index: false, follow: false } }

  const name = gameName(game, 'en')
  const title = `${name} — play free or for TRX, with provably-fair dice`
  const description = gameDescription(game, 'en').slice(0, 300)
  const alternates = localizedAlternates(locale, `/games/${slug}`)

  // The card art doubles as the link preview. It is authored at 1.91:1 — the OG ratio — so the same
  // file serves both, and a `summary_large_image` card finally has a large image to show. A game with
  // no art in its row simply ships no image rather than a placeholder nobody chose.
  const cover = absolute(game.cover_image_url)
  const images = cover ? [{ url: cover, width: 1400, height: 733, alt: name }] : undefined

  return {
    title,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical as string, type: 'website', siteName: 'MY CLOVER', images },
    twitter: { card: 'summary_large_image', title, description, images: cover ? [cover] : undefined },
  }
}

/** Registry art may be a site-relative path or a full URL; link previews need it absolute. */
function absolute(url: string | null): string | null {
  if (!url) return null
  return /^https?:\/\//i.test(url) ? url : `${SITE_URL}${url.startsWith('/') ? '' : '/'}${url}`
}

const num = (n: number) => n.toLocaleString('en-US')
const trx = (sun: number) => `${sunToTrx(sun).toLocaleString('en-US', { maximumFractionDigits: 6 })} TRX`

export default async function GameLandingPage({ params }: Params) {
  const { slug } = await params
  const loaded = await load(slug)
  if (!loaded) notFound()
  const { game, lobby, tournaments } = loaded

  const lp = localePrefix(await getLocale())
  const name = gameName(game, 'en')
  const rules = RULES[slug]

  // Worked example at the minimum stake, computed with the SAME function the table and the settlement
  // SQL agree on — so the number on a marketing page cannot drift from the number a player is paid.
  const terms = game.staking && game.min_stake_sun > 0 ? stakeTerms(game.min_stake_sun, game.rake_bps) : null

  const faq: { q: string; a: string }[] = [
    {
      q: `Do I need an account to play ${name.toLowerCase()}?`,
      a: 'Yes — playing requires a MY CLOVER account, and every registered user can play. There is no application, no tier and no quota. Watching and verifying finished matches need no account at all.',
    },
    {
      q: 'How do I know the dice are fair?',
      a: 'Before the first roll the server publishes a SHA-256 hash of its secret seed and pins the match to a TRON block that has not been produced yet. It cannot change the seed afterwards without the hash failing, and it cannot pick a favourable one in advance because that would mean simulating a block nobody has mined. Both players add their own seed. When the match ends the seed is published and anyone can recompute every roll.',
    },
    {
      q: 'What happens if I lose my connection?',
      a: 'Nothing, by itself. Only the clock decides a game. Your reserve time absorbs a disconnect, and if you drop while it is your turn with almost no reserve left, a one-time grace floor gives you thirty seconds to come back. A match the server cannot finish is voided and both stakes are returned in full.',
    },
    ...(game.staking
      ? [
          {
            q: 'How does staking work?',
            a: `Both players put up the same stake, currently ${stakeRangeLabel(game)}. Nothing moves while you play: the stake is held in place in your own wallet. When the match ends, exactly one transfer happens — from the loser's wallet — because the winner's stake never left theirs. The platform takes ${rakePercent(game)}% of the pot. A voided match costs no transfer at all.`,
          },
          {
            q: 'When am I actually paid?',
            a: 'The result and the accounting are written in the same database transaction as the final move, so there is no window where a match is over but unsettled. The coin itself arrives once the blockchain confirms the transfer, which normally takes about a minute — and the table says which of the two has happened rather than blurring them.',
          },
        ]
      : []),
    {
      q: 'Is this gambling?',
      a: 'Backgammon is a game of skill played with dice: the same rolls in better hands win more often. Staked play is offered where it is lawful for the player, and free play is always available. Never stake more than you are willing to lose.',
    },
  ]

  const crumbs = [
    { name: 'Home', url: `${SITE_URL}/` },
    { name: 'Games', url: `${SITE_URL}/games` },
    { name, url: `${SITE_URL}/games/${slug}` },
  ]

  return (
    <>
      <JsonLd data={gameJsonLd({ slug, name, description: gameDescription(game, 'en'), playable: game.playable })} />
      <JsonLd data={faqSectionJsonLd(faq, crumbs)} />

      <GamesChrome lp={lp} current="game" showTournaments={tournaments.length > 0}>
        <section className="gx-hero">
          <div className="gx-hero-copy">
            <p className="gx-eyebrow">
              <a href={`${lp}/games`} style={{ color: 'inherit' }}>Games</a> · {name}
            </p>
            <h1>{name} you can <em>check</em></h1>
            <p className="gx-lede">{gameDescription(game, 'en')}</p>
            <div className="gx-cta-row">
              <a className="gx-btn gx-btn-primary" href="/register" data-umami-event="games-landing-register">
                {game.staking ? 'Create an account to play' : 'Create a free account'}
              </a>
              {lobby?.latest_verifiable_match && (
                <a className="gx-btn gx-btn-ghost" href={`${lp}/verify/game/${lobby.latest_verifiable_match}`}>
                  Verify a real match
                </a>
              )}
            </div>
            <p className="gx-fineprint">
              {game.staking
                ? `Free play is always available. Stakes run ${stakeRangeLabel(game)} and settle on-chain.`
                : 'Free play only right now — staking is not open on this game.'}
            </p>
          </div>
          {/* The game's own art when the row has it, and the server-rendered board when it does not.
              Both are static markup — no client component, so the body above may keep awaiting. */}
          <div className="gx-hero-board">
            {game.cover_image_url
              ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  className="gx-hero-art"
                  src={game.cover_image_url}
                  alt={`${name} on MY CLOVER`}
                  width={1400}
                  height={733}
                />
              )
              : <SsrBoard ariaLabel={`A ${name.toLowerCase()} board in its opening position`} />}
          </div>
        </section>

        {/* ── the lobby teaser: counts only, nobody is named ── */}
        {lobby && (
          <section className="gx-section">
            <h2>Right now</h2>
            <div className="gx-stats">
              <div className={`gx-stat ${lobby.open_challenges > 0 ? 'gx-stat-live' : ''}`}>
                <div className="gx-stat-v">{num(lobby.open_challenges)}</div>
                <div className="gx-stat-l">waiting for an opponent</div>
              </div>
              <div className={`gx-stat ${lobby.in_progress > 0 ? 'gx-stat-live' : ''}`}>
                <div className="gx-stat-v">{num(lobby.in_progress)}</div>
                <div className="gx-stat-l">matches in progress</div>
              </div>
              <div className="gx-stat">
                <div className="gx-stat-v">{num(lobby.players_24h)}</div>
                <div className="gx-stat-l">players in the last 24h</div>
              </div>
              <div className="gx-stat">
                <div className="gx-stat-v">{num(lobby.matches_total)}</div>
                <div className="gx-stat-l">matches played</div>
              </div>
            </div>
            <p className="gx-fineprint">
              Counts only — we never publish who is playing or what any individual match is worth.
            </p>
          </section>
        )}

        {/* ── tournaments (Tournaments Phase 5) ──
            Present only when a logged-out visitor can actually reach them. This is what stops every
            bracket page being an orphan: a crawler walks /games → /games/backgammon → a tournament →
            its finished matches, with no account anywhere on that path. The copy is English like the
            rest of this page (its 22-locale pass is the Games section's own phase); the tournament
            pages it links to ARE localised. */}
        {tournaments.length > 0 && (
          <section className="gx-section">
            <h2>Tournaments</h2>
            <p className="gx-lede" style={{ marginBottom: '1.1rem' }}>
              A creator sets the terms and the field plays a knockout bracket that was drawn from a
              seed committed before the deciding TRON block existed. Watch any of it without an
              account — the bracket, the live scores, and every finished match replayed move by move.
            </p>
            <div className="gx-grid3">
              {tournaments.slice(0, 6).map((t) => (
                <a className="gx-tile" key={t.id} href={`${lp}/tournaments/${t.id}`} style={{ textDecoration: 'none' }}>
                  <h3>{t.title}</h3>
                  <p>{t.status === 'running' ? 'Live now' : t.status === 'registration' ? 'Taking entries' : t.status}</p>
                </a>
              ))}
            </div>
            <div className="gx-cta-row" style={{ marginTop: '1.1rem' }}>
              <a className="gx-btn gx-btn-ghost" href={`${lp}/tournaments`}>All tournaments</a>
            </div>
          </section>
        )}

        {/* ── provably fair ── */}
        <section className="gx-section">
          <h2>How the dice are proven fair</h2>
          <div className="gx-steps">
            <div className="gx-step">
              <h3>The server commits before it rolls</h3>
              <p>
                When two players are matched, the server generates a secret seed and publishes{' '}
                <strong>SHA-256 of it</strong>. It can no longer change its mind: any other seed produces
                a different hash.
              </p>
            </div>
            <div className="gx-step">
              <h3>…and pins the match to a block nobody has mined</h3>
              <p>
                A hash alone would not stop the server generating a thousand seeds beforehand, simulating
                each and committing to the one it liked. So the commitment also names a{' '}
                <strong>future TRON block height</strong>. You cannot simulate what depends on a block
                that does not exist yet.
              </p>
            </div>
            <div className="gx-step">
              <h3>Both players add their own seed</h3>
              <p>
                Each side contributes a client seed, so no single party — including the platform —
                supplies all the randomness. Every roll is an HMAC over those inputs and the roll number.
              </p>
            </div>
            <div className="gx-step">
              <h3>Anyone can recompute it afterwards</h3>
              <p>
                When the match ends the seed is published and the whole game gets a permanent public
                page: every roll re-derived, every move replayed through the rules, every position hash
                rebuilt — <strong>in your own browser</strong>, with no account.{' '}
                {lobby?.latest_verifiable_match
                  ? <a href={`${lp}/verify/game/${lobby.latest_verifiable_match}`}>See a real one →</a>
                  : 'The first finished match will be linked here.'}
              </p>
            </div>
          </div>
          <div className="gx-callout">
            <div className="tag">One detail we are proud of</div>
            <p>
              Turning random bytes into a die is where fairness quietly dies: 256 is not a multiple of
              six, so the naive <code>byte % 6</code> makes low faces about 0.4% likelier. We{' '}
              <strong>discard</strong> the bytes that would skew it instead. Nobody would ever notice —
              which is exactly why it had to be right.
            </p>
          </div>
        </section>

        {/* ── rules primer ── */}
        {rules && (
          <section className="gx-section">
            <h2>The rules, in ninety seconds</h2>
            <p className="gx-lede" style={{ marginBottom: '1.1rem' }}>{rules.blurb}</p>
            <div className="gx-grid3">
              {rules.steps.map((s) => (
                <div className="gx-tile" key={s.h}>
                  <h3>{s.h}</h3>
                  <p>{s.p}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ── stakes ── */}
        {game.staking && terms && (
          <section className="gx-section">
            <h2>Playing for a stake</h2>
            <div className="gx-grid3">
              <div className="gx-tile">
                <h3>Nothing moves while you play</h3>
                <p>
                  Your stake stays in your own wallet, held in place so it cannot be spent elsewhere.
                  There is no platform balance to top up and nothing to withdraw afterwards.
                </p>
              </div>
              <div className="gx-tile">
                <h3>One transfer, from the loser</h3>
                <p>
                  When the match ends, the winner keeps their own stake and receives the loser&rsquo;s,
                  minus the house cut. Sending the winner&rsquo;s own coin out and back would only burn
                  network fees.
                </p>
              </div>
              <div className="gx-tile">
                <h3>A void costs nothing</h3>
                <p>
                  If a match cannot be completed it is voided: both holds are released and no transfer
                  ever happens, because nothing had moved in the first place.
                </p>
              </div>
            </div>
            <div className="gx-callout">
              <div className="tag">Worked example</div>
              <p>
                At the minimum stake of <strong>{trx(game.min_stake_sun)}</strong> each, the pot is{' '}
                <strong>{trx(terms.potSun)}</strong>. The house takes {rakePercent(game)}% —{' '}
                <strong>{trx(terms.rakeSun)}</strong> — and the chain takes{' '}
                <strong>{trx(terms.networkFeeSun)}</strong> to move the coin, so the winner is left
                holding <strong>{trx(terms.netSun)}</strong>. Their own stake never leaves their wallet;
                what actually travels is the loser&rsquo;s. Stakes run {stakeRangeLabel(game)}.
              </p>
            </div>
          </section>
        )}

        {/* ── FAQ ── */}
        <section className="gx-section">
          <h2>Questions</h2>
          <div className="gx-faq">
            {faq.map((f) => (
              <div className="gx-faq-item" key={f.q}>
                <h3>{f.q}</h3>
                <p>{f.a}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="gx-section">
          <div className="gx-callout" style={{ marginTop: 0 }}>
            <div className="tag">Ready</div>
            <p style={{ marginBottom: '1rem' }}>
              {game.staking
                ? `Create an account to play ${name.toLowerCase()} — free, or for a stake between ${stakeRangeLabel(game)}.`
                : `Create an account to play ${name.toLowerCase()} for free.`}
            </p>
            <a className="gx-btn gx-btn-primary" href="/register" data-umami-event="games-landing-register-footer">
              Create an account
            </a>
          </div>
        </section>
      </GamesChrome>
    </>
  )
}
