'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useDarkDashboard } from '../../../useDarkDashboard'
import {
  tournamentApi, byesFor, bracketSizeFor, trx,
  type Tournament, type TournamentOptions,
} from '@/lib/games/tournaments'
import CreateTournament from './CreateTournament'
import './tournaments.css'

/**
 * /play/backgammon/tournaments — the list, and the host's create form. Tournaments Phase 1.
 *
 * ⚠️ There is no ENGINE yet. Phase 1 can create a tournament, publish it, take registrations and
 * cancel with a full release; nothing draws a bracket or plays a round — that is Phase 3. The page
 * says so out loud rather than letting a filled tournament look like it is about to start, because a
 * product that quietly does nothing is worse than one that tells you what it cannot do yet.
 */
export default function TournamentsClient() {
  useDarkDashboard()

  const [list, setList] = useState<Tournament[]>([])
  const [open, setOpen] = useState(true)
  const [options, setOptions] = useState<TournamentOptions | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  // A plain function, for the buttons. The mount load runs inside the effect below instead of
  // calling this one: an effect whose body sets state synchronously cascades renders, and eslint
  // refuses it — which is the same async-IIFE-with-an-`alive`-flag shape `PlayHubClient` already uses.
  const load = useCallback(async () => {
    const data = await tournamentApi.list('backgammon')
    setList(data?.tournaments ?? [])
    setOpen(data?.open ?? false)
    setError(null)
  }, [])

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const data = await tournamentApi.list('backgammon')
        if (!alive) return
        setList(data?.tournaments ?? [])
        setOpen(data?.open ?? false)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not load tournaments.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [])

  // Whether this viewer may host is the server's answer, not a guess from a role in a JWT. It is a
  // separate call because it is only interesting to a creator, and the list is interesting to
  // everyone — a guest must never be made to wait on an authenticated request.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const o = await tournamentApi.options()
        if (alive) setOptions(o)
      } catch {
        /* not signed in, or not a creator: the button simply does not appear */
      }
    })()
    return () => { alive = false }
  }, [])

  return (
    <div className="tn">
      <div className="tn-in">
        <header className="tn-head">
          <div className="tn-mark" aria-hidden>🏆</div>
          <div>
            <h1>Tournaments</h1>
            <p>Single elimination, provably fair, hosted by creators.</p>
          </div>
          <div className="tn-head-spacer" />
          {options?.can_host && !creating && (
            <button className="tn-btn tn-btn-primary" onClick={() => setCreating(true)}>
              Host a tournament
            </button>
          )}
        </header>

        {/* The honest state of the feature. Removed in Phase 3, when a bracket can actually run. */}
        <div className="tn-note tn-note-warn">
          <b>Early access.</b> You can create a tournament and take registrations today. Drawing the
          bracket and playing the rounds arrive in the next update, so nothing starts yet — and entry
          is free until prize payouts are live.
        </div>

        {!open && !loading && (
          <div className="tn-note">
            Tournaments are not open to everyone yet. You are seeing this because you are an admin.
          </div>
        )}

        {error && <div className="tn-note tn-note-error">{error}</div>}

        {creating && options && (
          <CreateTournament
            options={options}
            onClose={() => setCreating(false)}
            onCreated={() => { setCreating(false); void load() }}
          />
        )}

        {loading ? (
          <div className="tn-empty">Loading…</div>
        ) : list.length === 0 ? (
          <div className="tn-empty">
            No tournaments yet.{options?.can_host ? ' Host the first one.' : ''}
          </div>
        ) : (
          <div className="tn-list">
            {list.map((t) => <TournamentCard key={t.id} t={t} />)}
          </div>
        )}
      </div>
    </div>
  )
}

function TournamentCard({ t }: { t: Tournament }) {
  const filled = t.capacity > 0 ? Math.min(100, (t.entries_confirmed / t.capacity) * 100) : 0
  const byes = byesFor(t.entries_confirmed)

  return (
    <Link href={`/play/backgammon/tournaments/${t.id}`} className="tn-card">
      <div className="tn-card-top">
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <h2 className="tn-card-title">{t.title}</h2>
          <p className="tn-card-by">
            by {t.creator?.username ?? 'a creator'}
            {t.viewer.is_creator && ' · yours'}
            {t.viewer.entry_status === 'confirmed' && ' · you are in'}
          </p>
        </div>
        <span className={`tn-pill tn-pill-${t.status}`}>{label(t.status)}</span>
      </div>

      <div className="tn-facts">
        <span><b>{t.capacity}</b> players</span>
        <span>Entry <b>{t.is_free ? 'free' : `${trx(t.buy_in_sun)} TRX`}</b></span>
        <span>Final to <b>{t.match_lengths?.final ?? 1}</b></span>
        {t.registration_closes_at && (
          <span>Closes <b>{new Date(t.registration_closes_at).toLocaleString()}</b></span>
        )}
      </div>

      {t.status === 'registration' && (
        <div className="tn-meter">
          <div className="tn-meter-bar">
            <div className="tn-meter-fill" style={{ width: `${filled}%` }} />
          </div>
          <p className="tn-meter-note">
            {t.entries_confirmed} of {t.capacity} seats taken
            {/* A field that is not a power of two is filled out with byes drawn by the same
                provably-fair permutation as the pairings — nobody who entered is turned away. */}
            {t.entries_confirmed >= 2 && byes > 0 &&
              ` · a ${bracketSizeFor(t.entries_confirmed)} bracket with ${byes} bye${byes === 1 ? '' : 's'} if it drew now`}
            {t.entries_confirmed < t.min_players &&
              ` · needs ${t.min_players - t.entries_confirmed} more or it refunds`}
          </p>
        </div>
      )}
    </Link>
  )
}

function label(status: Tournament['status']): string {
  switch (status) {
    case 'registration': return 'Open'
    case 'drawing': return 'Drawing'
    case 'running': return 'Live'
    case 'draft': return 'Draft'
    case 'finished': return 'Finished'
    case 'cancelled': return 'Cancelled'
    default: return status
  }
}
