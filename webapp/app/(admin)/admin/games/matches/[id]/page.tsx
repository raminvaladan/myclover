import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { getGameMatch, sunToTrx } from '@/lib/admin/games'
import { networkFromDbValue, explorerBlockUrl } from '@/lib/network'
import { num, fmtDateTime, ago } from '../../../ui'
import MatchBoard from './MatchBoard'
import MatchVerdicts from './MatchVerdicts'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Match · Games · Admin · MY CLOVER', robots: { index: false, follow: false } }

const STATUS_LABEL: Record<string, string> = {
  open_challenge: 'Waiting for an opponent', matched: 'Matched', staking: 'Staking', in_progress: 'Being played',
  finished: 'Finished', adjudicating: 'Disputed — awaiting a verdict', voided: 'Voided', cancelled: 'Cancelled',
}
const KIND_LABEL: Record<string, string> = {
  stake_lock: 'stake held', payout: 'payout', rake: 'rake', refund: 'refund',
}
const trx = (sun: number) => `${sunToTrx(sun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX`
const secs = (ms: number) => `${Math.round(ms / 1000)}s`

function name(p: { id: string | null; username: string | null; displayName: string | null } | null): string {
  if (!p) return '—'
  return p.displayName || p.username || (p.id ? p.id.slice(0, 8) : '—')
}

/**
 * /admin/games/matches/[id] — the match inspector.
 *
 * Read-only by construction: the position, the transcript, the clock and the money are all shown, and
 * the only things that can be changed are the three verdicts — each of which calls a database function
 * that settles AND flips the status in one transaction. Nothing on this page writes `game_matches`.
 * An admin screen that did would be a second implementation of settlement, in a second language, that
 * nothing holds to the first one.
 */
