'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { useDarkDashboard } from '../../../../useDarkDashboard'
import {
  tournamentApi, bracketSizeFor, byesFor, trx,
  type Tournament, type TournamentEntry, type TournamentBracket, type BracketNode,
} from '@/lib/games/tournaments'
import '../tournaments.css'

/**
 * How often a live tournament re-reads itself. The engine ticks every 10 s, so anything faster only
 * asks the same question twice — and the one moment that genuinely matters (a round opening under
 * you) is announced by a notification as well, because a presence window nobody was told about is a
 * forfeit waiting to happen.
 *
 * ⚠️ Polling, not realtime, and deliberately: the public live bracket page is Phase 5 and that is
 * where a `postgres_changes` subscription belongs — with the REPLICA IDENTITY FULL the Phase 3
 * migration already applied, and with the "a silent .subscribe() dies forever" handling that comes
 * with it. Half a subscription here would be worse than none.
 */
const LIVE_POLL_MS = 10_000

/**
 * /play/backgammon/tournaments/[id] — one tournament. Tournaments Phase 1.
 *
 * Everything that CHANGES something goes through the API and then re-renders from the row the API
 * hands back, rather than from a locally patched copy. That is deliberate: registration is decided
 * under a row lock on the server, so the only truthful "seats taken" is the one that comes back from
 * the write. Optimistically incrementing it here would show a player a seat they may not have got.
 */
