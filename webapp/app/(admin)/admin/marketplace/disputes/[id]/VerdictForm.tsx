'use client'

import { useState } from 'react'
import { adminRuleDispute } from '@/lib/admin/marketplace-actions'
import { useGatedAction } from '../../../useGatedAction'

/**
 * MY CLOVER — the verdict (marketplace M4).
 *
 * ── The parcel question comes FIRST, and nothing is preselected ─────────────────────────────────
 * Ramin's ruling of 2026-08-18 hangs the whole decision on one fact: did the parcel come back to the
 * seller? So the form asks that before it offers a verdict, and it starts as `null` rather than
 * defaulting to "no" — a default would mean "we never asked" and "it was not returned" are stored as
 * the same answer, and the second one pays out a pot.
 *
 * Answering it then *decides* which verdicts are even offered: returned ⇒ re-draw is the only
 * outcome, because paying a seller in full for goods they have back is the double-benefit flaw the
 * ruling exists to close. The DB enforces the same biconditional
 * (`disputes_redraw_iff_returned`); this is the version that explains itself.
 *
 * 🎯 `useGatedAction` has THREE outcomes, not two. `{ok:true, pending:true}` means the verdict was
 * QUEUED for a second admin, not that it happened — telling an approval-level arbiter "done" would be
 * a lie about somebody's money.
 */
export default function VerdictForm({
  disputeId, sellerShareSun,
}: {
  disputeId: string
  /** Shown so an arbiter awarding postage can see what they are taking it out of. */
  sellerShareSun: number
}) {
  const { run, busy, err, ok } = useGatedAction({
    successMessage: 'Ruled. The escrow has moved and both sides have been told.',
    pendingMessage: 'Submitted for approval — a second admin has to agree before this settles.',
  })

  const [returned, setReturned] = useState<boolean | null>(null)
  const [verdict, setVerdict] = useState<'release_to_seller' | 'compensate_winner' | 'redraw' | ''>('')
  const [note, setNote] = useState('')
  // Kept as the RAW string. A numeric field must never rewrite what was typed; validity is reported.
  const [postage, setPostage] = useState('')

  const postageSun = (() => {
    const s = postage.trim()
    if (!s) return 0
    if (!/^\d{1,10}(\.\d{1,6})?$/.test(s)) return null
    const [whole, frac = ''] = s.split('.')
    return Number(whole) * 1_000_000 + Number(frac.padEnd(6, '0'))
  })()

  const noteOk = note.trim().length >= 10
  const ready = returned !== null && verdict !== '' && noteOk && postageSun !== null

  const choose = (isReturned: boolean) => {
    setReturned(isReturned)
    // A returned parcel has exactly one lawful verdict; an unreturned one has two, so the arbiter
    // picks. Clearing rather than guessing when they change their mind.
    setVerdict(isReturned ? 'redraw' : '')
    if (!isReturned) setPostage('')
  }

  const submit = () => {
    // Re-checked rather than trusted to the disabled attribute: `ready` is what the button reads, and
    // a form that only validates in the renderer is one keyboard shortcut away from not validating.
    if (!ready) return
    const chosen = verdict as Exclude<typeof verdict, ''>
    void run('rule', () => adminRuleDispute({
      disputeId,
      verdict: chosen,
      parcelReturned: returned!,
      note: note.trim(),
      postageSun: verdict === 'redraw' ? (postageSun ?? 0) : 0,
    }))
  }

  return (
    <section className="adm-panel">
      <h2 className="adm-h2">Rule on this dispute</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        This moves an escrowed pot. It cannot be undone, and both sides are told the reason you write.
      </p>

      {/* ── 1. the mandatory question ── */}
      <fieldset style={{ border: 0, padding: 0, margin: '0 0 1rem' }}>
        <legend className="adm-label">Did the parcel come back to the seller?</legend>
        <p className="muted" style={{ margin: '0 0 .5rem', fontSize: '.78rem' }}>
          Carriers usually return an uncollected parcel. If it came back, the seller has the item —
          paying them in full would mean they keep the goods and the money.
        </p>
        <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`adm-chip${returned === false ? ' active' : ''}`}
            onClick={() => choose(false)}
          >
            No — it is lost, destroyed or still out there
          </button>
          <button
            type="button"
            className={`adm-chip${returned === true ? ' active' : ''}`}
            onClick={() => choose(true)}
          >
            Yes — it was returned to sender
          </button>
        </div>
      </fieldset>

      {/* ── 2. the verdict, constrained by the answer above ── */}
      {returned !== null && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 1rem' }}>
          <legend className="adm-label">Verdict</legend>
          {returned ? (
            <p style={{ margin: 0 }}>
              <strong>The lottery is drawn again.</strong>{' '}
              <span className="muted">
                The seller keeps the item, nobody is paid from the pot, and it stays in escrow until a
                new winner is drawn. This is the only outcome available for a returned parcel.
              </span>
            </p>
          ) : (
            <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`adm-chip${verdict === 'release_to_seller' ? ' active' : ''}`}
                onClick={() => setVerdict('release_to_seller')}
              >
                Release the escrow to the seller
              </button>
              <button
                type="button"
                className={`adm-chip${verdict === 'compensate_winner' ? ' active' : ''}`}
                onClick={() => setVerdict('compensate_winner')}
              >
                Uphold — compensate the winner (strikes the seller)
              </button>
            </div>
          )}
        </fieldset>
      )}

      {/* ── 3. postage, only where there is a returned parcel to pay for ── */}
      {verdict === 'redraw' && (
        <div className="adm-field" style={{ marginBottom: '1rem' }}>
          <span className="adm-label">Postage to reimburse the seller (optional)</span>
          <input
            className="adm-input"
            type="text"
            inputMode="decimal"
            value={postage}
            onChange={(e) => setPostage(e.target.value)}
            placeholder="0"
            aria-invalid={postageSun === null || undefined}
            style={postageSun === null ? { borderColor: 'var(--err)' } : undefined}
          />
          <span className="muted" style={{ display: 'block', fontSize: '.72rem', marginTop: '.25rem' }}>
            {postageSun === null
              ? 'Enter it as a number, for example 12 or 12.5.'
              : `They posted it and got it back. Recorded here and paid from the platform's own share, so the seller/winner split of ${(sellerShareSun / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 })} is untouched.`}
          </span>
        </div>
      )}

      {/* ── 4. the reason, mandatory ── */}
      <div className="adm-field" style={{ marginBottom: '1rem' }}>
        <span className="adm-label">Why (both sides see this)</span>
        <textarea
          className="adm-input"
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What the evidence shows, and what it means for this parcel."
          style={{ resize: 'vertical', ...(note && !noteOk ? { borderColor: 'var(--err)' } : {}) }}
        />
        {note && !noteOk && (
          <span style={{ display: 'block', fontSize: '.72rem', color: 'var(--err)', marginTop: '.25rem' }}>
            At least 10 characters — somebody is losing money and is owed the reason.
          </span>
        )}
      </div>

      <button className="adm-btn primary" disabled={!ready || busy === 'rule'} onClick={submit}>
        {busy === 'rule' ? 'Ruling…' : 'Rule on this dispute'}
      </button>

      {err && <p style={{ color: 'var(--err)', marginTop: '.75rem' }}>{err}</p>}
      {ok && <p style={{ color: 'var(--ok, #2e6b50)', marginTop: '.75rem' }}>{ok}</p>}
    </section>
  )
}
