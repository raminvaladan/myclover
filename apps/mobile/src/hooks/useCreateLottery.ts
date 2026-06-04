import { useMutation, useQueryClient } from '@tanstack/react-query'
import { lotteryApi } from '@/lib/api'
import { useAuthStore } from '@/store/auth'
import type { Lottery, WinnerConfig } from '@/types'
import { toSun } from '@/utils/format'

export interface CreateInput {
  title: string
  description?: string
  category_id?: string
  cover_image?: string
  ticketPriceUsdt: number
  winnerCount: number
  winnersConfig: WinnerConfig[]
  endsAt: string // ISO
}

/** Even 100% split across N winners, remainder front-loaded (e.g. 3 → 34/33/33). */
export function evenSplit(n: number): WinnerConfig[] {
  const base = Math.floor(100 / n)
  const remainder = 100 - base * n
  return Array.from({ length: n }, (_, i) => ({ place: i + 1, percent: base + (i < remainder ? 1 : 0) }))
}

export function useCreateLottery() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: CreateInput): Promise<Lottery> => {
      const user = useAuthStore.getState().user

      // Everyone can host — promote to creator on first publish if needed.
      if (user && user.role !== 'creator' && user.role !== 'admin') {
        try {
          await lotteryApi.upgradeToCreator({})
          useAuthStore.getState().setUser({ ...user, role: 'creator' })
        } catch {
          // guard re-checks the DB anyway
        }
      }

      const step1 = await lotteryApi.createStep1({
        title: input.title,
        description: input.description || undefined,
        category_id: input.category_id || undefined,
        cover_image: input.cover_image || undefined,
      })
      const id = step1.data.id

      await lotteryApi.createStep2(id, {
        ticket_price: toSun(input.ticketPriceUsdt),
        winner_count: input.winnerCount,
        winners_config: input.winnersConfig,
        ends_at: input.endsAt,
      })

      const published = await lotteryApi.publish(id)
      return published.data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lotteries'] })
      qc.invalidateQueries({ queryKey: ['my-lotteries'] })
    },
  })
}
