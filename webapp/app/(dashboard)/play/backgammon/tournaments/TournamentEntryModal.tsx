'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import { networkFromDbValue, explorerTxUrl } from '@/lib/network'
import { tournamentApi, trx, type Tournament, type TournamentEntryDetail } from '@/lib/games/tournaments'
import TournamentReceiptModal, { entryReceipt } from './TournamentReceiptModal'

/**
 * Buying a place in a paid tournament — entry-receipt Phase 2.
 *
 * ── What this is for ────────────────────────────────────────────────────────────────────────────
 * The money already moved exactly the way a lottery ticket's does: charged at registration, booked
 * only once the chain calls it final, refunded in full if the tournament never fills. What a player
 * never saw was that it moved. They pressed a button, watched a spinner, and were left with nothing
 * to look at and no way back to the transaction on-chain. This is the window onto it.
 *
 * ── Paid only, deliberately ─────────────────────────────────────────────────────────────────────
 * A free tournament keeps its single press. A three-step purchase flow with no purchase in it is
 * ceremony, and it would ask somebody to confirm spending nothing.
 *
 * ── 🩸 The three postures that are not cosmetic ─────────────────────────────────────────────────
 *
 * **1. Closing this window cancels nothing.** By the time the spinner is on screen the coin has left
 * the player's wallet; the modal is a window onto a transfer, not the transfer. So `paidRef` makes
 * close a hand-off — the parent refreshes and the page shows the pending state — and never an
 * attempt to undo something that already happened.
 *
 * **2. A vanished entry is an ANSWER, not an error.** A buy-in the chain reverts deletes the entry
 * row. During this poll an entry demonstrably existed a moment ago, so `null` means the payment did
 * not go through and nothing was charged. Treating it as a fault would spin forever on the one
 * outcome most in need of explaining.
 *
 * **3. Running out of the poll window is not a failure either.** Finality plus a reconciler tick can
 * outlast three minutes on a slow chain. The purchase is real and recorded; the window closes on a
 * PENDING state, exactly as the ticket modal does, rather than on a red error about somebody's money.
 *
 * ── 🎯 The receipt appears when the COIN LEAVES, not when the chain calls it final ───────────────
 * Finality on TRON is 19 confirmations — about a minute — and this product will not book money before
 * it, so that wait cannot honestly be shortened. But the DOCUMENT does not depend on finality: a
 * broadcast transaction with a hash is already a recorded fact, and the receipt is stamped PENDING to
 * say precisely that. It is handed over the instant `register` returns a hash, and the poll keeps
 * running behind it so the stamp upgrades to CONFIRMED in place. The alternative — which shipped, and
 * which Ramin sat through for two minutes on the first real paid entry — is a spinner in front of a
 * player whose money has already gone.
 */

/** Poll cadence and window. Finality (19 confirmations) plus a ≤60 s reconciler tick is the budget. */
const POLL_FIRST_MS = 1_200
const POLL_EVERY_MS = 1_800
const POLL_WINDOW_MS = 180_000

type Step = 'review' | 'paying' | 'done' | 'failed'

/**
 * Why it did not happen — and all three of these mean **nothing was charged**.
 *
 * `refused` is the wallet service answering "no" (an empty balance, most often): definite, and the
 * player may simply try again. `reverted` is the chain mining the transfer and failing it. `blocked`
 * is the server refusing the seat before any money was involved at all.
 */
type Failure = 'refused' | 'reverted' | 'blocked'

