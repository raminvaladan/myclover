import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import {
  getGameTournament, sunToTrx,
  type TournamentNodeRow, type TournamentFairPlayPair,
} from '@/lib/admin/games'
import { networkFromDbValue, explorerBlockUrl } from '@/lib/network'
import { fmtDateTime, ago } from '../../../ui'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Tournament · Games · Admin · MY CLOVER', robots: { index: false, follow: false } }

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft — not published', registration: 'Entries open', drawing: 'Sealed, awaiting the draw',
  running: 'Being played', finished: 'Finished', cancelled: 'Cancelled',
}
const NODE_LABEL: Record<string, string> = {
  pending: 'waiting', ready: 'board dealt', in_progress: 'playing', finished: 'played',
  walkover: 'walkover', bye: 'bye', void: 'void',
}
const KIND_LABEL: Record<string, string> = {
  tournament_entry: 'buy-in', tournament_prize: 'prize', tournament_creator_fee: 'host fee',
  tournament_rake: 'rake', tournament_refund: 'entry returned',
}

const trx = (sun: number) => `${sunToTrx(sun).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX`

function name(p: { id: string | null; username: string | null; displayName: string | null } | null): string {
  if (!p) return '—'
  return p.displayName || p.username || (p.id ? p.id.slice(0, 8) : '—')
}

/** Named by DEPTH, the same rule the player-facing pages use, so one round has one name everywhere. */
function roundName(round: number, rounds: number): string {
  if (round >= rounds) return 'Final'
  if (round === rounds - 1) return 'Semifinals'
  if (round === rounds - 2) return 'Quarterfinals'
  return `Round ${round}`
}

/**
 * /admin/games/tournaments/[id] — the tournament inspector. Tournaments Phase 7.
 *
 * <b>Read-only by construction</b>, exactly like the match inspector: the field, the tree, the money
 * and the fair-play signals are all shown and nothing on this page writes. A tournament match is an
 * ordinary match, so the one place a verdict can be given is that match's own inspector — which every
 * played node here links to. An admin screen that settled a bracket would be a second implementation
 * of `settle_game_tournament`, in a second language, that nothing holds to the first.
 *
 * 🎯 The two panels that justify the page are the MONEY one and the FAIR PLAY one, and both are here
 * because of a lesson that cost something:
 *
 *   • Money is shown per RECIPIENT and not only as a total. Phase 4 mutated the prize rule so that a
 *     tied pair's second slice was stranded, and `Σ in = Σ out` stayed green the whole time, because a
 *     separate remainder rule swept the orphan to the champion. The ledger balanced perfectly while a
 *     quarter of the pool went to the wrong person. A balance check is not a correctness check.
 *
 *   • Fair play is about PAIRS IN ONE BRACKET, not about one account. Two people sharing an IP in a
 *     free match is nothing; two accounts sharing one inside a bracket can dump a match to push one of
 *     them toward a paid place. See `admin_tournament_fair_play`.
 */
