'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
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
 *
 * 🌐 Translated in Phase 7 into the shared `tournaments` namespace — including every `window.confirm`
 * string, which is the easiest kind of copy to leave behind in a sweep and the worst kind to leave
 * behind: a confirmation nobody can read is a button somebody presses anyway.
 */
export default function TournamentDetailClient({ id }: { id: string }) {
  useDarkDashboard()
  const tr = useTranslations('tournaments.room')
  const ts = useTranslations('tournaments.status')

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
        setError(e instanceof Error ? e.message : tr('detailLoadError'))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
    // `tr` is in the deps because the fallback message reads it. next-intl's translator is stable
    // for a given locale, so this re-runs on a language switch and never otherwise.
  }, [id, loadEntries, loadBracket, tr])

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
      setError(e instanceof Error ? e.message : tr('actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <Shell><div className="tn-empty">{tr('loading')}</div></Shell>
  if (notFound || !t) {
    return (
      <Shell>
        <div className="tn-empty">
          {tr('unavailable')}
          <div style={{ marginTop: 14 }}>
            <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">{tr('allTournaments')}</Link>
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
            {tr('by', { name: t.creator?.username ?? tr('aCreator') })} ·{' '}
            {tr('players', { count: t.capacity })} ·{' '}
            {t.is_free ? tr('freeEntry') : tr('paidEntry', { amount: trx(t.buy_in_sun) })}
          </p>
        </div>
        <div className="tn-head-spacer" />
        <span className={`tn-pill tn-pill-${t.status}`}>{ts(t.status)}</span>
      </header>

      {error && <div className="tn-note tn-note-error">{error}</div>}

      {t.status === 'cancelled' && (
        <div className="tn-note tn-note-warn">
          <b>{tr('cancelledLabel')}</b>{t.cancel_reason ? ` ${t.cancel_reason}` : ''} {tr('cancelledNote')}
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
              setError(e instanceof Error ? e.message : tr('actionFailed'))
            }
          }}
          tournamentId={t.id}
        />
      )}

      {/* ── the actions ── */}
      <div className="tn-panel">
        <h2>{tr('youHeading')}</h2>
        <div className="tn-btn-row">
          {t.viewer.is_creator ? (
            <>
              {t.status === 'draft' && (
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(() => tournamentApi.open(t.id), tr('confirmPublish'))}>
                  {tr('publish')}
                </button>
              )}
              {t.status === 'registration' && (
                <button className="tn-btn" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.seal(t.id); return (await tournamentApi.get(t.id))! },
                          tr('confirmSeal', { field: t.entries_confirmed, min: t.min_players }))}>
                  {tr('seal')}
                </button>
              )}
              {(t.status === 'draft' || t.status === 'registration') && (
                <button className="tn-btn tn-btn-danger" disabled={busy}
                        onClick={() => act(() => tournamentApi.cancel(t.id), tr('confirmCancel'))}>
                  {tr('cancelTournament')}
                </button>
              )}
              <span className="tn-form-hint" style={{ alignSelf: 'center' }}>{tr('hostingNote')}</span>
            </>
          ) : isPaying ? (
            <span className="tn-form-hint" style={{ alignSelf: 'center' }}>{tr('confirmingNote')}</span>
          ) : isIn ? (
            <>
              <button className="tn-btn" disabled={busy || !openForEntry}
                      onClick={() => act(() => tournamentApi.withdraw(t.id))}>
                {tr('withdraw')}
              </button>
              <span className="tn-form-hint" style={{ alignSelf: 'center' }}>
                {openForEntry ? tr('inAndCanLeave') : tr('inAndLocked')}
              </span>
            </>
          ) : (
            <>
              <button className="tn-btn tn-btn-primary" disabled={busy || !openForEntry || full}
                      onClick={() => act(() => tournamentApi.register(t.id),
                        t.is_free ? undefined
                          : tr('confirmEnter', { amount: trx(t.buy_in_sun), min: t.min_players }))}>
                {full ? tr('fullLabel') : !openForEntry ? tr('closedLabel')
                  : t.is_free ? tr('register') : tr('enterPaid', { amount: trx(t.buy_in_sun) })}
              </button>
              {t.is_free && openForEntry && !full && (
                <span className="tn-form-hint" style={{ alignSelf: 'center' }}>{tr('freeToEnter')}</span>
              )}
            </>
          )}
        </div>
      </div>

      {/* ── the facts ── */}
      <div className="tn-panel">
        <h2>{tr('formatHeading')}</h2>
        <dl className="tn-grid">
          <div className="tn-cell"><dt>{tr('seats')}</dt><dd>{t.entries_confirmed} / {t.capacity}</dd></div>
          <div className="tn-cell"><dt>{tr('minimum')}</dt><dd>{t.min_players}</dd></div>
          <div className="tn-cell"><dt>{tr('clock')}</dt><dd>{t.speed}</dd></div>
          <div className="tn-cell">
            <dt>{tr('cube')}</dt><dd>{t.cube_enabled ? tr('on') : tr('off')}</dd>
          </div>
          <div className="tn-cell">
            <dt>{tr('matchLengths')}</dt>
            <dd style={{ fontSize: 14 }}>
              {tr('matchLengthsValue', {
                final: t.match_lengths?.final ?? 1,
                semi: t.match_lengths?.semi ?? 1,
                early: t.match_lengths?.default ?? 1,
              })}
            </dd>
          </div>
          <div className="tn-cell">
            <dt>{tr('registrationCloses')}</dt>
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
                ? tr('needsMoreLong', { n: t.min_players - t.entries_confirmed })
                : bracket
                  ? byes > 0
                    ? tr(byes === 1 ? 'wouldDrawWithOneBye' : 'wouldDrawWithByes', { size: bracket, byes })
                    : tr('wouldDrawClean', { size: bracket })
                  : tr('enoughToRun')}
            </p>
          </div>
        )}
      </div>

      {/* ── the prizes ── */}
      <div className="tn-panel">
        <h2>{tr('prizesHeading')}</h2>
        {t.is_free ? (
          <p className="tn-form-hint" style={{ margin: 0 }}>{tr('freeTournament')}</p>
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
                ? tr('inSoFar', { amount: trx(t.entries_confirmed * t.buy_in_sun) })
                : tr('collected', { amount: trx(t.prize_pool_sun) })}
              {(t.rake_bps > 0 || t.creator_fee_bps > 0) &&
                ` · ${tr('cutsNote', {
                  percent: ((t.rake_bps + t.creator_fee_bps) / 100).toFixed(2),
                  played: trx(pool),
                })}`}
              .{' '}
              {/* The rule Phase 4 is built on, said plainly to the people it affects. */}
              {tr('tiedPlacesNote')}
            </p>
          </>
        )}
      </div>

      {/* ── the field ── */}
      <div className="tn-panel">
        <h2>{tr('fieldHeading')} · {entries.length}</h2>
        {entries.length === 0 ? (
          <p className="tn-form-hint" style={{ margin: 0 }}>{tr('fieldEmpty')}</p>
        ) : (
          <div className="tn-field">
            {entries.map((e) => (
              <div className="tn-field-row" key={e.user.id}>
                <span className="tn-seed">{e.seed ?? '·'}</span>
                <span style={{ flex: '1 1 auto' }}>{e.user.username ?? tr('aPlayer')}</span>
                {meId && e.user.id === meId && <span className="tn-you">{tr('you')}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── the draw ── */}
      {(t.status === 'drawing' || t.drawn_at) && (
        <div className="tn-panel">
          <h2>{tr('drawHeading')}</h2>
          {t.status === 'drawing' ? (
            <>
              <p className="tn-form-hint" style={{ margin: '0 0 12px' }}>{tr('drawPending')}</p>
              <div className="tn-btn-row">
                {/* Not owner-gated, deliberately: the draw is deterministic from values already
                    published, so whoever presses it cannot change the outcome — and a waiting field
                    should not depend on the host being awake. */}
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.draw(t.id); return (await tournamentApi.get(t.id))! })}>
                  {tr('drawNow')}
                </button>
                <a className="tn-btn tn-btn-quiet" href={`/verify/tournament/${t.id}`} target="_blank" rel="noopener noreferrer">
                  {tr('seeCommitment')}
                </a>
              </div>
            </>
          ) : (
            <>
              <p className="tn-form-hint" style={{ margin: '0 0 12px' }}>
                {tr('drawDone', {
                  when: t.drawn_at ? new Date(t.drawn_at).toLocaleString() : '—',
                  size: t.bracket_size ?? 0,
                })}
              </p>
              <div className="tn-btn-row">
                <a className="tn-btn" href={`/verify/tournament/${t.id}`} target="_blank" rel="noopener noreferrer">
                  {tr('verifyDraw')}
                </a>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── the bracket ── */}
      {tree && tree.rounds.length > 0 && (
        <div className="tn-panel">
          <h2>{tr('bracketHeading', { players: tree.bracket_size ?? 0 })}</h2>
          <div className="tn-bracket">
            {tree.rounds.map((r) => (
              <div className="tn-round" key={r.round}>
                <h3><RoundName round={r.round} rounds={tree.rounds.length} /></h3>
                {r.nodes.map((n) => <Node key={n.slot} node={n} meId={meId} />)}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="tn-btn-row">
        <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">{tr('allTournaments')}</Link>
        {/* Tournaments Phase 5. The shareable face of this tournament: same bracket, no login, and
            the page a player sends to someone who does not have an account. A plain <a>, not next/
            Link — `/tournaments` is a different route group served through the intl middleware, and
            a client-side navigation into it would skip the locale resolution it depends on. */}
        <a className="tn-btn tn-btn-quiet" href={`/tournaments/${t.id}`} target="_blank" rel="noopener noreferrer">
          {tr('publicPage')}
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
  const tr = useTranslations('tournaments.room')
  const opponent = next.opponent?.username ?? tr('yourOpponent')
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
          {live ? tr('nextLive')
            : dueLater ? tr('nextScheduled')
            : waiting ? tr('nextUpNext')
            : tr('nextReady')}
        </h2>
        <p>
          {tr.rich('nextLine', {
            b: (c) => <b>{c}</b>,
            round: next.round,
            opponent,
            length: next.match_to,
          })}
          {dueLater
            // The whole point of the scheduled type: the board arrives at a time, not on a press.
            // Rendered in the reader's own locale — the server stores an instant, never a wall clock.
            ? <> {tr.rich('nextDealtAt', { b: (c) => <b>{c}</b>, when: appointment.toLocaleString() })}</>
            : waiting
              ? ` ${tr('nextOpensWithRound')}`
              : next.window_ends_at
                ? ` ${tr('nextSeatBy', { when: new Date(next.window_ends_at).toLocaleTimeString() })}`
                : ''}
        </p>
        {dueLater && (
          <RescheduleRow next={next} meId={meId} tournamentId={tournamentId}
                         appointment={appointment} onSchedule={onSchedule} />
        )}
      </div>
      {!waiting && (
        <Link className="tn-btn tn-btn-primary" href="/play/backgammon">
          {live ? tr('backToBoard') : tr('takeSeat')}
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
  const tr = useTranslations('tournaments.room')
  const [when, setWhen] = useState('')
  const [open, setOpen] = useState(false)

  const proposal = next.proposed_start_at ? new Date(next.proposed_start_at) : null
  const mine = !!proposal && !!meId && next.proposed_by === meId

  if (proposal) {
    return (
      <div className="tn-btn-row" style={{ marginTop: 10, alignItems: 'center' }}>
        <span className="tn-form-hint">
          {mine
            ? tr.rich('proposalMine', {
                b: (c) => <b>{c}</b>,
                when: proposal.toLocaleString(),
                opponent: next.opponent?.username ?? tr('them'),
              })
            : tr.rich('proposalTheirs', {
                b: (c) => <b>{c}</b>,
                when: proposal.toLocaleString(),
                opponent: next.opponent?.username ?? tr('yourOpponentCap'),
              })}
        </span>
        {!mine && (
          <button type="button" className="tn-btn tn-btn-primary"
                  onClick={() => onSchedule(() => tournamentApi.acceptProposal(tournamentId, next.node_id))}>
            {tr('accept')}
          </button>
        )}
        <button type="button" className="tn-btn tn-btn-quiet"
                onClick={() => onSchedule(() => tournamentApi.declineProposal(tournamentId, next.node_id))}>
          {mine ? tr('withdrawProposal') : tr('decline')}
        </button>
      </div>
    )
  }

  if (!open) {
    return (
      <div className="tn-btn-row" style={{ marginTop: 10 }}>
        <button type="button" className="tn-btn tn-btn-quiet" onClick={() => setOpen(true)}>
          {tr('proposeEarlier')}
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
        {tr('propose')}
      </button>
      <button type="button" className="tn-btn tn-btn-quiet" onClick={() => { setOpen(false); setWhen('') }}>
        {tr('cancel')}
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
  const tn = useTranslations('tournaments.node')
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
        {node.status === 'bye' ? tn('bye')
          : node.status === 'walkover' ? tn('walkover')
          : node.status === 'in_progress' ? tn('live')
          : node.status === 'ready' ? tn('ready')
          : tn('upcoming', { n: node.match_to })}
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
  const tn = useTranslations('tournaments.node')
  return (
    <div className={`tn-seat${won ? ' is-winner' : ''}`}>
      <span className="tn-seat-name">
        {player?.username ?? (bye ? '—' : tn('tbd'))}
      </span>
      <span className="tn-seat-score">{score ?? ''}</span>
    </div>
  )
}

/**
 * Named by DEPTH, exactly like the match-length ladder, so it reads right at every field size.
 *
 * A component rather than a function since Phase 7 — it needs a translator, and a hook in a plain
 * helper is a hook outside a render. It reuses `tournaments.rounds`, the namespace the PUBLIC bracket
 * page already fills: two names for the same round is how the same tournament ends up called
 * different things on two of its own pages.
 */
function RoundName({ round, rounds }: { round: number; rounds: number }) {
  const t = useTranslations('tournaments.rounds')
  if (round >= rounds) return <>{t('final')}</>
  if (round === rounds - 1) return <>{t('semis')}</>
  if (round === rounds - 2) return <>{t('quarters')}</>
  return <>{t('other', { n: round })}</>
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}
