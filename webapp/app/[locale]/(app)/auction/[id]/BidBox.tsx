'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { coinLabel, parseCoinToSun, type AuctionBoard } from '@/lib/marketplace/auctions'
import {
  buyNow, getAffordability, placeBid, retractBid, type Affordability,
} from '@/lib/marketplace/auctions-client'

/**
 * The bid box. Marketplace A2.
 *
 * ── 🎯 It collects a MAXIMUM, and it has to say so ──────────────────────────────────────────────
 * `claim_auction_bid` holds the bidder's authorised ceiling, not the price the board will show,
 * because the ceiling is what the platform may be asked to capture. So somebody who authorises 500
 * while the board sits at 60 has 500 reserved out of their wallet — and if the UI let them believe
 * they had "bid 60", the first thing they would do is go looking for the missing 440. The handoff
 * named this the single most likely support ticket this phase can create, and called it a copy
 * problem rather than a code one. Hence: the field is labelled a maximum, the hold is stated in
 * numbers before they commit, and the confirmation repeats it.
 *
 * ── 🩸 A number field must never rewrite what was typed ─────────────────────────────────────────
 * `type="text"` + `inputMode="decimal"`, the raw string kept exactly as entered, validity REPORTED
 * rather than enforced by mutation. A field that reformats mid-keystroke eats the decimal point the
 * moment somebody types "1." — see `numeric-input-must-not-rewrite`, and `ProductFields.tsx`, which
 * already does this for the estimated-value field. This is that same approach, not a second one.
 *
 * ── The server's token is the truth ─────────────────────────────────────────────────────────────
 * Everything this component shows before a bid is a PREDICTION: the minimum, the affordability, who
 * is winning. The board can move between the read and the press. Every refusal is therefore rendered
 * from the token that came back — `too_low:<min>` carries the real minimum in it, and that number is
 * shown in preference to anything computed here.
 *
 * ── 🎯 Buy-It-Now, A5 — and it is a different KIND of press ─────────────────────────────────────
 * A bid reserves money and waits for a clock. A Buy-It-Now **ends the auction on the press** and owes
 * payment immediately, so it gets a confirmation step of its own: the first press shows the exact
 * number and what it will do, the second commits. That is not decoration — it is the only
 * irreversible button on this page, and every other irreversible control on this platform asks twice.
 *
 * 🩸 The two presses share one slot, so they carry DISTINCT `key`s. Two conditionally-rendered
 * buttons in the same position are ONE DOM node to React, which keeps the click handler of the first
 * across the swap — `react-conditional-button-slot-trap`, paid for once already on a wizard.
 */
