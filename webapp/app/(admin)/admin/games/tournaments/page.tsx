import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listGameTournaments, sunToTrx, type TournamentListRow } from '@/lib/admin/games'
import { ago, fmtDateTime } from '../../ui'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Tournaments · Games · Admin · MY CLOVER', robots: { index: false, follow: false } }

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', registration: 'Entries open', drawing: 'Drawing', running: 'Playing',
  finished: 'Finished', cancelled: 'Cancelled',
}

/**
 * /admin/games/tournaments — every tournament on the platform. Tournaments Phase 7.
 *
 * The sibling of `/admin/games/matches`, and it exists for the same reason: an inspector you can only
 * reach from a ledger row is half a feature. Deliberately unfiltered and unpaged — a tournament is an
 * EVENT, not a feed. There are a handful per week where there are thousands of matches per week, and
 * a filter chip row that always says "6 of 6" is furniture.
 *
 * 🔦 It shows tournaments regardless of `games_settings.tournaments.enabled`. That switch decides what
 * MEMBERS can see; an operator has to be able to look at a dark surface, which is precisely when
 * something has gone wrong with it.
 */
export default async function AdminTournamentsPage() {
  await requireCapability('games.view')
  const rows = await listGameTournaments()

  return (
    <>
      <Link href="/admin/games" className="adm-back">← Back to games</Link>
      <header className="adm-head">
        <div>
          <h1>Tournaments</h1>
          <p className="muted">
            Creator-hosted brackets. Everything here is read-only — a tournament match is an ordinary
            match, so a verdict is given on the match inspector.
          </p>
        </div>
      </header>

      {rows.length === 0 ? (
        <div className="adm-card">
          <p className="muted" style={{ margin: 0 }}>No tournaments have been created yet.</p>
        </div>
      ) : (
        <div className="adm-card">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Tournament</th>
                <th>Host</th>
                <th>Status</th>
                <th>Format</th>
                <th>Field</th>
                <th>Entry</th>
                <th>Pool</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => <Row key={t.id} t={t} />)}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function Row({ t }: { t: TournamentListRow }) {
  const host = t.creator?.displayName || t.creator?.username || t.creator?.id?.slice(0, 8) || '—'
  return (
    <tr>
      <td>
        <Link className="adm-tlink" href={`/admin/games/tournaments/${t.id}`}>{t.title}</Link>
      </td>
      <td>
        {t.creator?.id
          ? <Link className="adm-tlink" href={`/admin/users/${t.creator.id}`}>{host}</Link>
          : <span className="muted">{host}</span>}
      </td>
      <td><span className={`adm-pill gm-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span></td>
      <td>
        {t.type === 'scheduled' ? 'Scheduled' : 'Live'}
        <span className="muted"> · {t.network}</span>
      </td>
      <td>
        {t.entriesConfirmed} / {t.capacity}
        {/* The bracket a field actually plays in is the smallest power of two ≥ the field, which is
            not the capacity whenever the tournament was undersubscribed. Show what was drawn. */}
        {t.bracketSize != null && t.bracketSize !== t.capacity && (
          <span className="muted"> · drew {t.bracketSize}</span>
        )}
      </td>
      <td>
        {t.buyInSun === 0
          ? <span className="muted">free</span>
          : <span style={{ color: 'var(--gold)', fontWeight: 600 }}>
              {sunToTrx(t.buyInSun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX
            </span>}
      </td>
      <td>
        {/* ⚠️ `prize_pool_sun` is the ADVERTISED figure. What is actually divided comes from the
            ledger, and the inspector shows both — this column is the shop window, not the till. */}
        {t.prizePoolSun === 0
          ? <span className="muted">—</span>
          : `${sunToTrx(t.prizePoolSun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX`}
      </td>
      <td title={fmtDateTime(t.finishedAt || t.registrationClosesAt || t.createdAt)}>
        {t.finishedAt
          ? <>finished {ago(t.finishedAt)}</>
          : t.registrationClosesAt
            ? <>closes {ago(t.registrationClosesAt)}</>
            : <>created {ago(t.createdAt)}</>}
      </td>
    </tr>
  )
}
