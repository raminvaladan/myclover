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

// Phase 3d: the Pro payment runs on the backend queue. purchasePro returns "processing"
// with a reserved subscription id — poll the status until it activates (or is released on a
// payment failure), so the caller still resolves with { expires_at } / throws on failure and
// the screen stays loading throughout (the mutation is pending while we poll).
async function pollPro(subscriptionId: string): Promise<{ expires_at: string; extended: boolean }> {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000))
    let s: { status?: string; expires_at?: string } | undefined
    try {
      s = (await subscriptionApi.getPurchaseStatus(subscriptionId)).data
    } catch {
      continue // transient network error — keep polling
    }
    if (s?.status === 'active') return { expires_at: s.expires_at as string, extended: false }
    if (s?.status === 'gone') throw new Error('Payment failed — please try again.')
  }
  throw new Error('Payment is taking longer than expected. Check your Pro status in a moment.')
}

export function usePurchasePro() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data } = await subscriptionApi.purchasePro()
      if (data?.status === 'processing' && data?.subscription_id)
        return pollPro(data.subscription_id as string)
      return data as { expires_at: string; extended: boolean } // back-compat: synchronous activation
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['subscription'] })
      qc.invalidateQueries({ queryKey: ['balance'] })
      qc.invalidateQueries({ queryKey: ['transactions'] })
      qc.invalidateQueries({ queryKey: ['profile'] })
    },
  })
}
