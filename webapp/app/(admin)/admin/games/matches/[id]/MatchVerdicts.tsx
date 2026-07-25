'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminOpenGameDispute, adminVoidGameMatch, adminAwardGameMatch, type ActionResult,
} from '@/lib/admin/games-actions'

/**
 * The three ways a match can be ended by a human (Games Phase 6's actions, Games Phase 7's buttons).
 *
 * Every one of them calls a DATABASE function that settles or refunds AND flips the status in one
 * transaction, asserting the per-match ledger invariant before it commits. This component therefore
 * has no idea what anything pays — it names a match and a winner, and the function re-derives the rest
 * at execution time. That matters most for the approval path: a request can be approved hours after it
 * was filed, and a queued payload must not be able to pin a stale number.
 */

type Seat = { id: string; label: string }
type Msg = { kind: 'ok' | 'err'; text: string } | null

const OPEN_STATUSES = ['open_challenge', 'matched', 'staking', 'in_progress', 'adjudicating']

export default function MatchVerdicts({
  matchId, status, staked, playerA, playerB, canModerate, canAdjudicate,
}: {
  matchId: string
  status: string
  staked: boolean
  playerA: { id: string | null; label: string }
  playerB: Seat | null
  canModerate: boolean
  canAdjudicate: boolean
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [reason, setReason] = useState('')
  const [winner, setWinner] = useState('')

  const run = (what: string, fn: () => Promise<ActionResult>, okText: string) => {
    setMsg(null); setBusy(what)
    start(async () => {
      try {
        const r = await fn()
        setBusy(null)
        if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
        if (r.pending) { setMsg({ kind: 'ok', text: 'Submitted for approval — a senior admin will review it.' }); return }
        setMsg({ kind: 'ok', text: okText })
        setReason(''); setWinner('')
        router.refresh()
      } catch (e) {
        setBusy(null); setMsg({ kind: 'err', text: (e as Error)?.message || 'Action failed — please try again.' })
      }
    })
  }

  const live = OPEN_STATUSES.includes(status)
  const disputed = status === 'adjudicating'
  const seats: Seat[] = [
    ...(playerA.id ? [{ id: playerA.id, label: playerA.label }] : []),
    ...(playerB ? [playerB] : []),
  ]

  // Nothing here can act on a match that has already ended — the functions refuse it anyway (they answer
  // `already_ended_*` rather than throwing), and offering a button that is guaranteed to fail is worse
  // than not offering it.
  if (!live) {
    return (
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Verdicts</h3><span>closed</span></div>
        <p className="adm-statusline" style={{ margin: 0 }}>
          This match has already ended, so there is nothing left to rule on. Ending one is a single
          transaction that also settles it — there is no second step that could still be pending.
        </p>
      </div>
    )
  }

  if (!canModerate && !canAdjudicate) {
    return (
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Verdicts</h3></div>
        <p className="adm-statusline" style={{ margin: 0 }}>
          You can inspect this match but not rule on it — that needs <b>Live ops</b> or <b>Adjudicate disputes</b>.
        </p>
      </div>
    )
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Verdicts</h3>
        {staked && <span className="adm-pill drawing">real funds</span>}
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.7rem' }}>{msg.text}</div>}

      <label className="adm-field">
        <span>Reason <i className="adm-fieldhint">recorded on the match and in the audit log</i></span>
        <textarea
          className="adm-textarea" rows={2} maxLength={500} value={reason}
          placeholder="What happened, in the words you would use to explain it to the player who loses."
          onChange={(e) => setReason(e.target.value)}
        />
      </label>

      <div className="adm-actbar" style={{ flexWrap: 'wrap', gap: '.6rem' }}>
        {canModerate && !disputed && (
          <button
            type="button" className="adm-btn ghost" disabled={!!busy || pending || !reason.trim()}
            onClick={() => run('dispute', () => adminOpenGameDispute(matchId, reason), 'The match is parked for adjudication — the clock will not decide it now.')}
          >
            {busy === 'dispute' ? 'Opening…' : 'Open a dispute'}
          </button>
        )}
        {canModerate && (
          <button
            type="button" className="adm-btn danger" disabled={!!busy || pending}
            onClick={() => run('void', () => adminVoidGameMatch(matchId, reason), staked ? 'Voided — both stakes are refunded and both holds released.' : 'Voided.')}
          >
            {busy === 'void' ? 'Voiding…' : staked ? 'Void & refund both' : 'Void the match'}
          </button>
        )}
      </div>

      {!disputed && canModerate && (
        <p className="adm-statusline" style={{ marginTop: '.6rem' }}>
          <b>Opening a dispute</b> costs nobody anything: the stakes simply stay held and the clock stops being
          allowed to decide the match while a human looks at it. <b>Voiding</b> ends it with no result — on a staked
          match both stakes go back, and it costs nothing on-chain because nothing ever moved.
        </p>
      )}

      {/* Awarding is the only action here that moves coin between two accounts, so it is deliberately
          separated from the other two and gated on its own capability. */}
      {disputed && (
        <div style={{ marginTop: '1rem', borderTop: '1px solid var(--bd)', paddingTop: '1rem' }}>
          {canAdjudicate ? (
            <>
              <label className="adm-field">
                <span>Award the match to</span>
                <select className="adm-select" value={winner} onChange={(e) => setWinner(e.target.value)}>
                  <option value="">Choose a player…</option>
                  {seats.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>
              <button
                type="button" className="adm-btn primary" disabled={!!busy || pending || !winner}
                onClick={() => run('award', () => adminAwardGameMatch(matchId, winner, reason), 'Ruled. The ledger is settled; the transfer is picked up within ~20s and confirms on-chain about a minute later.')}
              >
                {busy === 'award' ? 'Ruling…' : 'Award and settle the pot'}
              </button>
              <p className="adm-statusline" style={{ marginTop: '.6rem' }}>
                This settles the match in one transaction and hands the pot, minus the rake, to the player you choose.
                The coin has <b>not</b> moved when the button returns: the settlement sweeper picks the match up within
                about 20 seconds and the chain confirms roughly a minute after that.
              </p>
            </>
          ) : (
            <p className="adm-statusline" style={{ margin: 0 }}>
              Ruling on a disputed match moves real funds and needs the <b>Adjudicate disputes</b> capability.
              You can still void it above, which refunds both players.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