export default function BidBox({
  auction, onDone,
}: {
  auction: AuctionBoard
  /** Re-read the board. Called after every outcome — including the refusals, which move the board. */
  onDone: () => Promise<unknown>
}) {
  const t = useTranslations('auctions')
  const locale = useLocale()

  const [raw, setRaw] = useState('')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [afford, setAfford] = useState<Affordability | null>(null)
  /** Distinguishes "not asked yet / could not tell" from "asked, and the answer is a number". */
  const [affordAsked, setAffordAsked] = useState(false)
  /** A5. The Buy-It-Now confirmation step — see the file header for why it exists. */
  const [confirmBuy, setConfirmBuy] = useState(false)

  const you = auction.you
  const minSun = you.min_next_sun

  // Asked once when the box appears, and again after a bid — never on a timer. It reads the chain
  // over HTTP, which is why it is a separate call from the board poll.
  useEffect(() => {
    if (!you.signed_in || you.is_seller) return
    let alive = true
    void getAffordability(auction.id).then((a) => {
      if (!alive) return
      setAfford(a)
      setAffordAsked(true)
    })
    return () => { alive = false }
  }, [auction.id, you.signed_in, you.is_seller])

  const typedSun = useMemo(() => parseCoinToSun(raw), [raw])

  /**
   * What is wrong with what they have typed, if anything — REPORTED, never corrected.
   * `null` means "nothing to say yet", which is not the same as "valid".
   */
  const problem: string | null = useMemo(() => {
    if (raw.trim() === '') return null
    if (typedSun === null) return t('bidBox.notANumber')
    if (typedSun < minSun) return t('bidBox.belowMinimum', { min: coinLabel(minSun, locale) })
    // Only claimed when we actually know. `afford === null` is an unreachable wallet service, and
    // rendering that as "you cannot afford this" would be a lie about somebody's own money.
    if (afford && typedSun > afford.available_sun) {
      return t('bidBox.overBalance', { available: coinLabel(afford.available_sun, locale) })
    }
    return null
  }, [raw, typedSun, minSun, afford, t, locale])

  const canSubmit = !busy && typedSun !== null && typedSun >= minSun

  async function submit() {
    if (!canSubmit || typedSun === null) return
    setBusy(true)
    setOutcome(null)
    try {
      const r = await placeBid(auction.id, typedSun)
      setOutcome(r.outcome)
      if (r.outcome === 'ok') setRaw('')
      // Every outcome moves something worth re-reading: `ok` and `outbid_by_proxy` both change the
      // board price, and a refusal may mean somebody else got there first.
      await onDone()
      void getAffordability(auction.id).then(setAfford)
    } catch (e) {
      setOutcome(`error:${e instanceof Error ? e.message : ''}`)
    } finally {
      setBusy(false)
    }
  }

  /**
   * A5. Take the seller's price and end the auction.
   *
   * 🩸 No amount is sent. The price is the seller's, on the auction row — a client that could send an
   * amount could send a different one, and the whole meaning of a Buy-It-Now is that the price is not
   * negotiable. `auction.buy_now_price_sun` here is for DISPLAY, and the server's own copy decides.
   */
  async function commitBuyNow() {
    setBusy(true)
    setOutcome(null)
    try {
      const r = await buyNow(auction.id)
      setOutcome(`buynow:${r.outcome}`)
      // Every outcome is worth a re-read: `ok` ended the auction, and a refusal usually means the
      // board moved — which is exactly the thing the page must stop showing stale.
      await onDone()
      void getAffordability(auction.id).then(setAfford)
    } catch (e) {
      setOutcome(`error:${e instanceof Error ? e.message : ''}`)
    } finally {
      setBusy(false)
      setConfirmBuy(false)
    }
  }

  async function retract() {
    setBusy(true)
    setOutcome(null)
    try {
      const r = await retractBid(auction.id)
      setOutcome(`retract:${r.outcome}`)
      await onDone()
      void getAffordability(auction.id).then(setAfford)
    } catch (e) {
      setOutcome(`error:${e instanceof Error ? e.message : ''}`)
    } finally {
      setBusy(false)
    }
  }

  /**
   * A token from the engine → a sentence in the reader's language.
   *
   * 🩸 `too_low:<min>` carries the authoritative minimum in the token itself, so it is parsed out and
   * shown rather than falling back to `min_next_sun`, which by then is known to be stale — being
   * refused for that reason is proof the board moved.
   */
  function say(token: string): { tone: 'ok' | 'warn' | 'bad'; text: string } | null {
    if (token.startsWith('error:')) {
      const detail = token.slice(6)
      return { tone: 'bad', text: detail || t('bidBox.outcome.generic') }
    }
    if (token.startsWith('retract:')) {
      const r = token.slice(8)
      if (r === 'retracted' || r === 'retracted_board_empty') return { tone: 'ok', text: t('bidBox.outcome.retracted') }
      if (r === 'too_late_to_retract') return { tone: 'warn', text: t('bidBox.outcome.tooLateToRetract') }
      if (r === 'no_active_bid') return { tone: 'warn', text: t('bidBox.outcome.noActiveBid') }
      return { tone: 'warn', text: t('bidBox.outcome.generic') }
    }
    if (token.startsWith('too_low:')) {
      const min = Number(token.slice(8))
      return {
        tone: 'warn',
        text: t('bidBox.outcome.tooLow', { min: coinLabel(Number.isFinite(min) ? min : minSun, locale) }),
      }
    }
    if (token.startsWith('auction_not_live:')) return { tone: 'warn', text: t('bidBox.outcome.notLive') }
    // A5. Buy-It-Now answers on its own channel: the same words would be wrong for it ("ok" here
    // means the auction is OVER and you owe money, not "your bid is in").
    if (token.startsWith('buynow:')) {
      const r = token.slice(7)
      if (r === 'ok') return { tone: 'ok', text: t('buyNow.outcome.ok') }
      // The board moved between the read and the press — which is the whole reason
      // `buy_now_available` is documented as a prediction rather than a permission.
      if (r === 'buy_now_closed' || r.startsWith('board_moved:')) {
        return { tone: 'warn', text: t('buyNow.outcome.closed') }
      }
      if (r === 'insufficient') return { tone: 'bad', text: t('buyNow.outcome.insufficient') }
      if (r === 'no_buy_now') return { tone: 'warn', text: t('buyNow.outcome.gone') }
      if (r === 'own_auction') return { tone: 'bad', text: t('bidBox.outcome.ownAuction') }
      if (r === 'auction_ended' || r.startsWith('auction_not_live:')) {
        return { tone: 'warn', text: t('bidBox.outcome.ended') }
      }
      if (r === 'account_blocked') return { tone: 'bad', text: t('bidBox.outcome.blocked') }
      // 🩸 Its own sentence, not `generic`. A settlement floor refusal is the platform's fault, not
      // the buyer's, and telling them "something went wrong" would send them to support over a
      // listing that should never have been accepted.
      if (r.startsWith('below_settlement_floor:')) {
        return { tone: 'bad', text: t('buyNow.outcome.tooSmall') }
      }
      return { tone: 'warn', text: t('bidBox.outcome.generic') }
    }
    switch (token) {
      case 'ok':               return { tone: 'ok',   text: t('bidBox.outcome.ok') }
      // Not an error: the engine did real work, raised the board and recorded the attempt. The
      // incumbent's standing maximum simply beat this one, and nothing of this bidder's was held.
      case 'outbid_by_proxy':  return { tone: 'warn', text: t('bidBox.outcome.outbidByProxy') }
      case 'insufficient':     return { tone: 'bad',  text: t('bidBox.outcome.insufficient') }
      case 'own_auction':      return { tone: 'bad',  text: t('bidBox.outcome.ownAuction') }
      case 'auction_ended':    return { tone: 'warn', text: t('bidBox.outcome.ended') }
      case 'auction_gone':     return { tone: 'bad',  text: t('bidBox.outcome.gone') }
      case 'account_blocked':  return { tone: 'bad',  text: t('bidBox.outcome.blocked') }
      default:                 return { tone: 'warn', text: t('bidBox.outcome.generic') }
    }
  }

  const said = outcome ? say(outcome) : null

  if (you.is_seller) {
    return <div className="cl-au-box cl-au-box--muted">{t('bidBox.yourOwnAuction')}</div>
  }

  if (!you.signed_in) {
    return (
      <div className="cl-au-box">
        <p className="cl-au-box-lead">{t('bidBox.signInLead')}</p>
        {/* `next/link`, not a bare <a> — `@next/next/no-html-link-for-pages` refuses the latter, and
            it is right to: a full document load here would throw away the board this page has already
            polled and the scroll position the visitor was reading at. /login stays unprefixed (it is a
            noindex doorway and cookie-based), so no locale prefix belongs on it. */}
        <Link className="cl-au-cta" href="/login">{t('bidBox.signIn')}</Link>
      </div>
    )
  }

  return (
    <div className="cl-au-box">
      <p className="cl-au-box-lead">
        {you.is_top ? t('bidBox.youAreWinning') : t('bidBox.lead')}
      </p>

      {/* The standing authorisation, shown to its owner only — nobody else's max is ever served. */}
      {you.max_sun !== null && (
        <p className="cl-au-note">
          {t('bidBox.yourMax', { max: coinLabel(you.max_sun, locale) })}
          {you.hold_sun > 0 && <> {' · '}{t('bidBox.yourHold', { hold: coinLabel(you.hold_sun, locale) })}</>}
        </p>
      )}

      <label className="cl-au-label" htmlFor="cl-au-max">{t('bidBox.label')}</label>
      <div className="cl-au-field">
        <input
          id="cl-au-max"
          className="cl-au-input"
          /* 🩸 text + inputMode, never type="number" — see the file header. */
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder={coinLabel(minSun, locale)}
          value={raw}
          disabled={busy}
          onChange={(e) => setRaw(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) void submit() }}
          aria-describedby="cl-au-help"
        />
        <span className="cl-au-suffix">TRX</span>
      </div>

      <p id="cl-au-help" className="cl-au-help">
        {t('bidBox.minimum', { min: coinLabel(minSun, locale) })}
        {' · '}
        {t('bidBox.incrementIs', { step: coinLabel(auction.bid_increment_sun, locale) })}
      </p>

      {/* 🎯 The sentence this whole component exists for. */}
      <p className="cl-au-maxnote">{t('bidBox.maximumExplainer')}</p>

      {problem && <p className="cl-au-msg cl-au-msg--warn">{problem}</p>}

      {/* Their own available figure. Rendered only when we genuinely know it — see `affordAsked`. */}
      {affordAsked && afford && (
        <p className="cl-au-note">
          {t('bidBox.available', { available: coinLabel(afford.available_sun, locale) })}
        </p>
      )}
      {affordAsked && !afford && (
        <p className="cl-au-note cl-au-note--dim">{t('bidBox.availableUnknown')}</p>
      )}

      <button className="cl-au-cta" onClick={() => void submit()} disabled={!canSubmit}>
        {busy ? t('bidBox.working') : you.is_top ? t('bidBox.raiseMax') : t('bidBox.submit')}
      </button>

      {/* ── A5: Buy-It-Now ──────────────────────────────────────────────────────────────────────
          The slot A2 left. `buy_now_available` is the server's PREDICTION of its own rule (no
          reserve ⇒ the option dies on the first bid; a reserve ⇒ it survives until the reserve is
          met) — so this can disappear between two polls, and the `buy_now_closed` token is what
          settles it if somebody presses in that gap. */}
      {auction.buy_now_available && auction.buy_now_price_sun !== null && (
        <div className="cl-au-bin">
          <p className="cl-au-bin-lead">
            {t('buyNow.lead', { price: coinLabel(auction.buy_now_price_sun, locale) })}
          </p>
          {/* 🎯 Said BEFORE the press, not after. This is the only button on the page that ends the
              auction, and a buyer who thought they were bidding would find they had bought. */}
          <p className="cl-au-bin-note">{t('buyNow.explainer')}</p>

          {confirmBuy
            ? (
              <div className="cl-au-bin-confirm">
                <p className="cl-au-msg cl-au-msg--warn">
                  {t('buyNow.confirmQuestion', { price: coinLabel(auction.buy_now_price_sun, locale) })}
                </p>
                {/* 🩸 Distinct keys across the swap — see the file header. Without them React keeps
                    one DOM node and the first button's handler survives into the second. */}
                <button
                  key="cl-au-bin-commit"
                  className="cl-au-cta cl-au-cta--buy"
                  onClick={() => void commitBuyNow()}
                  disabled={busy}
                >
                  {busy ? t('bidBox.working') : t('buyNow.confirm')}
                </button>
                <button className="cl-au-link" onClick={() => setConfirmBuy(false)} disabled={busy}>
                  {t('buyNow.cancel')}
                </button>
              </div>
            )
            : (
              <button
                key="cl-au-bin-start"
                className="cl-au-cta cl-au-cta--buy"
                onClick={() => setConfirmBuy(true)}
                disabled={busy}
              >
                {t('buyNow.button', { price: coinLabel(auction.buy_now_price_sun, locale) })}
              </button>
            )}
        </div>
      )}

      {you.can_retract && (
        <button className="cl-au-link" onClick={() => void retract()} disabled={busy}>
          {t('bidBox.retract')}
        </button>
      )}
      {/* Said before they try, not after they are refused — the window is a rule, not a surprise. */}
      {you.max_sun !== null && !you.can_retract && auction.status === 'live' && (
        <p className="cl-au-note cl-au-note--dim">{t('bidBox.retractClosed')}</p>
      )}

      {said && <p className={`cl-au-msg cl-au-msg--${said.tone}`} role="status">{said.text}</p>}
    </div>
  )
}
