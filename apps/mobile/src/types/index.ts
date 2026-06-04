// Domain types — mirrors webapp/types/index.ts (single source of truth: the API).

export type UserRole = 'user' | 'creator' | 'admin'
export type UserStatus = 'active' | 'suspended' | 'banned'
export type LotteryType = 'time_based' | 'target_based'
export type LotteryStatus =
  | 'draft'
  | 'active'
  | 'drawing'
  | 'completed'
  | 'cancelled'
  | 'refunded'
export type TxType =
  | 'deposit'
  | 'withdrawal'
  | 'ticket_purchase'
  | 'prize_payout'
  | 'refund'
export type TxStatus = 'pending' | 'confirmed' | 'completed' | 'failed'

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
  user_id?: string
  network: string
  deposit_address: string
  coin_type: number
  is_active: boolean
  created_at: string
}

export interface WinnerConfig {
  place: number
  percent: number
}

export interface Category {
  id: string
  name: string
  slug: string
  icon?: string | null
}

export interface Lottery {
  id: string
  creator_id: string
  creator_username?: string
  /** Joined by the API (GET /lottery, /lottery/:id). */
  creator?: { username?: string | null } | null
  category?: { name: string; slug: string; icon?: string | null } | null
  title: string
  description?: string
  cover_image?: string | null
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
  comment_count?: number
  created_at: string
  drawn_at?: string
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

export interface AppNotification {
  id: string
  user_id: string
  type: string
  title?: string | null
  message?: string | null
  body?: string | null
  data?: Record<string, unknown> | null
  is_read?: boolean
  read?: boolean
  created_at: string
}

export interface Profile {
  id: string
  username: string
  role: UserRole
  social_followers?: number
  followers_count?: number
  following_count?: number
  pro_expires_at?: string | null
  tickets_bought?: number
  created_at?: string
}

export interface Ticket {
  id: string
  lottery_id: string
  user_id: string
  ticket_number: number
  referral_entries?: number
  transaction_id?: string
  purchased_at?: string
  created_at?: string
  lottery?: Pick<Lottery, 'id' | 'title' | 'status' | 'ends_at' | 'type'>
}

export interface LotteryWinner {
  id: string
  lottery_id: string
  user_id: string
  ticket_id: string
  place: number
  prize_amount: number
  prize_percent: number
  created_at?: string
}