export default function TournamentDetailClient({ id }: { id: string }) {
  useDarkDashboard()

  const [t, setT] = useState<Tournament | null>(null)
  const [entries, setEntries] = useState<TournamentEntry[]>([])
  /** The drawn tree, once one exists. Named `tree` because `bracket` below is the SIZE a field would
   *  play in — two different things one word would happily confuse. */
  const [tree, setTree] = useState<TournamentBracket | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [meId, setMeId] = useState<string | null>(null)

  // 🩸 `getSession()`, never `getUser()`: getUser is a NETWORK round trip to the auth server, and
  // this only needs the id already sitting in local storage to underline one row in a list.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const { data } = await createClient().auth.getSession()
        if (alive) setMeId(data.session?.user?.id ?? null)
      } catch {
        /* logged out: nothing to underline */
      }
    })()
    return () => { alive = false }
  }, [])

  const loadEntries = useCallback(async (tid: string) => {
    try {
      const data = await tournamentApi.entries(tid)
      setEntries(data?.entries ?? [])
    } catch { /* the field is a detail; a failure here must not blank the page */ }
  }, [])

  /** The tree, once one exists. Same posture as the field: a failure here must not blank the page. */
  const loadBracket = useCallback(async (tid: string, drawn: boolean) => {
    if (!drawn) return
    try {
      setTree(await tournamentApi.bracket(tid))
    } catch { /* the bracket is a detail */ }
  }, [])

  // Same shape as the list page and `PlayHubClient`: the mount load lives inside the effect as an
  // async IIFE with an `alive` flag, because an effect body that sets state synchronously cascades
  // renders and eslint refuses it.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const data = await tournamentApi.get(id)
        if (!alive) return
        setT(data)
        if (data) {
          await loadEntries(data.id)
          await loadBracket(data.id, !!data.drawn_at)
        }
      } catch (e) {
        // 404 covers "does not exist", "is a draft that is not yours" and "the surface is dark" —
        // the server refuses to distinguish them, so neither does this page.
        if (!alive) return
        setNotFound(true)
        setError(e instanceof Error ? e.message : 'Could not load this tournament.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [id, loadEntries, loadBracket])

  /**
   * While the bracket is being played, re-read it. The engine advances on its own clock — a round can
   * open, a board can appear and an opponent can walk over without this page having done anything —
   * so a static render would tell a player they had nothing to do while their window ran out.
   *
   * Scoped to `running` so a finished or cancelled tournament settles into a plain page, and torn
   * down on unmount so leaving it does not keep polling.
   */
  const isRunning = t?.status === 'running'
  useEffect(() => {
    if (!isRunning) return
    let alive = true
    const timer = setInterval(() => {
      void (async () => {
        try {
          const fresh = await tournamentApi.get(id)
          if (!alive) return
          setT(fresh)
          await loadBracket(id, true)
        } catch { /* a dropped poll is not worth an error on screen; the next one retries */ }
      })()
    }, LIVE_POLL_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [id, isRunning, loadBracket])

  async function act(fn: () => Promise<Tournament>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(true)
    setError(null)
    try {
      const updated = await fn()
      setT(updated)
      if (updated) {
        await loadEntries(updated.id)
        await loadBracket(updated.id, !!updated.drawn_at)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <Shell><div className="tn-empty">Loading…</div></Shell>
  if (notFound || !t) {
    return (
      <Shell>
        <div className="tn-empty">
          This tournament is not available.
          <div style={{ marginTop: 14 }}>
            <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">All tournaments</Link>
          </div>
        </div>
      </Shell>
    )
  }

  const isIn = t.viewer.entry_status === 'confirmed'
  // 🚨 A buy-in that has been broadcast is money not yet proven: it does not count toward the field,
  // it does not enter the draw, and the page must not tell the player they are in. The lottery
  // ticket's `confirming` state, name for name.
  const isPaying = t.viewer.entry_status === 'confirming' || t.viewer.entry_status === 'pending_payment'
  const openForEntry = t.status === 'registration'
  const full = t.entries_confirmed >= t.capacity
  const bracket = t.entries_confirmed >= 2 ? bracketSizeFor(t.entries_confirmed) : null
  const byes = t.entries_confirmed >= 2 ? byesFor(t.entries_confirmed) : 0
  /**
   * What is actually played for: the collected pool less the platform's and the host's locked cuts.
   * A DISPLAY figure only — the real division happens in `settle_game_tournament` against the money
   * that provably arrived, and this must never become the thing that decides a payout.
   */
  const collected = t.status === 'registration' ? t.entries_confirmed * t.buy_in_sun : t.prize_pool_sun
  const pool = Math.max(0, collected - Math.floor((collected * (t.rake_bps + t.creator_fee_bps)) / 10000))

  return (
    <Shell>
      <header className="tn-head">
        <div className="tn-mark" aria-hidden>🏆</div>
        <div style={{ minWidth: 0 }}>
          <h1>{t.title}</h1>
          <p>
            by {t.creator?.username ?? 'a creator'} · {t.capacity} players ·{' '}
            {t.is_free ? 'free entry' : `${trx(t.buy_in_sun)} TRX entry`}
          </p>
        </div>
        <div className="tn-head-spacer" />
        <span className={`tn-pill tn-pill-${t.status}`}>{t.status}</span>
      </header>

      {error && <div className="tn-note tn-note-error">{error}</div>}

      {t.status === 'cancelled' && (
        <div className="tn-note tn-note-warn">
          <b>Cancelled.</b>{t.cancel_reason ? ` ${t.cancel_reason}` : ''} Every entry was released in full.
        </div>
      )}

      {t.description && <div className="tn-note">{t.description}</div>}

      {/* ── your next match. The engine seats a round without anybody pressing anything and puts a
             forfeit clock on it, so this is the most important thing on the page while it exists. ── */}
      {t.viewer.next_match && (
        <NextMatchCard
          next={t.viewer.next_match}
          scheduled={t.type === 'scheduled'}
          meId={meId}
          onSchedule={async (fn) => {
            setError(null)
            try {
              await fn()
              setT(await tournamentApi.get(id))
            } catch (e) {
              setError(e instanceof Error ? e.message : 'That did not work.')
            }
          }}
          tournamentId={t.id}
        />
      )}

      {/* ── the actions ── */}
      <div className="tn-panel">
        <h2>You</h2>
        <div className="tn-btn-row">
          {t.viewer.is_creator ? (
            <>
              {t.status === 'draft' && (
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(() => tournamentApi.open(t.id),
                          'Publish this tournament? Its entry fee, prizes and format are locked from now on.')}>
                  Publish
                </button>
              )}
              {t.status === 'registration' && (
                <button className="tn-btn" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.seal(t.id); return (await tournamentApi.get(t.id))! },
                          `Close registration now?\n\nThis publishes the commitment and locks the field of ${t.entries_confirmed}. `
                          + `Below ${t.min_players} players it cancels and releases everyone instead.`)}>
                  Close registration & commit
                </button>
              )}
              {(t.status === 'draft' || t.status === 'registration') && (
                <button className="tn-btn tn-btn-danger" disabled={busy}
                        onClick={() => act(() => tournamentApi.cancel(t.id),
                          'Cancel this tournament? Everyone registered is released.')}>
                  Cancel tournament
                </button>
              )}
              <span className="tn-form-hint" style={{ alignSelf: 'center' }}>
                You are hosting — hosts do not play in their own tournament.
              </span>
            </>
          ) : isPaying ? (
            <span className="tn-form-hint" style={{ alignSelf: 'center' }}>
              Your entry fee is confirming on-chain — about a minute. You are in the field as soon as it is final.
            </span>
          ) : isIn ? (
            <>
              <button className="tn-btn" disabled={busy || !openForEntry}
                      onClick={() => act(() => tournamentApi.withdraw(t.id))}>
                Withdraw
              </button>
              <span className="tn-form-hint" style={{ alignSelf: 'center' }}>
                You are in. {openForEntry ? 'You can still change your mind.' : ''}
              </span>
            </>
          ) : (
            <>
              <button className="tn-btn tn-btn-primary" disabled={busy || !openForEntry || full}
                      onClick={() => act(() => tournamentApi.register(t.id),
                        t.is_free ? undefined
                          : `Enter for ${trx(t.buy_in_sun)} TRX?

The entry fee leaves your wallet now. `
                            + `If the tournament is called off, or does not reach ${t.min_players} players, it comes back in full.`)}>
                {full ? 'Full' : !openForEntry ? 'Registration closed'
                  : t.is_free ? 'Register' : `Enter · ${trx(t.buy_in_sun)} TRX`}
              </button>
              {t.is_free && openForEntry && !full && (
                <span className="tn-form-hint" style={{ alignSelf: 'center' }}>Free to enter.</span>
              )}
            </>
          )}
        </div>
      </div>

      {/* ── the facts ── */}
      <div className="tn-panel">
        <h2>Format</h2>
        <dl className="tn-grid">
          <div className="tn-cell"><dt>Seats</dt><dd>{t.entries_confirmed} / {t.capacity}</dd></div>
          <div className="tn-cell"><dt>Minimum to run</dt><dd>{t.min_players}</dd></div>
          <div className="tn-cell"><dt>Clock</dt><dd>{t.speed}</dd></div>
          <div className="tn-cell"><dt>Doubling cube</dt><dd>{t.cube_enabled ? 'on' : 'off'}</dd></div>
          <div className="tn-cell">
            <dt>Match lengths</dt>
            <dd style={{ fontSize: 14 }}>
              final {t.match_lengths?.final ?? 1} · semi {t.match_lengths?.semi ?? 1} · early {t.match_lengths?.default ?? 1}
            </dd>
          </div>
          <div className="tn-cell">
            <dt>Registration closes</dt>
            <dd style={{ fontSize: 14 }}>
              {t.registration_closes_at ? new Date(t.registration_closes_at).toLocaleString() : '—'}
            </dd>
          </div>
        </dl>

        {openForEntry && (
          <div className="tn-meter">
            <div className="tn-meter-bar">
              <div className="tn-meter-fill" style={{ width: `${Math.min(100, (t.entries_confirmed / t.capacity) * 100)}%` }} />
            </div>
            <p className="tn-meter-note">
              {t.entries_confirmed < t.min_players
                ? `${t.min_players - t.entries_confirmed} more needed, or it cancels and everyone is released.`
                : bracket
                  ? `Drawing now would make a ${bracket}-player bracket${byes > 0 ? ` with ${byes} first-round bye${byes === 1 ? '' : 's'}` : ''}.`
                  : 'Enough to run.'}
            </p>
          </div>
        )}
      </div>

      {/* ── the prizes ── */}
      <div className="tn-panel">
        <h2>Prizes</h2>
        {t.is_free ? (
          <p className="tn-form-hint" style={{ margin: 0 }}>
            This is a free tournament — it plays for the title.
          </p>
        ) : (
          <>
            <dl className="tn-grid">
              {t.prize_split.map((s) => (
                <div className="tn-cell" key={s.place}>
                  <dt>{ordinal(s.place)}</dt>
                  <dd>
                    {s.bps / 100}%
                    {pool > 0 && (
                      <span className="tn-form-hint" style={{ display: 'block', fontWeight: 400 }}>
                        ≈ {trx(Math.floor((pool * s.bps) / 10000))} TRX
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="tn-form-hint" style={{ margin: '12px 0 0' }}>
              {t.status === 'registration'
                ? `${trx(t.entries_confirmed * t.buy_in_sun)} TRX in so far`
                : `${trx(t.prize_pool_sun)} TRX collected`}
              {(t.rake_bps > 0 || t.creator_fee_bps > 0) &&
                ` · ${((t.rake_bps + t.creator_fee_bps) / 100).toFixed(2)}% goes to the platform and the host, so ${trx(pool)} TRX is played for`}
              .{' '}
              {/* The rule Phase 4 is built on, said plainly to the people it affects. */}
              Players who go out in the same round finish level and share their prizes equally — both
              semifinalists are third.
            </p>
          </>
        )}
      </div>

      {/* ── the field ── */}
      <div className="tn-panel">
        <h2>Field · {entries.length}</h2>
        {entries.length === 0 ? (
          <p className="tn-form-hint" style={{ margin: 0 }}>Nobody has entered yet.</p>
        ) : (
          <div className="tn-field">
            {entries.map((e) => (
              <div className="tn-field-row" key={e.user.id}>
                <span className="tn-seed">{e.seed ?? '·'}</span>
                <span style={{ flex: '1 1 auto' }}>{e.user.username ?? 'player'}</span>
                {meId && e.user.id === meId && <span className="tn-you">you</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── the draw ── */}
      {(t.status === 'drawing' || t.drawn_at) && (
        <div className="tn-panel">
          <h2>The draw</h2>
          {t.status === 'drawing' ? (
            <>
              <p className="tn-form-hint" style={{ margin: '0 0 12px' }}>
                Registration is closed and the commitment is published. The bracket is derived from a
                TRON block that did not exist when the commitment was made — so nobody, including
                MY CLOVER, could have picked a seed to suit the bracket it produces. The draw becomes
                possible once that block is final, about a minute later.
              </p>
              <div className="tn-btn-row">
                {/* Not owner-gated, deliberately: the draw is deterministic from values already
                    published, so whoever presses it cannot change the outcome — and a waiting field
                    should not depend on the host being awake. */}
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.draw(t.id); return (await tournamentApi.get(t.id))! })}>
                  Draw the bracket
                </button>
                <a className="tn-btn tn-btn-quiet" href={`/verify/tournament/${t.id}`} target="_blank" rel="noopener noreferrer">
                  See the commitment
                </a>
              </div>
            </>
          ) : (
            <>
              <p className="tn-form-hint" style={{ margin: '0 0 12px' }}>
                Drawn {t.drawn_at ? new Date(t.drawn_at).toLocaleString() : ''} into a{' '}
                {t.bracket_size}-player bracket. Anyone can recompute the pairings from the published
                seed — no account needed.
              </p>
              <div className="tn-btn-row">
                <a className="tn-btn" href={`/verify/tournament/${t.id}`} target="_blank" rel="noopener noreferrer">
                  Verify this draw
                </a>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── the bracket ── */}
      {tree && tree.rounds.length > 0 && (
        <div className="tn-panel">
          <h2>Bracket · {tree.bracket_size} players</h2>
          <div className="tn-bracket">
            {tree.rounds.map((r) => (
              <div className="tn-round" key={r.round}>
                <h3>{roundName(r.round, tree.rounds.length)}</h3>
                {r.nodes.map((n) => <Node key={n.slot} node={n} meId={meId} />)}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="tn-btn-row">
        <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">All tournaments</Link>
        {/* Tournaments Phase 5. The shareable face of this tournament: same bracket, no login, and
            the page a player sends to someone who does not have an account. A plain <a>, not next/
            Link — `/tournaments` is a different route group served through the intl middleware, and
            a client-side navigation into it would skip the locale resolution it depends on. */}
        <a className="tn-btn tn-btn-quiet" href={`/tournaments/${t.id}`} target="_blank" rel="noopener noreferrer">
          Public bracket page
        </a>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="tn"><div className="tn-in">{children}</div></div>
}

/**
 * The one card that can cost a player their tournament if it is not read.
 *
 * Three states, and they say different things because they ARE different things: waiting for the
 * round to open (a break between rounds — nothing to do yet), your board exists (go, and here is the
 * deadline), and the match is under way (resume it).
 *
 * The board is opened at `/play/backgammon`, not at a per-match URL: the table resumes whatever match
 * this player is in, and a tournament board is an ordinary match. One entry point, no second way in
 * to keep working.
 */
function NextMatchCard({ next, scheduled, meId, tournamentId, onSchedule }: {
  next: NonNullable<Tournament['viewer']['next_match']>
  /** Phase 6: a scheduled tournament's board is not dealt until the appointment arrives. */
  scheduled: boolean
  meId: string | null
  tournamentId: string
  onSchedule: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const opponent = next.opponent?.username ?? 'your opponent'
  const waiting = next.status === 'pending' && !next.match_id
  const live = next.status === 'in_progress'
  const appointment = next.scheduled_at ? new Date(next.scheduled_at) : null
  // No comparison against "now": `Date.now()` in a render body is impure and eslint refuses it — the
  // value would change on any re-render. It is not needed either. A scheduled pairing that is still
  // `pending` with no board IS waiting for its appointment, whether that instant is a minute away or
  // a minute past; if it has just passed, the sweeper is dealing the board as this renders and the
  // next poll flips this card to "ready".
  const dueLater = scheduled && waiting && !!appointment

  return (
    <div className="tn-next">
      <div className="tn-next-mark" aria-hidden>{live ? '🔴' : dueLater ? '📅' : '⏱'}</div>
      <div className="tn-next-body">
        <h2>
          {live ? 'Your match is under way'
            : dueLater ? 'Your next match is scheduled'
            : waiting ? 'You are up next'
            : 'Your match is ready'}
        </h2>
        <p>
          Round {next.round} against <b>{opponent}</b> — first to {next.match_to}.
          {dueLater
            // The whole point of the scheduled type: the board arrives at a time, not on a press.
            // Rendered in the reader's own locale — the server stores an instant, never a wall clock.
            ? <> Your board is dealt at <b>{appointment.toLocaleString()}</b>. You do not need to be here
                until then, and you can agree an earlier time between you.</>
            : waiting
              ? ' The board opens when the round starts.'
              : next.window_ends_at
                ? ` Take your seat by ${new Date(next.window_ends_at).toLocaleTimeString()} or the match is awarded to them.`
                : ''}
        </p>
        {dueLater && (
          <RescheduleRow next={next} meId={meId} tournamentId={tournamentId}
                         appointment={appointment} onSchedule={onSchedule} />
        )}
      </div>
      {!waiting && (
        <Link className="tn-btn tn-btn-primary" href="/play/backgammon">
          {live ? 'Back to the board' : 'Take your seat'}
        </Link>
      )}
    </div>
  )
}

/**
 * Mutual-agreement rescheduling, Phase 6. Three states and they are genuinely different: nothing
 * proposed (offer a time), you proposed (wait, or withdraw), they proposed (accept, or decline).
 *
 * <b>Earlier only.</b> The input is capped at the current appointment, because pushing a match back
 * would let two players extend a round the rest of the field is waiting on. The server enforces it;
 * this stops the creator of the request from being told off for something the form could have
 * prevented.
 */
function RescheduleRow({ next, meId, tournamentId, appointment, onSchedule }: {
  next: NonNullable<Tournament['viewer']['next_match']>
  meId: string | null
  tournamentId: string
  appointment: Date
  onSchedule: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [when, setWhen] = useState('')
  const [open, setOpen] = useState(false)

  const proposal = next.proposed_start_at ? new Date(next.proposed_start_at) : null
  const mine = !!proposal && !!meId && next.proposed_by === meId

  if (proposal) {
    return (
      <div className="tn-btn-row" style={{ marginTop: 10, alignItems: 'center' }}>
        <span className="tn-form-hint">
          {mine
            ? <>You proposed <b>{proposal.toLocaleString()}</b> — waiting for {next.opponent?.username ?? 'them'}.</>
            : <><b>{next.opponent?.username ?? 'Your opponent'}</b> proposed <b>{proposal.toLocaleString()}</b>.</>}
        </span>
        {!mine && (
          <button type="button" className="tn-btn tn-btn-primary"
                  onClick={() => onSchedule(() => tournamentApi.acceptProposal(tournamentId, next.node_id))}>
            Accept
          </button>
        )}
        <button type="button" className="tn-btn tn-btn-quiet"
                onClick={() => onSchedule(() => tournamentApi.declineProposal(tournamentId, next.node_id))}>
          {mine ? 'Withdraw' : 'Decline'}
        </button>
      </div>
    )
  }

  if (!open) {
    return (
      <div className="tn-btn-row" style={{ marginTop: 10 }}>
        <button type="button" className="tn-btn tn-btn-quiet" onClick={() => setOpen(true)}>
          Propose an earlier time
        </button>
      </div>
    )
  }

  return (
    <div className="tn-btn-row" style={{ marginTop: 10, alignItems: 'center' }}>
      <input type="datetime-local" className="tn-input"
             value={when} max={localInput(appointment)} onChange={(e) => setWhen(e.target.value)} />
      <button type="button" className="tn-btn tn-btn-primary" disabled={!when}
              onClick={() => onSchedule(async () => {
                await tournamentApi.propose(tournamentId, next.node_id, new Date(when).toISOString())
                setOpen(false)
                setWhen('')
              })}>
        Propose
      </button>
      <button type="button" className="tn-btn tn-btn-quiet" onClick={() => { setOpen(false); setWhen('') }}>
        Cancel
      </button>
    </div>
  )
}

/**
 * A Date in the shape `datetime-local` wants — LOCAL time, no zone. Used only as the input's `max`,
 * so the picker refuses a time past the appointment in the reader's own clock; the value that
 * travels is converted back to a real instant with `toISOString()`.
 */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** One bracket node. A bye and a walkover reach the same outcome from opposite facts — say which. */
function Node({ node, meId }: { node: BracketNode; meId: string | null }) {
  const mine = !!meId && (node.player_a?.id === meId || node.player_b?.id === meId)

  return (
    <div className={`tn-node tn-node-${node.status}${mine ? ' is-mine' : ''}`}>
      <Seat player={node.player_a} score={node.score_a} won={!!node.winner && node.winner === node.player_a?.id} />
      <Seat
        player={node.player_b}
        score={node.score_b}
        won={!!node.winner && node.winner === node.player_b?.id}
        bye={node.status === 'bye'}
      />
      <span className="tn-node-tag">
        {node.status === 'bye' ? 'bye'
          : node.status === 'walkover' ? 'walkover'
          : node.status === 'in_progress' ? 'live'
          : node.status === 'finished' ? `to ${node.match_to}`
          : node.status === 'ready' ? 'ready'
          : `to ${node.match_to}`}
      </span>
    </div>
  )
}

function Seat({ player, score, won, bye }: {
  player: { id: string; username: string | null } | null
  score: number | null
  won: boolean
  bye?: boolean
}) {
  return (
    <div className={`tn-seat${won ? ' is-winner' : ''}`}>
      <span className="tn-seat-name">
        {player?.username ?? (bye ? '—' : 'to be decided')}
      </span>
      <span className="tn-seat-score">{score ?? ''}</span>
    </div>
  )
}

/** Named by DEPTH, exactly like the match-length ladder, so it reads right at every field size. */
function roundName(round: number, rounds: number): string {
  if (round >= rounds) return 'Final'
  if (round === rounds - 1) return 'Semifinals'
  if (round === rounds - 2) return 'Quarterfinals'
  return `Round ${round}`
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}
