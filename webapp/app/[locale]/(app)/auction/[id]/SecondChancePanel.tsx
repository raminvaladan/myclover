'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { coinLabel, type AuctionBoard } from '@/lib/marketplace/auctions'
import { msRemaining, respondToSecondChance, useNow } from '@/lib/marketplace/auctions-client'

/**
 * The second-chance offer. Marketplace A4.
 *
 * The auction's winner could not pay, so the item is offered to the next bidder down at their own
 * authorised maximum. This panel is what asks them.
 *
 * ── 🩸 Accepting SPENDS money, and the copy has to say so before the button ─────────────────────
 * This is the one thing that makes a second chance different from every other "claim your prize"
 * button on the platform. A1 holds only the TOP bidder's funds, so this member was outbid and got
 * their coin back the same second — **nothing has been reserved for them since.** Pressing Accept
 * re-reads their chain balance, takes a fresh hold and starts a real transfer out of their wallet.
 *
 * Somebody who reads this as "confirm you'd like the thing you already bid on" would be right about
 * the intent and wrong about the consequence, which is exactly the misunderstanding the bid box's
 * maximum-versus-price copy exists to prevent. So the price is stated as a number, the fact that
 * nothing is currently reserved is stated in words, and `insufficient` is treated as an ordinary
 * answer rather than an error — because for a wallet that was freed weeks ago, it is.
 *
 * ── The offer SURVIVES a refusal ────────────────────────────────────────────────────────────────
 * `insufficient` deliberately does not consume the offer: their wallet may be funded ten minutes
 * from now and the deadline is hours away. Taking the item off them for looking at it while short
 * would be a punishment for checking.
 *
 * ── Only its owner ever sees this ───────────────────────────────────────────────────────────────
 * `you.second_chance` is scoped to the viewer in `AuctionBoardService` — a projection rule, not RLS,
 * because RLS cannot hide a COLUMN (rule 7). An offer names an underbidder AND the maximum they were
 * willing to pay, and A2 made bidders permanently anonymous precisely so that number stays private.
 */
export default function SecondChancePanel({
  auction, skewMs, onDone,
}: {
  auction: AuctionBoard
  /** The board poll's measured clock offset. The deadline is compared through it, never raw. */
  skewMs: number
  /** Re-read the board. Called after every outcome — accepting re-points the whole auction. */
  onDone: () => Promise<unknown>
}) {
  const t = useTranslations('auctions')
  const locale = useLocale()

  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<string | null>(null)
  // 🩸 BEFORE the early return, and not `Date.now()` in the render body. Reading the clock during
  // render is impure — `react-hooks/purity` refuses it, and it is right to: the value would differ
  // between the server render and hydration. eslint caught exactly this twice in A2 and once in A3,
  // and `tsc` and `next build` were green all three times. `useNow` is the repo's existing answer.
  const now = useNow(30_000)

  const offer = auction.you.second_chance
  if (!offer) return null

  // Through the server's clock, like every other deadline on this page: a phone running two minutes
  // fast would otherwise hide the buttons while the offer was still open.
  const expired = msRemaining(offer.due_at, now, skewMs) <= 0
  // Captured before `say`, which is a hoisted function DECLARATION — TypeScript widens `offer` back
  // to nullable inside one, because a hoisted body could in principle run before the guard above.
  const askedSun = offer.amount_sun

  async function answer(accept: boolean) {
    setBusy(true)
    setOutcome(null)
    try {
      const r = await respondToSecondChance(auction.id, accept)
      // Tagged with the ACTION, because the engine answers a decline with the CASCADE's token —
      // `second_chance_offered` means "the next bidder down has been asked", which is true and is not
      // what the person who just pressed No needs to read. `insufficient` carries their real balance
      // and is the one refusal worth restating as a number, so it wins over both.
      setOutcome(
        r.outcome === 'insufficient' ? `insufficient:${r.available_sun}`
          : accept ? r.outcome
            : `declined:${r.outcome}`,
      )
      await onDone()
    } catch (e) {
      setOutcome(`error:${e instanceof Error ? e.message : ''}`)
    } finally {
      setBusy(false)
    }
  }

  /** A token from the engine → a sentence in the reader's language. */
  function say(token: string): { tone: 'ok' | 'warn' | 'bad'; text: string } | null {
    if (token.startsWith('error:')) {
      const detail = token.slice(6)
      return { tone: 'bad', text: detail || t('secondChance.outcome.generic') }
    }
    // Every cascade token means the same thing to the person who pressed No.
    if (token.startsWith('declined:')) return { tone: 'ok', text: t('secondChance.outcome.declined') }
    if (token.startsWith('insufficient:')) {
      const have = Number(token.slice(13))
      return {
        tone: 'bad',
        text: t('secondChance.outcome.insufficient', {
          need: coinLabel(askedSun, locale),
          have: coinLabel(Number.isFinite(have) ? have : 0, locale),
        }),
      }
    }
    switch (token) {
      case 'accepted':      return { tone: 'ok',   text: t('secondChance.outcome.accepted') }
      case 'offer_expired': return { tone: 'warn', text: t('secondChance.outcome.expired') }
      case 'no_offer':      return { tone: 'warn', text: t('secondChance.outcome.noOffer') }
      case 'auction_gone':  return { tone: 'bad',  text: t('secondChance.outcome.gone') }
      default:              return { tone: 'warn', text: t('secondChance.outcome.generic') }
    }
  }

  const said = outcome ? say(outcome) : null

  return (
    <div className="cl-au-box cl-au-box--offer">
      <p className="cl-au-box-lead">{t('secondChance.title')}</p>
      <p className="cl-au-note">{t('secondChance.lead')}</p>

      <p className="cl-au-offer-price">
        {t('secondChance.price', { amount: coinLabel(offer.amount_sun, locale) })}
      </p>

      {/* 🩸 The sentence this panel exists for. Their coin is NOT reserved, and accepting moves it. */}
      <p className="cl-au-note">{t('secondChance.notReserved')}</p>

      {expired ? (
        <p className="cl-au-warn">{t('secondChance.expired')}</p>
      ) : (
        <p className="cl-au-note">
          {t('secondChance.deadline', {
            when: new Date(offer.due_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }),
          })}
        </p>
      )}

      {said && <p className={`cl-au-msg cl-au-msg--${said.tone}`}>{said.text}</p>}

      {!expired && (
        <div className="cl-au-offer-actions">
          <button
            type="button"
            className="cl-au-cta"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            {busy ? t('secondChance.busy') : t('secondChance.accept')}
          </button>
          <button
            type="button"
            className="cl-au-link"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            {t('secondChance.decline')}
          </button>
        </div>
      )}
    </div>
  )
}
