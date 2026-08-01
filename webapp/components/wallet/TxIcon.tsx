'use client'

import LottieIcon from '@/components/LottieIcon'

/**
 * MY CLOVER — shared transaction-type display metadata.
 *
 * The SINGLE source of truth for the icon, tint, sign and i18n key of every ledger
 * transaction type. The dashboard activity/transactions cards, the /transactions
 * history page and the wallet views all read from here, so a type's glyph can never
 * drift between the card and its "view full history" page.
 */

export interface TxMeta { icon: string; positive: boolean; neutral?: boolean }

// emoji glyph + direction (positive = money in) for each type. `neutral` = a fee
// that's informational rather than a gain/loss (network fee).
export const TX_META: Record<string, TxMeta> = {
  deposit:         { icon: '↓',  positive: true },
  prize:           { icon: '🏆', positive: true },
  creator_fee:     { icon: '🎨', positive: true },
  refund:          { icon: '↩️', positive: true },
  ticket_purchase: { icon: '🎫', positive: false },
  withdrawal:      { icon: '↑',  positive: false },
  platform_fee:    { icon: '🏛️', positive: false },
  network_fee:     { icon: '⚡', positive: false, neutral: true },
  // 🩸 Absent until now, and the fallback is `{ icon: '↔', positive: false }` — so a winner's payout
  // was drawn as money LEAVING, with a raw `game_payout` where its label should be. The coin had
  // arrived on chain; the row said the opposite. A ledger that renders an unknown type as a loss is
  // worse than one that renders it as nothing.
  game_stake:      { icon: '🎲', positive: false },
  game_payout:     { icon: '🎉', positive: true },
  game_refund:     { icon: '↩️', positive: true },
  // 🩸 THE SAME SCAR AGAIN, and it had been live since tournaments took money. Both types fell
  // through to the unknown-type default — so a player's tournament PRIZE, host fee and refund were
  // every one of them drawn as money LEAVING, in red, with a minus sign, labelled with the raw
  // string `tournament_prize`… and exported to CSV as a NEGATIVE number. Their own accounting file
  // said a credit was a debit.
  //
  // All three tournament payouts share one `tx_type`, so this table can only state what is true of
  // all three: money IN. Which of the three it actually was comes from `game_ledger.kind` — see
  // `tournamentKindKey` below — and a surface that cannot know the kind is still never WRONG here,
  // only less specific.
  tournament_entry: { icon: '🏆', positive: false },
  tournament_prize: { icon: '🏆', positive: true },
}

// i18n key (namespace `tx`) for each type's label.
export const TX_KEY: Record<string, string> = {
  deposit: 'deposit', prize: 'prize', creator_fee: 'creatorFee', refund: 'refund',
  ticket_purchase: 'ticketPurchase', withdrawal: 'withdrawal', platform_fee: 'platformFee', network_fee: 'networkFee',
  game_stake: 'gameStake', game_payout: 'gamePayout', game_refund: 'gameRefund',
  // `tournamentPayout` is deliberately GENERIC: this type covers a prize, a host fee and a refund,
  // and calling all three "prize" is the lie this phase exists to stop telling.
  tournament_entry: 'tournamentEntry', tournament_prize: 'tournamentPayout',
}

/**
 * 🩸 What a tournament payout ACTUALLY was — from `game_ledger.kind`, the only place that knows.
 *
 * `TournamentMoneyService.PayOneAsync` writes a prize, a host fee and a refund all as
 * `tx_type = 'tournament_prize'`, so the transaction row genuinely cannot tell them apart and a
 * label read from the type describes a cancelled tournament's refund as winnings. The kinds are
 * served by `GET /api/v1/games/tournaments/my-transactions`, keyed by transaction id.
 *
 * A surface that has not fetched them falls back to `TX_KEY`, which stays true if vaguer.
 */
export const TOURNAMENT_KIND_KEY: Record<string, string> = {
  tournament_prize: 'tournamentPrize',
  tournament_creator_fee: 'tournamentHostFee',
  tournament_refund: 'tournamentRefund',
}

/** The label key for a row, preferring the ledger's kind when the caller knows it. */
export const txLabelKey = (type: string, ledgerKind?: string | null): string | undefined =>
  (ledgerKind ? TOURNAMENT_KIND_KEY[ledgerKind] : undefined) ?? TX_KEY[type]

// A themed Lottie per type (reuses the notification / receipt animation set). Every canonical
// type maps to one; an unknown type falls back to the tinted emoji glyph from TX_META.
export const TX_LOTTIE: Record<string, string> = {
  deposit:         '/lottie/deposit.json',
  withdrawal:      '/lottie/withdraw.json',
  ticket_purchase: '/lottie/ticket.json',
  prize:           '/lottie/gift_premium.json',
  creator_fee:     '/lottie/Success.json',
  refund:          '/lottie/refund.json',
  platform_fee:    '/lottie/bank.json',
  network_fee:     '/lottie/energizing.json',
  game_stake:      '/lottie/ticket.json',
  game_payout:     '/lottie/gift_premium.json',
  game_refund:     '/lottie/refund.json',
  tournament_entry: '/lottie/ticket.json',
  tournament_prize: '/lottie/gift_premium.json',
}

// Canonical display order — drives the type-filter chips so the filter bar reads the
// same regardless of which types a given user happens to have (Withdraw always shown).
// The tournament pair is here so a player who HAS those rows can actually filter to them; the chip
// list only ever offers types the user holds, so this adds nothing to anyone else's bar.
export const CANONICAL_TX_TYPES = [
  'deposit', 'withdrawal', 'ticket_purchase', 'prize', 'creator_fee', 'refund',
  'tournament_entry', 'tournament_prize', 'platform_fee', 'network_fee',
] as const

export const metaOf = (type: string): TxMeta => TX_META[type] ?? { icon: '↔', positive: false }

/**
 * The transaction glyph: a themed Lottie when one exists for the type, otherwise a
 * tinted emoji chip. `size` is the square box; the Lottie fills ~95% of it. Shared by
 * the wallet cards and the transaction-history page so both animate identically.
 */
export function TxIcon({ type, size = 36 }: { type: string; size?: number }) {
  const m = metaOf(type)
  const lottie = TX_LOTTIE[type]
  const bg = lottie ? 'transparent'
    : m.neutral ? 'rgba(100,116,139,0.10)' : m.positive ? 'rgba(46,107,80,0.10)' : 'rgba(192,73,47,0.08)'
  const inner = Math.round(size * 0.95)
  return (
    <div className="rounded-xl flex items-center justify-center flex-shrink-0"
      style={{ width: size, height: size, background: bg, fontSize: Math.round(size * 0.44), lineHeight: 1 }}>
      {lottie ? <LottieIcon src={lottie} loop style={{ width: inner, height: inner }} /> : m.icon}
    </div>
  )
}
