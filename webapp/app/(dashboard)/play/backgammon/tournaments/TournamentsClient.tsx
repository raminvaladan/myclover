'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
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
 * 🌐 Translated in Phase 7. Phase 5 translated the PUBLIC bracket pages only, on the argument that a
 * URL locale exists for the pages Google indexes; the authed room was left in English and then grew
 * more of it in Phase 6. It shares the `tournaments` namespace with the public pages rather than
 * opening a second one, so a status name means the same word in both places.
 *
 * 🩸 Until Phase 7 this page carried a Phase 1 notice — "drawing the bracket and playing the rounds
 * arrive in the next update… entry is free until prize payouts are live" — with a comment saying it
 * would be removed in Phase 3. Phase 3 shipped the engine, Phase 4 shipped the payouts, and the
 * notice stayed, telling every visitor for four phases that the feature did not work yet. A note that
 * describes a phase has to be deleted by that phase; this one is gone.
 */
export default function TournamentsClient() {
  useDarkDashboard()
  const t = useTranslations('tournaments.room')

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
        if (alive) setError(e instanceof Error ? e.message : t('loadError'))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
    // `t` is in the deps because the fallback message reads it. next-intl's translator is stable for
    // a given locale, so this re-runs on a language switch and never otherwise — which is right: the
    // list should come back in the new language too.
  }, [t])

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
            <h1>{t('heading')}</h1>
            <p>{t('lede')}</p>
          </div>
          <div className="tn-head-spacer" />
          {options?.can_host && !creating && (
            <button className="tn-btn tn-btn-primary" onClick={() => setCreating(true)}>
              {t('host')}
            </button>
          )}
        </header>

        {!open && !loading && <div className="tn-note">{t('adminOnly')}</div>}

        {error && <div className="tn-note tn-note-error">{error}</div>}

        {creating && options && (
          <CreateTournament
            options={options}
            onClose={() => setCreating(false)}
            onCreated={() => { setCreating(false); void load() }}
          />
        )}

        {loading ? (
          <div className="tn-empty">{t('loading')}</div>
        ) : list.length === 0 ? (
          <div className="tn-empty">{options?.can_host ? t('emptyHost') : t('empty')}</div>
        ) : (
          <div className="tn-list">
            {list.map((item) => <TournamentCard key={item.id} t={item} />)}
          </div>
        )}
      </div>
    </div>
  )
}

function TournamentCard({ t }: { t: Tournament }) {
  const tr = useTranslations('tournaments.room')
  const ts = useTranslations('tournaments.status')
  const filled = t.capacity > 0 ? Math.min(100, (t.entries_confirmed / t.capacity) * 100) : 0
  const byes = byesFor(t.entries_confirmed)

  return (
    <Link href={`/play/backgammon/tournaments/${t.id}`} className="tn-card">
      <div className="tn-card-top">
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <h2 className="tn-card-title">{t.title}</h2>
          <p className="tn-card-by">
            {tr('by', { name: t.creator?.username ?? tr('aCreator') })}
            {t.viewer.is_creator && ` · ${tr('yours')}`}
            {t.viewer.entry_status === 'confirmed' && ` · ${tr('youAreIn')}`}
          </p>
        </div>
        {/* The same status words the public bracket page uses — one feature, one vocabulary. The
            pill is uppercased by CSS, so the shared lowercase strings read correctly in both. */}
        <span className={`tn-pill tn-pill-${t.status}`}>{ts(t.status)}</span>
      </div>

      <div className="tn-facts">
        <span>{tr.rich('playersFact', { b: (c) => <b>{c}</b>, count: t.capacity })}</span>
        <span>{tr.rich('entryFact', {
          b: (c) => <b>{c}</b>,
          value: t.is_free ? tr('free') : tr('trx', { amount: trx(t.buy_in_sun) }),
        })}</span>
        <span>{tr.rich('finalToFact', { b: (c) => <b>{c}</b>, n: t.match_lengths?.final ?? 1 })}</span>
        {t.registration_closes_at && (
          <span>{tr.rich('closesFact', {
            b: (c) => <b>{c}</b>,
            when: new Date(t.registration_closes_at).toLocaleString(),
          })}</span>
        )}
      </div>

      {t.status === 'registration' && (
        <div className="tn-meter">
          <div className="tn-meter-bar">
            <div className="tn-meter-fill" style={{ width: `${filled}%` }} />
          </div>
          <p className="tn-meter-note">
            {tr('seatsTaken', { taken: t.entries_confirmed, total: t.capacity })}
            {/* A field that is not a power of two is filled out with byes drawn by the same
                provably-fair permutation as the pairings — nobody who entered is turned away. */}
            {t.entries_confirmed >= 2 && byes > 0 &&
              ` · ${tr(byes === 1 ? 'wouldDrawOneBye' : 'wouldDrawByes',
                { size: bracketSizeFor(t.entries_confirmed), byes })}`}
            {t.entries_confirmed < t.min_players &&
              ` · ${tr('needsMore', { n: t.min_players - t.entries_confirmed })}`}
          </p>
        </div>
      )}
    </Link>
  )
}