export default async function TournamentInspectorPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability('games.view')
  const { id } = await params
  const detail = await getGameTournament(id)
  if (!detail) notFound()

  const { tournament: t, money, entries, nodes, ledger, fairPlay, fairPlayProblem, fairness } = detail
  const netCode = networkFromDbValue(t.network)
  const rounds = nodes.reduce((m, n) => Math.max(m, n.round), 0)
  const byRound = Array.from({ length: rounds }, (_, i) =>
    ({ round: i + 1, nodes: nodes.filter((n) => n.round === i + 1) }))
  const paid = entries.filter((e) => e.prizeSun > 0)
  const metPairs = fairPlay.filter((p) => p.met)

  return (
    <>
      <Link href="/admin/games/tournaments" className="adm-back">← Back to tournaments</Link>
      <header className="adm-head">
        <div>
          <h1>{t.title}</h1>
          <p className="mono" style={{ fontFamily: 'ui-monospace,Menlo,monospace' }}>{t.id}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
          <span className={`adm-pill gm-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
          {fairness.commitment && (
            <a className="adm-actbtn" href={`/verify/tournament/${t.id}`} target="_blank" rel="noreferrer">
              Public verify ↗
            </a>
          )}
          <a className="adm-actbtn" href={`/tournaments/${t.id}`} target="_blank" rel="noreferrer">
            Public bracket ↗
          </a>
        </div>
      </header>

      {t.status === 'cancelled' && (
        <div className="adm-warn" style={{ marginBottom: '1rem' }}>
          <b>Cancelled.</b> {detail.cancelReason || 'No reason was recorded.'} Every confirmed buy-in
          should appear as an <code>entry returned</code> row in the ledger below.
        </div>
      )}

      {/* 🩸 Shown as an invariant, not as a verdict — see the file header. A tournament with no money
          at all balances trivially, so the banner is suppressed until something has been collected. */}
      {money.entriesSun > 0 && !money.balanced && (
        <div className="adm-err" style={{ marginBottom: '1rem' }}>
          <b>This tournament’s money does not add up.</b> {trx(money.entriesSun)} came in against{' '}
          {trx(money.prizesSun + money.creatorFeeSun + money.rakeSun + money.refundsSun)} booked out.{' '}
          <code>settle_game_tournament</code> asserts this equality before it commits, so a mismatch
          means something wrote money without going through it.
        </div>
      )}

      {/* ── the terms, frozen at creation ── */}
      <section className="adm-card">
        <h2>Terms</h2>
        <dl className="adm-dl">
          <div><dt>Host</dt><dd>
            {t.creator?.id
              ? <Link className="adm-tlink" href={`/admin/users/${t.creator.id}`}>{name(t.creator)}</Link>
              : name(t.creator)}
          </dd></div>
          <div><dt>Format</dt><dd>
            {t.type === 'scheduled'
              ? <>Scheduled{detail.roundWindowHours ? ` · ${detail.roundWindowHours}h rounds` : ''}</>
              : 'Live — one sitting'}
          </dd></div>
          <div><dt>Network</dt><dd>{t.network}</dd></div>
          <div><dt>Field</dt><dd>
            {t.entriesConfirmed} confirmed of {t.capacity}
            {t.bracketSize != null && <> · drew a {t.bracketSize} bracket</>}
            {t.bracketSize != null && t.bracketSize > t.entriesConfirmed &&
              <> · <b>{t.bracketSize - t.entriesConfirmed}</b> byes</>}
          </dd></div>
          <div><dt>Minimum to run</dt><dd>{t.minPlayers}</dd></div>
          <div><dt>Buy-in</dt><dd>{t.buyInSun === 0 ? 'free' : trx(t.buyInSun)}</dd></div>
          <div><dt>Host fee / rake</dt><dd>
            {(detail.creatorFeeBps / 100).toFixed(2)}% / {(detail.rakeBps / 100).toFixed(2)}%
          </dd></div>
          <div><dt>Clock · cube</dt><dd>{detail.speed || 'section default'} · {detail.cubeEnabled ? 'cube on' : 'no cube'}</dd></div>
          <div><dt>Match lengths</dt><dd>
            final {detail.matchLengths.final ?? 1} · semi {detail.matchLengths.semi ?? 1} ·
            quarter {detail.matchLengths.quarter ?? 1} · early {detail.matchLengths.default ?? 1}
          </dd></div>
          <div><dt>Advertised pool</dt><dd>
            {t.prizePoolSun === 0 ? '—' : trx(t.prizePoolSun)}
            <span className="muted"> · the ledger below is what was divided</span>
          </dd></div>
          <div><dt>Registration closed</dt><dd>{fmtDateTime(t.registrationClosesAt)}</dd></div>
          <div><dt>Drawn</dt><dd>{detail.drawnAt ? fmtDateTime(detail.drawnAt) : '—'}</dd></div>
        </dl>
        {detail.description && <p className="muted" style={{ marginTop: '.8rem' }}>{detail.description}</p>}
      </section>

      {/* ── the commitment ── */}
      {fairness.commitment && (
        <section className="adm-card">
          <h2>The draw commitment</h2>
          <dl className="adm-dl">
            <div><dt>Commitment</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{fairness.commitment}</dd></div>
            <div><dt>Field hash</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{fairness.entriesHash || '—'}</dd></div>
            <div><dt>Anchor block</dt><dd>
              {fairness.beaconBlockHeight == null
                ? <span className="muted">none — this draw ran unanchored</span>
                : netCode
                  ? <a className="adm-tlink" href={explorerBlockUrl(fairness.beaconBlockHeight, netCode)} target="_blank" rel="noreferrer">
                      {fairness.beaconNetwork} #{fairness.beaconBlockHeight} ↗
                    </a>
                  : <>{fairness.beaconNetwork} #{fairness.beaconBlockHeight}</>}
            </dd></div>
            <div><dt>Anchor hash</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{fairness.beaconBlockHash || '—'}</dd></div>
            <div><dt>Seed</dt><dd>
              {/* Never the value. The seed is revealed by the public verify endpoint's own query and
                  nowhere else — an admin screen that printed it would be a second way to leak a
                  sealed bracket. */}
              {fairness.seedRevealed ? 'revealed — see the public verifier' : <span className="muted">still sealed</span>}
            </dd></div>
          </dl>
        </section>
      )}

      {/* ── the money, per recipient ── */}
      <section className="adm-card">
        <h2>Money</h2>
        <dl className="adm-dl">
          <div><dt>Buy-ins collected</dt><dd>{trx(money.entriesSun)}</dd></div>
          <div><dt>Prizes booked</dt><dd>{trx(money.prizesSun)}</dd></div>
          <div><dt>Host fee booked</dt><dd>{trx(money.creatorFeeSun)}</dd></div>
          <div><dt>Rake</dt><dd>{trx(money.rakeSun)}</dd></div>
          <div><dt>Refunds booked</dt><dd>{trx(money.refundsSun)}</dd></div>
          <div><dt>Booked, not yet sent</dt><dd style={money.unsentSun > 0 ? { color: 'var(--gold)', fontWeight: 600 } : undefined}>
            {trx(money.unsentSun)}
            {money.unsentSun > 0 && <span className="muted"> · the game wallet may not be swept below this</span>}
          </dd></div>
          <div><dt>Σ in = Σ out</dt><dd>
            <span className={money.balanced ? 'adm-pill active' : 'adm-pill cancelled'}>
              {money.balanced ? 'balances' : 'does NOT balance'}
            </span>
          </dd></div>
        </dl>

        {paid.length > 0 && (
          <>
            {/* 🎯 The table the invariant cannot replace. Placements TIE — both semifinal losers are
                third and nobody is fourth — so a band's slices are pooled and split. This names every
                holder of a paid place with what they were actually credited. */}
            <h3 style={{ marginTop: '1rem' }}>Who was paid what</h3>
            <table className="adm-table">
              <thead><tr><th>Player</th><th>Seed</th><th>Placement</th><th>Prize</th></tr></thead>
              <tbody>
                {paid.sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99)).map((e) => (
                  <tr key={e.user.id}>
                    <td><Link className="adm-tlink" href={`/admin/users/${e.user.id}`}>{name(e.user)}</Link></td>
                    <td>{e.seed ?? '—'}</td>
                    <td>{e.placement ?? '—'}</td>
                    <td>{trx(e.prizeSun)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {ledger.length > 0 && (
          <>
            <h3 style={{ marginTop: '1rem' }}>Ledger</h3>
            <table className="adm-table">
              <thead><tr><th>When</th><th>Kind</th><th>User</th><th>Amount</th><th>Sent</th><th>Note</th></tr></thead>
              <tbody>
                {ledger.map((l) => (
                  <tr key={l.id}>
                    <td title={fmtDateTime(l.createdAt)}>{ago(l.createdAt)}</td>
                    <td>{KIND_LABEL[l.kind] || l.kind}</td>
                    <td>
                      {l.userId
                        ? <Link className="adm-tlink" href={`/admin/users/${l.userId}`}>{l.userId.slice(0, 8)}</Link>
                        : <span className="muted">—</span>}
                    </td>
                    <td>{trx(l.amountSun)}</td>
                    <td>{l.transactionId ? 'yes' : <span className="muted">not yet</span>}</td>
                    <td className="muted">{l.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      {/* ── fair play ── */}
      <section className="adm-card">
        <h2>Fair play</h2>
        {fairPlayProblem ? (
          <div className="adm-warn">
            <b>The fair-play report could not be read</b>, so this is not “no signals” — it is “did not
            look”. {fairPlayProblem}
          </div>
        ) : fairPlay.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No two confirmed entrants share a login IP or a device. Checked against every login on
            record for this field.
          </p>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              {metPairs.length > 0
                ? <><b>{metPairs.length}</b> of {fairPlay.length} flagged pair{fairPlay.length === 1 ? '' : 's'} actually met in this bracket.</>
                : <>{fairPlay.length} pair{fairPlay.length === 1 ? '' : 's'} share an IP or a device, and none of them met in this bracket.</>}
              {' '}Sharing an address is ordinary — a family, a phone, a university, a whole country
              behind one egress. Nothing here has been acted on.
            </p>
            <table className="adm-table">
              <thead><tr><th>Pair</th><th>Shared</th><th>Met?</th><th>Outcome</th></tr></thead>
              <tbody>
                {fairPlay.map((p) => <FairPlayRow key={`${p.userA}-${p.userB}`} p={p} rounds={rounds} />)}
              </tbody>
            </table>
          </>
        )}
      </section>

      {/* ── the field ── */}
      <section className="adm-card">
        <h2>Field · {entries.length}</h2>
        {entries.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nobody entered.</p>
        ) : (
          <table className="adm-table">
            <thead><tr><th>Seed</th><th>Player</th><th>Entry</th><th>Paid</th><th>Out in</th><th>Placement</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.user.id}>
                  <td>{e.seed ?? <span className="muted">—</span>}</td>
                  <td><Link className="adm-tlink" href={`/admin/users/${e.user.id}`}>{name(e.user)}</Link></td>
                  <td>{e.status}</td>
                  <td>{e.buyInSun === 0 ? <span className="muted">free</span> : trx(e.buyInSun)}</td>
                  <td>{e.eliminatedInRound != null ? roundName(e.eliminatedInRound, rounds) : <span className="muted">—</span>}</td>
                  <td>{e.placement ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* ── the tree ── */}
      {rounds > 0 && (
        <section className="adm-card">
          <h2>Bracket</h2>
          {byRound.map((r) => (
            <div key={r.round} style={{ marginBottom: '1rem' }}>
              <h3>{roundName(r.round, rounds)}</h3>
              <table className="adm-table">
                <thead><tr><th>Slot</th><th>Pairing</th><th>Status</th><th>Winner</th><th>Due</th><th>Match</th></tr></thead>
                <tbody>
                  {r.nodes.map((n) => <NodeRow key={`${n.round}-${n.slot}`} n={n} />)}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      )}
    </>
  )
}

function NodeRow({ n }: { n: TournamentNodeRow }) {
  const winnerName = n.winner === n.playerA?.id ? name(n.playerA)
    : n.winner === n.playerB?.id ? name(n.playerB)
    : n.winner ? n.winner.slice(0, 8) : null

  return (
    <tr>
      <td>{n.slot}</td>
      <td>
        {name(n.playerA)}
        {/* 🚨 A bye and a walkover reach the same outcome from opposite facts — there was never an
            opponent, versus one who did not turn up. Only one of them is somebody's fault. */}
        {n.status === 'bye' ? <span className="muted"> — no opponent</span> : <> vs {name(n.playerB)}</>}
        <span className="muted"> · to {n.matchTo}</span>
      </td>
      <td>
        <span className={`adm-pill gm-${n.status}`}>{NODE_LABEL[n.status] || n.status}</span>
        {n.walkoverReason && <div className="muted" style={{ fontSize: '.78rem' }}>{n.walkoverReason}</div>}
      </td>
      <td>{winnerName || <span className="muted">—</span>}</td>
      <td title={fmtDateTime(n.scheduledAt)}>
        {n.finishedAt ? ago(n.finishedAt) : n.scheduledAt ? ago(n.scheduledAt) : <span className="muted">—</span>}
      </td>
      <td>
        {n.matchId
          ? <Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/games/matches/${n.matchId}`}>{n.matchId.slice(0, 8)}</Link>
          : <span className="muted">—</span>}
      </td>
    </tr>
  )
}

