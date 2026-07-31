import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { getGamesOverview } from '@/lib/admin/games'
import { num } from '../ui'
import GamesRegistryClient from './GamesRegistryClient'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Games · Admin · MY CLOVER', robots: { index: false, follow: false } }

/**
 * /admin/games — the Games control room (Games Phase 7).
 *
 * This page is the one Ramin asked for by name: until it existed, every switch in the Games section was
 * a SQL statement typed against production. All three of them live here now — the section master
 * switch, each game's status, and per-group visibility — plus the stake bounds, the rake and the
 * fair-play knobs.
 *
 * The page is a server component that reads with the service-role client and hands plain data to a
 * client editor. Nothing is written here: every mutation goes through `gateAction`, so an admin holding
 * `games.manage` at the `approval` level files a request instead of changing production, and the audit
 * log records who asked.
 */
export default async function GamesAdminPage() {
  const { access } = await requireCapability('games.view')
  const { settings, games, readiness } = await getGamesOverview()
  const canManage = canSee(access, 'games.manage')

  // What an operator needs to know before touching anything: is the section actually reachable, and is
  // there anything on fire. Both are computed from the live rows, never from a status the panel wrote.
  const anyPlayable = games.some((g) => g.status === 'free_only' || g.status === 'live')
  const anyStaking = games.some((g) => g.status === 'live')
  const sectionLive = settings.enabled && anyPlayable

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Games</h1>
          <p>Registry, visibility and the fair-play knobs for the whole Games section</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
          <Link href="/admin/games/matches" className="adm-actbtn">🎲 Matches</Link>
          <Link href="/admin/games/tournaments" className="adm-actbtn">🏆 Tournaments</Link>
          <Link href="/admin/games/finance" className="adm-actbtn">◈ Finance</Link>
          <Link href="/admin/games/metrics" className="adm-actbtn">📈 Metrics</Link>
          <Link href="/admin/games/board" className="adm-actbtn">⛶ Board preview</Link>
        </div>
      </header>

      {/* The one-line answer to "can anybody play right now?", stated from the switches themselves. */}
      <div className={sectionLive ? 'adm-ok' : 'adm-warn'} style={{ marginBottom: '1rem' }}>
        {sectionLive ? (
          <>
            <b>The Games section is LIVE.</b> {anyStaking ? 'Staked play is available on at least one game.' : 'Free play only — no game is set to `live`.'}
          </>
        ) : (
          <>
            <b>The Games section is DARK.</b>{' '}
            {!settings.enabled
              ? 'The master switch is off, so nobody but an admin can see or start a game.'
              : 'The master switch is on, but no game is set to free play or live.'}
          </>
        )}
      </div>

      {readiness.disputes > 0 && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>{num(readiness.disputes)} disputed {readiness.disputes === 1 ? 'match is' : 'matches are'} waiting for a verdict</b> — stakes stay held until one is given.{' '}
          <Link href="/admin/games/matches?filter=disputed" className="adm-tlink">Open the queue →</Link>
        </div>
      )}
      {readiness.ledgerProblems > 0 && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>{num(readiness.ledgerProblems)} {readiness.ledgerProblems === 1 ? 'match does' : 'matches do'} not balance</b> — the settlement audit found money it cannot explain.{' '}
          <Link href="/admin/games/finance" className="adm-tlink">Open finance →</Link>
        </div>
      )}

      <GamesRegistryClient
        settings={settings}
        games={games}
        readiness={readiness}
        canManage={canManage}
      />
    </>
  )
}
