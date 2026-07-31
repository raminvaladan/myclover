import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { getGamesFinance, getLedgerSubjects, sunToTrx } from '@/lib/admin/games'
import { Kpi, Bars, num, trx as trxFmt, fmtDateTime } from '../../ui'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Games finance · Admin · MY CLOVER', robots: { index: false, follow: false } }

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  lock: svg(<><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>),
  cash: svg(<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>),
  chart: svg(<><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /></>),
  clock: svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
}

const KIND_LABEL: Record<string, string> = {
  stake_lock: 'stake held', payout: 'payout', rake: 'rake', refund: 'refund',
  // Tournaments Phase 4. Absent, these rendered as an EMPTY pill — a money row on an admin screen
  // saying nothing at all, which is worse than an ugly one.
  tournament_entry: 'buy-in', tournament_prize: 'prize', tournament_creator_fee: 'host fee',
  tournament_rake: 'rake', tournament_refund: 'entry returned',
}
const KIND_PILL: Record<string, string> = {
  stake_lock: 'sealed', payout: 'active', rake: 'drawing', refund: 'refunded',
  tournament_entry: 'sealed', tournament_prize: 'active', tournament_creator_fee: 'active',
  tournament_rake: 'drawing', tournament_refund: 'refunded',
}

/**
 * /admin/games/finance — where the games money is, and whether it adds up.
 *
 * Everything here is read from `game_ledger` and `game_settlement_audit()` rather than recomputed from
 * stakes. That is the point: `settle_game_match` and `refund_game_match` assert
 * Σ(locks) = Σ(payout + rake + refund) before they commit, so the ledger is the row the invariant was
 * checked against — and the audit function exists to catch anything that reached the tables WITHOUT
 * going through them. A screen that re-derived the numbers would agree with itself and prove nothing.
 */