function FairPlayRow({ p, rounds }: { p: TournamentFairPlayPair; rounds: number }) {
  const shared = [
    p.sharedIps.length > 0 ? `${p.sharedIps.length} IP${p.sharedIps.length === 1 ? '' : 's'}` : null,
    p.sharedAgents > 0 ? `${p.sharedAgents} device${p.sharedAgents === 1 ? '' : 's'}` : null,
  ].filter(Boolean).join(' · ')

  // A walkover between two accounts that share an address is the shape the report exists to surface:
  // conceding without playing a move anybody can read back in the transcript.
  const loud = p.met && p.metStatus === 'walkover'

  return (
    <tr>
      <td>
        <Link className="adm-tlink" href={`/admin/users/${p.userA}`}>{p.usernameA}</Link>
        <span className="muted"> (seed {p.seedA ?? '—'})</span>
        {' + '}
        <Link className="adm-tlink" href={`/admin/users/${p.userB}`}>{p.usernameB}</Link>
        <span className="muted"> (seed {p.seedB ?? '—'})</span>
      </td>
      <td title={p.sharedIps.join(', ')}>{shared}</td>
      <td>
        {p.met
          ? <span className={loud ? 'adm-pill cancelled' : 'adm-pill active'}>
              {p.metRound != null ? roundName(p.metRound, rounds) : 'yes'}
            </span>
          : <span className="muted">never met</span>}
      </td>
      <td>
        {!p.met ? <span className="muted">—</span> : (
          <>
            {p.metStatus === 'walkover'
              ? <b>walkover</b>
              : p.metStatus === 'finished' ? 'played' : (p.metStatus || '—')}
            {p.metWinner && <> · won by {p.metWinner === p.userA ? p.usernameA : p.usernameB}</>}
            {p.metMatchId && (
              <> · <Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/games/matches/${p.metMatchId}`}>
                {p.metMatchId.slice(0, 8)}
              </Link></>
            )}
          </>
        )}
      </td>
    </tr>
  )
}
