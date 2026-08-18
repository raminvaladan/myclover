export type UserRole = 'user' | 'creator' | 'admin'
export type UserStatus = 'active' | 'suspended' | 'banned'
// ── The four database enums, restated. Read off the live database on 2026-08-19, not from memory ──
//
// 🩸 All four had drifted, and two of them named values that have NEVER existed in this schema:
// `TxType` said `prize_payout` (the label is `prize`) and `TxStatus` said `confirmed` (the labels are
// `confirming` and `completed`). `LotteryStatus` was missing `sealed`, which is where every lottery
// sits for the whole live-draw countdown. A union that is wrong in this direction does not fail — it
// silently makes the compiler agree with code that can never match a real row, which is worse than
// having no type at all.
//
// They survived because nothing outside this file imported them; the fix is free for the same reason.
// Marketplace P1 adds `product_prize` and the five escrow legs, and corrects the rest while here.
export type LotteryType = 'time_based' | 'target_based' | 'product_prize'
export type LotteryStatus =
  | 'draft' | 'active' | 'sealed' | 'drawing' | 'refunding' | 'completed' | 'cancelled' | 'refunded'
export type TxType =
  | 'deposit' | 'withdrawal' | 'ticket_purchase' | 'prize' | 'refund'
  | 'platform_fee' | 'creator_fee' | 'network_fee' | 'sweep' | 'gas_topup'
  | 'game_stake' | 'game_payout' | 'tournament_entry' | 'tournament_prize'
  | 'escrow_fund' | 'escrow_release' | 'escrow_compensation' | 'escrow_refund' | 'escrow_postage'
export type TxStatus = 'pending' | 'confirming' | 'completed' | 'failed' | 'refunded'

export interface User {
  id: string
  email: string
  username: string
  role: UserRole
  status: UserStatus
  social_platform?: string
  social_handle?: string
  social_followers: number
  creator_verified_at?: string
  referral_code: string
  referred_by?: string
  created_at: string
}

export interface Wallet {
  id: string
  user_id: string
  network: string
  deposit_address: string
  coin_type: number
  is_active: boolean
  created_at: string
}

export interface Lottery {
  id: string
  creator_id: string
  title: string
  description?: string
  type: LotteryType
  status: LotteryStatus
  ticket_price: number
  max_tickets?: number
  winners_config: WinnerConfig[]
  winner_count: number
  starts_at?: string
  ends_at?: string
  time_extended: boolean
  target_amount?: number
  min_percent: number
  extension_ends_at?: string
  total_collected: number
  tickets_sold: number
  platform_fee_percent: number
  creator_fee_percent: number
  winners_percent: number
  referral_boost_percent: number
  share_code: string
  created_at: string
  drawn_at?: string
}

export interface WinnerConfig {
  place: number
  percent: number
}

export interface Transaction {
  id: string
  user_id: string
  wallet_id: string
  type: TxType
  status: TxStatus
  amount: number
  fee: number
  from_address?: string
  to_address?: string
  tx_hash?: string
  confirmations: number
  note?: string
  created_at: string
  confirmed_at?: string
}

export interface AuthResponse {
  access_token: string
  refresh_token: string
  expires_at: number
  user: User
}