export default function TournamentEntryModal({
  tournament, resume, playerUsername, onClose, onSettled,
}: {
  tournament: Tournament
  /**
   * An entry that is already paying. Passed when a player reopens this from the page after closing
   * it mid-payment — the window resumes watching rather than starting a second purchase.
   */
  resume?: TournamentEntryDetail | null
  /** Printed on the receipt. Null is fine — the document simply omits the row. */
  playerUsername?: string | null
  onClose: () => void
  /** Fired whenever the tournament may have changed, so the page behind re-reads it. */
  onSettled: () => void
}) {
  const tr = useTranslations('tournaments.entry')
  const t = tournament

  const [step, setStep] = useState<Step>(resume ? 'paying' : 'review')
  const [busy, setBusy] = useState(false)
  const [entry, setEntry] = useState<TournamentEntryDetail | null>(resume ?? null)
  const [failure, setFailure] = useState<Failure>('refused')
  const [message, setMessage] = useState('')

  /** Once the charge is away this never goes back to false. Closing must not read as cancelling. */
  const paidRef = useRef(Boolean(resume))
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aliveRef = useRef(true)
  const returnRef = useRef<Element | null>(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const close = useCallback(() => {
    // Mid-payment this is a hand-off, not a cancellation: tell the page to re-read so it can show
    // the pending state, then get out of the way.
    if (paidRef.current) onSettled()
    onClose()
  }, [onClose, onSettled])

  /* ── the shell's manners: Escape, focus, and a page that must not scroll underneath ── */
  useEffect(() => {
    returnRef.current = document.activeElement
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) close() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
      if (returnRef.current instanceof HTMLElement) returnRef.current.focus()
    }
  }, [busy, close])

  /* ── the poll ── */

  const poll = useCallback((deadline: number) => {
    const tick = async () => {
      let e: TournamentEntryDetail | null | undefined
      try {
        e = await tournamentApi.myEntry(t.id)
      } catch {
        // A dropped request is not an outcome. Say nothing and ask again — the alternative is
        // announcing a failed payment because one fetch timed out.
        e = undefined
      }
      if (!aliveRef.current) return

      if (e === null) {
        // 🩸 Trap 2. The row is gone, so the buy-in reverted: nothing was charged and the seat is free.
        setFailure('reverted'); setMessage(''); setStep('failed'); setBusy(false); onSettled()
        return
      }

      if (e) {
        setEntry(e)

        /*
         * 🎯 HAND THE DOCUMENT OVER THE MOMENT THE COIN HAS DEMONSTRABLY LEFT — within a second or
         * two — instead of holding a spinner until the chain calls it final.
         *
         * Finality on TRON is 19 confirmations, about a minute, and this product will not book money
         * before it. So the wait cannot be shortened honestly — but the RECEIPT does not depend on
         * finality: a broadcast transaction with a hash is a fact that has been recorded, and the
         * document is stamped PENDING to say exactly that. Polling continues behind it, so the stamp
         * flips to CONFIRMED in place with nobody watching a spinner. Ramin sat in front of that
         * spinner for two minutes on the first real paid entry.
         */
        if (e.tx_hash) { setStep('done'); setBusy(false) }

        // `refunded` here means the buy-in landed after registration closed — the money genuinely
        // arrived and is already queued to go straight back. It is finished, not failing.
        if (e.status === 'confirmed' || e.status === 'refunded') { setBusy(false); onSettled(); return }
      }

      if (Date.now() > deadline) {
        // Slow, not broken. The receipt is already on screen saying PENDING, and the reconciler will
        // finish this without anybody watching — so there is nothing left to do but stop asking.
        setBusy(false); onSettled()
        return
      }
      timerRef.current = setTimeout(() => { void tick() }, POLL_EVERY_MS)
    }
    timerRef.current = setTimeout(() => { void tick() }, POLL_FIRST_MS)
  }, [t.id, onSettled])

  /** A resumed window has nothing to press: it is already watching. */
  useEffect(() => {
    if (resume) poll(Date.now() + POLL_WINDOW_MS)
    // Intentionally once, on mount: `poll` schedules its own continuation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const enter = async () => {
    setBusy(true)
    setMessage('')
    try {
      const updated = await tournamentApi.register(t.id)
      // From here the charge is either away or definitively refused — and a refusal threw. Never
      // release this flag.
      paidRef.current = true
      setStep('paying')
      // `register` hands back the whole tournament, and `viewer.entry` rides on it — so the first
      // state comes free, WITH the transaction hash, because `ChargeEntryAsync` writes it before
      // returning. That means the receipt can be on screen immediately rather than one poll later.
      const fresh = updated?.viewer?.entry
      if (fresh) {
        setEntry(fresh)
        if (fresh.tx_hash) { setStep('done'); setBusy(false) }
      }
      poll(Date.now() + POLL_WINDOW_MS)
    } catch (err) {
      // The server answered and refused. Nothing moved, the seat row was removed, and the player may
      // try again — `RegisterAsync` only deletes on a DEFINITE refusal for exactly this reason.
      const msg = err instanceof Error ? err.message : ''
      setFailure(/entry fee could not be paid/i.test(msg) ? 'refused' : 'blocked')
      setMessage(msg)
      setStep('failed')
      setBusy(false)
    }
  }

  if (typeof document === 'undefined') return null

  /*
   * The last step IS the receipt — the document takes over the whole overlay, exactly as the ticket's
   * does. The PENDING stamp carries through: a purchase that outran the poll window is real and
   * recorded, and it gets the same paper with an honest state on it rather than an error.
   *
   * `entryReceipt` returns null when nothing moved, which on a paid tournament only happens in the
   * moment before the transaction row exists. The plain confirmation below is the fallback.
   */
  if (step === 'done' && entry) {
    // The entry's own status is the truth: `confirming` prints PENDING, `confirmed` prints
    // CONFIRMED. Because the poll keeps updating `entry` behind this, the stamp upgrades in place.
    const doc = entryReceipt(t, entry, playerUsername ?? null)
    if (doc) return <TournamentReceiptModal receipt={doc} onClose={close} />
  }

  const symbol = 'TRX'
  const net = networkFromDbValue(entry?.network ?? t.network)
  const hash = entry?.tx_hash ?? null
  /** What was CHARGED, from the transaction — never the advertised price. Null until one exists. */
  const charged = entry?.amount_sun ?? null
  const seatsLeft = Math.max(0, t.capacity - t.entries_held)
  /** The chain has not called it final yet. Read from the entry, never from a local flag. */
  const settling = entry != null && entry.status !== 'confirmed' && entry.status !== 'refunded'

  /* What the field would play for, as a PROJECTION — and labelled as one. It belongs here, where a
     player is deciding, and never on a saved document: "you are playing for 72.8 TRX" becomes false
     the moment the field comes in smaller. */
  const collected = t.entries_confirmed * t.buy_in_sun
  const projected = Math.max(0, collected - Math.floor((collected * (t.rake_bps + t.creator_fee_bps)) / 10000))

  const stepIndex = step === 'review' ? 0 : step === 'paying' ? 1 : 2

  return createPortal(
    <div className="tem-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close() }}>
      <div className="tem" role="dialog" aria-modal="true" aria-labelledby="tem-t">

        <header className="tem-head">
          <button type="button" className="tem-x" onClick={close} disabled={busy} aria-label={tr('close')}>×</button>
          <p className="tem-kicker">{tr('kicker')}</p>
          <h2 className="tem-title" id="tem-t">{t.title}</h2>
          <ol className="tem-steps" aria-hidden="true">
            {[tr('stepReview'), tr('stepPaying'), tr('stepDone')].map((label, i) => (
              <li key={i} className={i < stepIndex ? 'is-past' : i === stepIndex ? 'is-now' : ''}>
                <span className="tem-step-n">{i < stepIndex ? '✓' : i + 1}</span>
                <span className="tem-step-l">{label}</span>
              </li>
            ))}
          </ol>
        </header>

        <div className="tem-body">

          {/* ── 1. review ─────────────────────────────────────────────────────────────────────── */}
          {step === 'review' && (
            <>
              <div className="tem-price">
                <span className="tem-price-l">{tr('youPay')}</span>
                <span className="tem-price-v">{trx(t.buy_in_sun)} {symbol}</span>
              </div>

              <dl className="tem-facts">
                <Fact k={tr('factHost')} v={t.creator?.username ?? tr('aCreator')} />
                <Fact k={tr('factField')} v={tr('factFieldValue', { held: t.entries_held, capacity: t.capacity })} />
                <Fact k={tr('factFormat')} v={tr(t.type === 'scheduled' ? 'formatScheduled' : 'formatLive')} />
                <Fact k={tr('factClock')} v={t.speed} />
                <Fact k={tr('factFinal')} v={tr('factFinalValue', { n: t.match_lengths?.final ?? 1 })} />
                <Fact
                  k={tr('factPlayingFor')}
                  v={projected > 0 ? tr('factPlayingForValue', { amount: trx(projected), symbol })
                                   : tr('factPlayingForNothingYet')}
                  hint={tr('projectionNote')}
                />
              </dl>

              {/* 🎯 The one thing a player must be told BEFORE paying, and it is a promise rather
                  than a disclaimer: below the minimum nothing is kept. */}
              <p className="tem-promise">
                <span className="tem-promise-mark" aria-hidden="true">↩</span>
                {tr('refundPromise', { min: t.min_players })}
              </p>
              <p className="tem-note">{tr('leavesWalletNote', { symbol })}</p>
              {seatsLeft <= 2 && seatsLeft > 0 && (
                <p className="tem-note tem-note-warm">{tr('seatsLeft', { n: seatsLeft })}</p>
              )}

              <div className="tem-row">
                <button type="button" className="tn-btn tn-btn-quiet" onClick={close} disabled={busy}>
                  {tr('cancel')}
                </button>
                <button type="button" className="tn-btn tn-btn-primary" onClick={() => void enter()} disabled={busy} autoFocus>
                  {busy ? tr('paying') : tr('payAndEnter', { amount: trx(t.buy_in_sun), symbol })}
                </button>
              </div>
            </>
          )}

          {/* ── 2. processing ─────────────────────────────────────────────────────────────────── */}
          {step === 'paying' && (
            <div className="tem-wait">
              <div className="tem-spin" aria-hidden="true" />
              <p className="tem-wait-t">
                {entry?.status === 'confirming' ? tr('onChainTitle') : tr('sendingTitle')}
              </p>
              <p className="tem-wait-b">
                {/* Two genuinely different sentences. Before the broadcast we are asking a wallet to
                    send; after it, the coin is GONE and only finality is outstanding. Saying "we are
                    processing your payment" through both would understate the second. */}
                {entry?.status === 'confirming' ? tr('onChainBody') : tr('sendingBody')}
              </p>

              {charged != null && (
                <p className="tem-charged">{tr('charged', { amount: trx(charged), symbol })}</p>
              )}

              {hash
                ? (
                  <a className="tem-chain" href={explorerTxUrl(hash, net)} target="_blank" rel="noopener noreferrer">
                    🔗 {tr('viewOnChain')} · <span className="tem-hash">{hash.slice(0, 10)}…</span>
                  </a>
                )
                : <p className="tem-note">{tr('hashSoon')}</p>}

              <p className="tem-note">{tr('safeToClose')}</p>
            </div>
          )}

          {/* ── 3. done, WITHOUT a document. Only reachable when nothing was charged — the receipt
                 above takes over in every paid case. It reads the entry's own status rather than a
                 flag, so it can never congratulate somebody whose buy-in is still settling. ── */}
          {step === 'done' && (
            <div className="tem-wait">
              <div className={`tem-seal${settling ? ' is-pending' : ''}`} aria-hidden="true">
                {settling ? '⏳' : '✓'}
              </div>
              <p className="tem-wait-t">{settling ? tr('pendingTitle') : tr('doneTitle')}</p>
              <p className="tem-wait-b">
                {settling ? tr('pendingBody')
                  : entry?.status === 'refunded' ? tr('lateBody')
                  : tr('doneBody', { min: t.min_players })}
              </p>

              {charged != null && (
                <p className="tem-charged">{tr('charged', { amount: trx(charged), symbol })}</p>
              )}

              {hash && (
                <a className="tem-chain" href={explorerTxUrl(hash, net)} target="_blank" rel="noopener noreferrer">
                  🔗 {tr('viewOnChain')} · <span className="tem-hash">{hash.slice(0, 10)}…</span>
                </a>
              )}

              <div className="tem-row">
                <button type="button" className="tn-btn tn-btn-primary" onClick={close} autoFocus>
                  {tr('doneClose')}
                </button>
              </div>
            </div>
          )}

          {/* ── nothing happened. All three failures mean NOTHING WAS CHARGED. ────────────────── */}
          {step === 'failed' && (
            <div className="tem-wait">
              <div className="tem-seal is-bad" aria-hidden="true">!</div>
              <p className="tem-wait-t">{tr(failure === 'reverted' ? 'revertedTitle' : 'refusedTitle')}</p>
              <p className="tem-wait-b">
                {failure === 'reverted' ? tr('revertedBody')
                  : failure === 'blocked' ? (message || tr('blockedBody'))
                  : (message || tr('refusedBody'))}
              </p>
              <p className="tem-note tem-note-good">{tr('nothingCharged')}</p>
              <div className="tem-row">
                <button type="button" className="tn-btn tn-btn-quiet" onClick={close}>{tr('close')}</button>
                <button
                  type="button"
                  className="tn-btn tn-btn-primary"
                  autoFocus
                  onClick={() => {
                    // A refusal is definite and the seat row was removed, so trying again is a clean
                    // second attempt rather than a retry of something half-done.
                    paidRef.current = false
                    setEntry(null); setMessage(''); setStep('review')
                  }}
                >
                  {tr('tryAgain')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function Fact({ k, v, hint }: { k: string; v: string; hint?: string }) {
  return (
    <div className="tem-fact">
      <dt>{k}</dt>
      <dd>
        {v}
        {hint && <span className="tem-fact-hint">{hint}</span>}
      </dd>
    </div>
  )
}
