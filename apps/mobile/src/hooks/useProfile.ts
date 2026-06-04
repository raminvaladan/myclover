import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useUserId } from '@/providers/auth'

/** Full own-row profile (users RLS allows reading your own row). */
export interface MeProfile {
  id: string
  username: string
  email: string
  role: string
  referral_code: string
  points: number
  total_referrals: number
  followers_count: number
  following_count: number
  display_name: string | null
  bio: string | null
  avatar_url: string | null
  created_at: string
  creator_verified_at: string | null
}

const PROFILE_COLS =
  'id,username,email,role,referral_code,points,total_referrals,followers_count,following_count,display_name,bio,avatar_url,created_at,creator_verified_at'

export function useProfile() {
  const userId = useUserId()
  return useQuery({
    queryKey: ['profile', userId],
    enabled: !!userId,
    queryFn: async (): Promise<MeProfile> => {
      const { data, error } = await supabase.from('users').select(PROFILE_COLS).eq('id', userId!).single()
      if (error) throw error
      return data as MeProfile
    },
  })
}

export interface WinSummary {
  wonSun: number
  wonCount: number
}

/** Total winnings (sum of prize_amount in sun) + win count for the current user. */
export function useMyWins() {
  const userId = useUserId()
  return useQuery({
    queryKey: ['my-wins', userId],
    enabled: !!userId,
    queryFn: async (): Promise<WinSummary> => {
      const { data, error } = await supabase
        .from('lottery_winners')
        .select('prize_amount')
        .eq('user_id', userId!)
      if (error) throw error
      const wins = (data ?? []) as { prize_amount: number | null }[]
      return {
        wonSun: wins.reduce((s, w) => s + (w.prize_amount ?? 0), 0),
        wonCount: wins.length,
      }
    },
  })
}
