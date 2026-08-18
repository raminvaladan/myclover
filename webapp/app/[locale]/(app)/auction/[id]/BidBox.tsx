'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { coinLabel, parseCoinToSun, type AuctionBoard } from '@/lib/marketplace/auctions'
import {
  getAffordability, placeBid, retractBid, type Affordability,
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
 * ── What is NOT here ────────────────────────────────────────────────────────────────────────────
 * Buy-It-Now is A5. The slot below the bid button is left for it deliberately, so A5 is an addition
 * rather than a redesign of a layout that never expected it.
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

      {/* A5's Buy-It-Now lands here. Leaving the slot is what keeps A5 an addition, not a redesign. */}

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
