import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { listGameMatches, sunToTrx, type MatchFilter, type MatchRow } from '@/lib/admin/games'
import { num, ago, fmtDateTime } from '../../ui'
import { MatchesToolbar, PresenceProbe, SeatDot } from './MatchesToolbar'

/** Seats only have a connection to report while the match is actually being played. */
const RUNNING = new Set(['matched', 'staking', 'in_progress'])

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Game matches · Admin · MY CLOVER', robots: { index: false, follow: false } }

const STATUS_LABEL: Record<string, string> = {
  open_challenge: 'Waiting', matched: 'Matched', staking: 'Staking', in_progress: 'Playing',
  finished: 'Finished', adjudicating: 'Disputed', voided: 'Voided', cancelled: 'Cancelled',
}

const RESULT_LABEL: Record<string, string> = {
  normal: 'win', gammon: 'gammon', backgammon: 'backgammon', timeout: 'on time',
  resign: 'resigned', forfeit_abandon: 'abandoned', void: 'void',
}

function Player({ p }: { p: { id: string | null; username: string | null; displayName: string | null } | null }) {
  if (!p) return <span className="muted">—</span>
  const label = p.displayName || p.username || (p.id ? p.id.slice(0, 8) : '—')
  return p.id
    ? <Link className="adm-tlink" href={`/admin/users/${p.id}`}>{label}</Link>
    : <span>{label}</span>
}

function Stake({ row }: { row: MatchRow }) {
  if (row.stakeSun === 0) return <span className="muted">free</span>
  return (
    <span style={{ color: 'var(--gold)', fontWeight: 600 }}>
      {sunToTrx(row.stakeSun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX
    </span>
  )
}

/**
 * /admin/games/matches — live ops, the adjudication queue and recent history in one list.
 *
 * They are one screen and not three because they are one question asked at different moments: what is
 * this match, who is in it, is there money on it, and can it still move. The filter chips change the
 * `where`, nothing else.
 *
 * The "connected" column is the one thing here that does not come from Postgres — presence is the API
 * process's own socket table (see AdminGamesController) — so it is filled in client-side after the page
 * renders rather than blocking the server render on an API call that may be a restart away from empty.
 */
export default async function GameMatchesPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; q?: string; page?: string }>
}) {
  await requireCapability('games.view')
  const sp = await searchParams
  const filter = (['live', 'disputed', 'open', 'recent', 'all'].includes(sp.filter || '') ? sp.filter : 'live') as MatchFilter
  const page = Math.max(1, Number(sp.page) || 1)
  const { rows, total, perPage, counts } = await listGameMatches({ filter, search: sp.q || '', page })

  const pages = Math.max(1, Math.ceil(total / perPage))
  const qs = (next: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams()
    const merged = { filter, q: sp.q, page, ...next }
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== '' && !(k === 'page' && v === 1)) p.set(k, String(v))
    return `/admin/games/matches${p.toString() ? `?${p}` : ''}`
  }

  return (
    <>
      <Link href="/admin/games" className="adm-back">← Back to games</Link>
      <header className="adm-head">
        <div>
          <h1>Matches</h1>
          <p>Live ops, the adjudication queue and recent history</p>
        </div>
      </header>

      <MatchesToolbar filter={filter} q={sp.q || ''} counts={counts} />

      <div className="adm-panel">
        <div className="adm-panel-h">
          <h3>
            {filter === 'live' ? 'In progress' : filter === 'disputed' ? 'Awaiting a verdict'
              : filter === 'open' ? 'Open challenges' : filter === 'recent' ? 'Recently ended' : 'All matches'}
          </h3>
          <span>{num(total)}</span>
        </div>

        {rows.length === 0 ? (
          <div className="adm-empty">
            {filter === 'disputed'
              ? 'Nothing is disputed — the queue is empty 🍃'
              : filter === 'live'
                ? 'No match is being played right now 🍃'
                : 'Nothing here yet 🍃'}
          </div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr>
                <th>Match</th><th>Players</th><th>Status</th>
                <th style={{ textAlign: 'right' }}>Stake</th>
                <th style={{ textAlign: 'right' }}>Plies</th>
                <th>Last activity</th><th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/games/matches/${r.id}`}>
                      {r.id.slice(0, 8)}
                    </Link>
                    <div className="muted" style={{ fontSize: '.72rem' }}>{r.gameSlug}</div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '.35rem', fontSize: '.8rem' }}>
                      <SeatDot matchId={r.id} userId={r.playerA.id} live={RUNNING.has(r.status)} />
                      <Player p={r.playerA} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '.35rem', fontSize: '.8rem' }}>
                      <SeatDot matchId={r.id} userId={r.playerB?.id ?? null} live={RUNNING.has(r.status)} />
                      <Player p={r.playerB} />
                    </div>
                  </td>
                  <td>
                    <span className={`adm-pill gm-${r.status}`}>{STATUS_LABEL[r.status] || r.status}</span>
                    {r.resultKind && <div className="muted" style={{ fontSize: '.72rem', marginTop: '.15rem' }}>{RESULT_LABEL[r.resultKind] || r.resultKind}</div>}
                    {r.recoveredAt && <div className="muted" style={{ fontSize: '.72rem' }} title="Rebuilt from its own transcript by the recovery sweep">rebuilt</div>}
                  </td>
                  <td className="num"><Stake row={r} /></td>
                  <td className="num">{num(r.plyCount)}</td>
                  <td className="muted" title={fmtDateTime(r.updatedAt)}>{ago(r.updatedAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <Link className="adm-tlink" href={`/admin/games/matches/${r.id}`}>Inspect →</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {pages > 1 && (
          <div className="adm-pager">
            <span className="adm-pgnow">Page {page} of {pages}</span>
            <div className="adm-pager-btns">
              <Link className={`adm-pgbtn ${page <= 1 ? 'disabled' : ''}`} href={qs({ page: Math.max(1, page - 1) })}>← Prev</Link>
              <Link className={`adm-pgbtn ${page >= pages ? 'disabled' : ''}`} href={qs({ page: Math.min(pages, page + 1) })}>Next →</Link>
            </div>
          </div>
        )}
      </div>

      {/* Presence is the API's in-memory socket table, so it is polled rather than rendered. */}
      <PresenceProbe matchIds={rows.filter((r) => RUNNING.has(r.status)).map((r) => r.id)} />
    </>
  )
}
