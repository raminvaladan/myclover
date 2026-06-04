import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { subscriptionApi } from '@/lib/api'

export interface SubscriptionStatus {
  plan: 'pro' | 'free'
  is_pro: boolean
  subscription: { expires_at?: string } | null
  lottery_count_this_month: number
  lottery_limit: number | null
  can_create_lottery: boolean
  lotteries_remaining: number | null
}

export function useSubscription() {
  return useQuery({
    queryKey: ['subscription'],
    queryFn: async () => (await subscriptionApi.getStatus()).data as SubscriptionStatus,
  })
}

export function usePurchasePro() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => (await subscriptionApi.purchasePro()).data as { expires_at: string; extended: boolean },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['subscription'] })
      qc.invalidateQueries({ queryKey: ['balance'] })
      qc.invalidateQueries({ queryKey: ['transactions'] })
      qc.invalidateQueries({ queryKey: ['profile'] })
    },
  })
}