export default async function GamesFinancePage() {
  await requireCapability('games.view')
  const f = await getGamesFinance()
  const subjectOf = await getLedgerSubjects(f.recent.map((l) => l.id))

  return (
    <>
      <Link href="/admin/games" className="adm-back">← Back to games</Link>
      <header className="adm-head">
        <div>
          <h1>Games finance</h1>
          <p>Escrow holds, rake earned and the settlement audit — {f.networkLabel}</p>
        </div>
      </header>

      {f.problems.length > 0 && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>{num(f.problems.length)} {f.problems.length === 1 ? 'match does' : 'matches do'} not balance.</b> The invariant is
          asserted at write time, so anything listed below reached the tables without going through the settlement
          functions.
        </div>
      )}

      <div className="adm-kpis">
        <Kpi label="Stakes still held" value={trxFmt(sunToTrx(f.outstandingHoldsSun))} unit=" TRX" icon={IC.lock}
          sub={<>{num(f.outstandingHoldCount)} open {f.outstandingHoldCount === 1 ? 'hold' : 'holds'}</>} gold={f.outstandingHoldsSun > 0} />
        <Kpi label="Rake — all time" value={trxFmt(sunToTrx(f.rakeAllTimeSun))} unit=" TRX" icon={IC.cash} gold />
        <Kpi label="Rake — last 30 days" value={trxFmt(sunToTrx(f.rake30dSun))} unit=" TRX" icon={IC.chart} />
        <Kpi label="Awaiting confirmation" value={num(f.settlingCount)} icon={IC.clock}
          sub="settled in the ledger, not yet in a block" gold={f.settlingCount > 0} />
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Rake per day</h3><span>30 days · TRX</span></div>
        <Bars data={f.rakeSeries} gold />
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Settlement audit</h3>
          <span className={f.problems.length === 0 ? 'adm-pill active' : 'adm-pill cancelled'}>
            {f.problems.length === 0 ? 'clean' : `${f.problems.length} to explain`}
          </span>
        </div>
        {f.problems.length === 0 ? (
          <div className="adm-empty">
            Every staked match balances — locks equal payout + rake + refund 🍃
          </div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Match</th><th>Status</th><th>Problem</th><th style={{ textAlign: 'right' }}>Locked</th><th style={{ textAlign: 'right' }}>Disbursed</th></tr>
            </thead>
            <tbody>
              {f.problems.map((p) => (
                <tr key={p.matchId}>
                  <td><Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/games/matches/${p.matchId}`}>{p.matchId.slice(0, 8)}</Link></td>
                  <td><span className={`adm-pill gm-${p.status}`}>{p.status.replace(/_/g, ' ')}</span></td>
                  <td style={{ color: 'var(--err)' }}>{p.problem}</td>
                  <td className="num">{sunToTrx(p.lockedSun).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td>
                  <td className="num">{sunToTrx(p.disbursedSun).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          This is <code>game_settlement_audit()</code>, run live. An empty result is the healthy answer and the
          expected one — the equality it checks is asserted inside <code>settle_game_match</code> and
          <code> refund_game_match</code> before either commits.
        </p>
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Tournament money</h3>
          <span className={f.tournamentProblems.length === 0 ? 'adm-pill active' : 'adm-pill cancelled'}>
            {f.tournamentProblems.length === 0 ? 'clean' : `${f.tournamentProblems.length} to explain`}
          </span>
        </div>
        <div className="adm-kpis">
          <Kpi label="Buy-ins collected" value={trxFmt(sunToTrx(f.tournamentEntriesSun))} unit=" TRX" icon={IC.cash} />
          <Kpi label="Prizes + host fees booked" value={trxFmt(sunToTrx(f.tournamentPrizesSun))} unit=" TRX" icon={IC.chart} />
          <Kpi label="Booked, not yet sent" value={trxFmt(sunToTrx(f.tournamentUnsentSun))} unit=" TRX" icon={IC.clock}
            sub="the wallet may not be swept below this" gold={f.tournamentUnsentSun > 0} />
        </div>
        {f.tournamentProblems.length > 0 && (
          <table className="adm-table" style={{ marginTop: '.8rem' }}>
            <thead>
              <tr><th>Tournament</th><th>Status</th><th>Problem</th><th style={{ textAlign: 'right' }}>Collected</th><th style={{ textAlign: 'right' }}>Booked out</th></tr>
            </thead>
            <tbody>
              {f.tournamentProblems.map((p) => (
                <tr key={p.tournamentId}>
                  <td><Link className="adm-tlink" href={`/admin/games/tournaments/${p.tournamentId}`}>{p.title || p.tournamentId.slice(0, 8)}</Link></td>
                  <td><span className={`adm-pill gm-${p.status}`}>{p.status}</span></td>
                  <td style={{ color: 'var(--err)' }}>{p.problem}</td>
                  <td className="num">{sunToTrx(p.collectedSun).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td>
                  <td className="num">{sunToTrx(p.bookedOutSun).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          This is <code>game_tournament_audit()</code>, run live. It checks a different equation from the match
          audit above — <code>Σ buy-ins = Σ prizes + host fee + rake + refunds</code> — and an empty result is the
          healthy answer, because <code>settle_game_tournament</code> asserts it before committing.
          <b> Tied placements share a prize:</b> both semifinal losers finish 3rd, so the 3rd and 4th slices are
          pooled and split equally. Nobody is ever 4th.
        </p>
      </div>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Escrow wallet</h3><span>{f.networkLabel}</span></div>
        {f.escrow ? (
          <>
            <div className="adm-wallet-addr">
              <span>{f.escrow.label || 'backgammon_wallet'} — active</span>
              <code>{f.escrow.address}</code>
            </div>
            <p className="adm-statusline">
              Its balance is <b>not</b> the platform’s profit: it holds stakes in transit as well as earned rake.
              Since Phase 10 it <b>is</b> sweepable — but only down to what it owes, computed by
              <code> game_wallet_accounting()</code> at the moment the sweep runs. The split, the destination and
              the threshold live in <Link className="adm-tlink" href="/admin/finance/settings">Finance → Settings</Link>.
            </p>
          </>
        ) : (
          <div className="adm-warn">
            No active <code>backgammon_wallet</code> on {f.networkLabel}. Staked matches refuse to start and raise a
            critical alert until one exists — generate it in <b>Finance → Settings</b>.
          </div>
        )}
      </div>

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Recent ledger entries</h3><span>{num(f.recent.length)}</span></div>
        {f.recent.length === 0 ? (
          <div className="adm-empty">Nothing has been staked yet 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Entry</th><th>Match</th><th>Whose</th><th style={{ textAlign: 'right' }}>Amount</th><th>Hold</th><th>When</th></tr>
            </thead>
            <tbody>
              {f.recent.map((l) => {
                const u = l.userId ? f.users[l.userId] : null
                return (
                  <tr key={l.id}>
                    <td><span className={`adm-pill ${KIND_PILL[l.kind]}`}>{KIND_LABEL[l.kind]}</span></td>
                    <td>
                      {/* Exactly one of the two is set — game_ledger_one_subject. Both now reach an
                          ADMIN inspector; until Phase 7 the tournament side linked to the
                          player-facing page, which shows an operator none of the ledger, the audit
                          verdict or the fair-play signals — and nothing at all while the surface
                          switch is off. */}
                      {subjectOf[l.id]?.matchId
                        ? <Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/games/matches/${subjectOf[l.id].matchId}`}>{subjectOf[l.id].matchId!.slice(0, 8)}</Link>
                        : subjectOf[l.id]?.tournamentId
                          ? <Link className="adm-tlink" style={{ fontSize: '.78rem' }} href={`/admin/games/tournaments/${subjectOf[l.id].tournamentId}`}>🏆 {subjectOf[l.id].tournamentTitle || subjectOf[l.id].tournamentId!.slice(0, 8)}</Link>
                          : <span className="muted">—</span>}
                    </td>
                    <td>
                      {l.userId
                        ? <Link className="adm-tlink" href={`/admin/users/${l.userId}`}>{u?.displayName || u?.username || l.userId.slice(0, 8)}</Link>
                        : <span className="muted">the platform</span>}
                    </td>
                    <td className="num">{sunToTrx(l.amountSun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX</td>
                    <td className="muted">
                      {l.kind !== 'stake_lock' ? '—' : l.releasedAt ? 'released' : <span style={{ color: 'var(--gold)' }}>held</span>}
                    </td>
                    <td className="muted">{fmtDateTime(l.createdAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
