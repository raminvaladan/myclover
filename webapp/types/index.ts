export type UserRole = 'user' | 'creator' | 'admin'
export type UserStatus = 'active' | 'suspended' | 'banned'
export type LotteryType = 'time_based' | 'target_based'
export type LotteryStatus = 'draft' | 'active' | 'drawing' | 'refunding' | 'completed' | 'cancelled' | 'refunded'
export type TxType = 'deposit' | 'withdrawal' | 'ticket_purchase' | 'prize_payout' | 'refund'
export type TxStatus = 'pending' | 'confirmed' | 'failed'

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
