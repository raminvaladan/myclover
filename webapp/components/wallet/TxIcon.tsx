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
}

// i18n key (namespace `tx`) for each type's label.
export const TX_KEY: Record<string, string> = {
  deposit: 'deposit', prize: 'prize', creator_fee: 'creatorFee', refund: 'refund',
  ticket_purchase: 'ticketPurchase', withdrawal: 'withdrawal', platform_fee: 'platformFee', network_fee: 'networkFee',
  game_stake: 'gameStake', game_payout: 'gamePayout', game_refund: 'gameRefund',
}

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
}

// Canonical display order — drives the type-filter chips so the filter bar reads the
// same regardless of which types a given user happens to have (Withdraw always shown).
export const CANONICAL_TX_TYPES = [
  'deposit', 'withdrawal', 'ticket_purchase', 'prize', 'creator_fee', 'refund', 'platform_fee', 'network_fee',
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
