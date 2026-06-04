import { useMutation, useQueryClient } from '@tanstack/react-query'
import { lotteryApi } from '@/lib/api'

/** Extracts a human message from an axios/NestJS error. */
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong'): string {
  const e = err as { response?: { data?: { message?: string | string[] } }; message?: string }
  const m = e?.response?.data?.message
  if (Array.isArray(m)) return m[0] ?? fallback
  return m || e?.message || fallback
}

export function useBuyTicket(lotteryId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (referralCode?: string) => lotteryApi.buyTicket(lotteryId, referralCode),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lottery', lotteryId] })
      qc.invalidateQueries({ queryKey: ['my-tickets'] })
      qc.invalidateQueries({ queryKey: ['lotteries'] })
      qc.invalidateQueries({ queryKey: ['transactions'] })
    },
  })
}