export default async function MatchInspectorPage({ params }: { params: Promise<{ id: string }> }) {
  const { access } = await requireCapability('games.view')
  const { id } = await params
  const detail = await getGameMatch(id)
  if (!detail) notFound()

  const { match, canonical, stateProblem, settings, clock, moves, ledger, money, adjudication, fairness } = detail
  const canModerate = canSee(access, 'games.moderate')
  const canAdjudicate = canSee(access, 'games.adjudicate')
  const staked = match.stakeSun > 0
  const ended = ['finished', 'voided', 'cancelled'].includes(match.status)
  const netCode = networkFromDbValue(match.network)

  return (
    <>
      <Link href="/admin/games/matches" className="adm-back">← Back to matches</Link>
      <header className="adm-head">
        <div>
          <h1>{match.gameSlug} match</h1>
          <p className="mono" style={{ fontFamily: 'ui-monospace,Menlo,monospace' }}>{match.id}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
          <span className={`adm-pill gm-${match.status}`}>{STATUS_LABEL[match.status] || match.status}</span>
          {ended && <a className="adm-actbtn" href={`/verify/game/${match.id}`} target="_blank" rel="noreferrer">Public verify ↗</a>}
        </div>
      </header>

      {match.status === 'adjudicating' && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>This match is disputed.</b>{' '}
          {match.disputeReason || 'No reason was recorded.'}{' '}
          {match.disputedAt && <span className="muted">· opened {ago(match.disputedAt)}</span>}
          {staked && <> Both stakes are still held; the pot moves only when a verdict is given.</>}
        </div>
      )}
      {stateProblem && <div className="adm-warn" style={{ marginBottom: '1rem' }}>{stateProblem}</div>}
      {staked && ledger.length > 0 && !money.balanced && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>This match’s ledger does not balance.</b> Locked {trx(money.lockedSun)} vs disbursed{' '}
          {trx(money.payoutSun + money.rakeSun + money.refundSun)}. The settlement functions assert this equality
          before they commit, so a mismatch means something wrote money without going through them.
        </div>
      )}

      {/* ── who / what / when ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Match</h3><span>{match.plyCount} plies</span></div>
        <div className="adm-balgrid">
          <div className="adm-ministat">
            <span className="adm-ministat-l">Player A {match.winnerId === match.playerA.id && '· winner'}</span>
            <span className="adm-ministat-v">
              {match.playerA.id
                ? <Link className="adm-tlink" href={`/admin/users/${match.playerA.id}`}>{name(match.playerA)}</Link>
                : name(match.playerA)}
            </span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Player B {match.winnerId && match.winnerId === match.playerB?.id && '· winner'}</span>
            <span className="adm-ministat-v">
              {match.playerB?.id
                ? <Link className="adm-tlink" href={`/admin/users/${match.playerB.id}`}>{name(match.playerB)}</Link>
                : name(match.playerB)}
            </span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Stake, per player</span>
            <span className={`adm-ministat-v ${staked ? 'gold' : ''}`}>{staked ? trx(match.stakeSun) : 'Free play'}</span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Result</span>
            <span className="adm-ministat-v">{match.resultKind || '—'}</span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Started</span>
            <span className="adm-ministat-v" style={{ fontSize: '.85rem' }}>{fmtDateTime(match.startedAt)}</span>
          </div>
          <div className="adm-ministat">
            <span className="adm-ministat-l">Ended</span>
            <span className="adm-ministat-v" style={{ fontSize: '.85rem' }}>{fmtDateTime(match.finishedAt)}</span>
          </div>
        </div>
        <p className="adm-statusline" style={{ marginTop: '.2rem' }}>
          Network <b>{netCode}</b>
          {settings && <> · clock {secs(settings.perMoveMs)} per move + {secs(settings.reserveMs)} reserve · rake {(settings.rakeBps / 100).toFixed(2)}% <span className="muted">(snapshotted when this match was created)</span></>}
          {match.recoveredAt && <> · <b>position rebuilt</b> from the transcript {ago(match.recoveredAt)}</>}
        </p>
      </div>

      {/* ── the position ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Position</h3>
          <span>{canonical ? 'as stored' : 'unavailable'}</span>
        </div>
        {canonical
          ? <MatchBoard canonical={canonical} clock={clock} playerA={name(match.playerA)} playerB={name(match.playerB)} />
          : <div className="adm-empty">No position is stored for this match — it never got past matchmaking.</div>}
      </div>

      {/* ── verdicts ── */}
      <MatchVerdicts
        matchId={match.id}
        status={match.status}
        staked={staked}
        playerA={{ id: match.playerA.id, label: name(match.playerA) }}
        playerB={match.playerB?.id ? { id: match.playerB.id, label: name(match.playerB) } : null}
        canModerate={canModerate}
        canAdjudicate={canAdjudicate}
      />

      {/* ── money ── */}
      {(staked || ledger.length > 0) && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h">
            <h3>Money</h3>
            <span className={money.balanced ? 'adm-pill active' : 'adm-pill cancelled'}>
              {money.balanced ? 'balanced' : 'out of balance'}
            </span>
          </div>
          <div className="adm-balgrid">
            <div className="adm-ministat"><span className="adm-ministat-l">Locked</span><span className="adm-ministat-v">{trx(money.lockedSun)}</span></div>
            <div className="adm-ministat"><span className="adm-ministat-l">Still held</span><span className="adm-ministat-v gold">{trx(money.heldSun)}</span></div>
            <div className="adm-ministat"><span className="adm-ministat-l">Payout</span><span className="adm-ministat-v">{trx(money.payoutSun)}</span></div>
            <div className="adm-ministat"><span className="adm-ministat-l">Rake</span><span className="adm-ministat-v">{trx(money.rakeSun)}</span></div>
          </div>

          {ledger.length === 0 ? (
            <div className="adm-empty">No ledger entries — nothing has been held or moved for this match.</div>
          ) : (
            <table className="adm-table">
              <thead>
                <tr><th>Entry</th><th>Whose</th><th style={{ textAlign: 'right' }}>Amount</th><th>Hold released</th><th>When</th></tr>
              </thead>
              <tbody>
                {ledger.map((l) => (
                  <tr key={l.id}>
                    <td><span className={`adm-pill ${l.kind === 'rake' ? 'drawing' : l.kind === 'refund' ? 'refunded' : l.kind === 'payout' ? 'active' : 'sealed'}`}>{KIND_LABEL[l.kind]}</span></td>
                    <td>
                      {l.userId
                        ? <Link className="adm-tlink" href={`/admin/users/${l.userId}`}>
                            {l.userId === match.playerA.id ? name(match.playerA) : l.userId === match.playerB?.id ? name(match.playerB) : l.userId.slice(0, 8)}
                          </Link>
                        : <span className="muted">the platform</span>}
                    </td>
                    <td className="num">{trx(l.amountSun)}</td>
                    <td className="muted">
                      {l.kind !== 'stake_lock' ? '—' : l.releasedAt ? fmtDateTime(l.releasedAt) : <span style={{ color: 'var(--gold)' }}>still held</span>}
                    </td>
                    <td className="muted">{fmtDateTime(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
            Only ONE transfer ever happens on a staked match, and it comes from the loser’s wallet — the winner’s own
            stake never left theirs. The loser’s hold is released on <b>chain confirmation</b>, not at settlement,
            because until the transfer is in a block their balance still shows the coin.
            {match.settledAt && <> Settled {ago(match.settledAt)}{match.disbursedAt ? <>, confirmed on-chain {ago(match.disbursedAt)}.</> : ' — the transfer has not been confirmed yet.'}</>}
          </p>
        </div>
      )}

      {/* ── fairness ── */}
      {fairness.commit && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Provably-fair dice</h3><span>{fairness.rollIndex} rolls</span></div>
          <div className="adm-wallet-addr">
            <span>Server-seed commitment (published before the first roll)</span>
            <code>{fairness.commit}</code>
          </div>
          <p className="adm-statusline">
            Anchored to {fairness.beaconNetwork || 'the chain'} block{' '}
            {fairness.beaconBlock
              ? <a className="adm-tlink" href={explorerBlockUrl(fairness.beaconBlock, netCode)} target="_blank" rel="noreferrer">#{num(fairness.beaconBlock)} ↗</a>
              : '—'}
            {' '}— a block that had not been mined when the commitment was made, which is what stops the seed from being
            shopped for. The seed itself is published only once the match is over, and only by the public verify endpoint;
            this page never reads it.
          </p>
        </div>
      )}

      {/* ── adjudication history ── */}
      {(adjudication.at || match.disputedAt) && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Adjudication</h3></div>
          <ul className="adm-statusline" style={{ margin: 0, paddingLeft: '1.1rem', lineHeight: 1.9 }}>
            {match.disputedAt && <li><b>Disputed</b> {fmtDateTime(match.disputedAt)} — {match.disputeReason || 'no reason recorded'}</li>}
            {adjudication.at && (
              <li>
                <b>Ruled</b> {fmtDateTime(adjudication.at)}
                {adjudication.by && <> by {name(adjudication.by)}</>}
                {adjudication.note && <> — {adjudication.note}</>}
              </li>
            )}
          </ul>
        </div>
      )}

      {/* ── transcript ── */}
      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Transcript</h3><span>{num(moves.length)} entries</span></div>
        {moves.length === 0 ? (
          <div className="adm-empty">Nothing was played.</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Ply</th><th>Side</th><th>Kind</th><th>Dice</th><th>Move</th><th>State hash</th><th>Server time</th></tr>
            </thead>
            <tbody>
              {moves.map((m) => (
                <tr key={`${m.ply}-${m.side}`}>
                  <td className="num">{m.ply}</td>
                  <td>{m.side}</td>
                  <td>{m.kind}</td>
                  <td className="mono">{m.dice ? m.dice.join('-') : <span className="muted">—</span>}</td>
                  <td className="mono" style={{ fontSize: '.76rem' }}>
                    {m.move && typeof m.move === 'object' && Object.keys(m.move).length > 0
                      ? JSON.stringify(m.move)
                      : <span className="muted">—</span>}
                  </td>
                  <td className="mono muted" style={{ fontSize: '.72rem' }} title={m.stateHashAfter || ''}>
                    {m.stateHashAfter ? `${m.stateHashAfter.slice(0, 10)}…` : '—'}
                  </td>
                  <td className="muted">{fmtDateTime(m.serverTs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          The transcript is append-only — a database trigger refuses an update or a delete. It is what the recovery
          sweep replays to rebuild a position, and what the public verifier re-derives every roll from.
        </p>
      </div>
    </>
  )
}
