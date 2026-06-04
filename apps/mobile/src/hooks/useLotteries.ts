import { useQuery } from '@tanstack/react-query'
import { lotteryApi, type LotteryListParams } from '@/lib/api'

export function useLotteries(params?: LotteryListParams) {
  return useQuery({
    queryKey: ['lotteries', params ?? {}],
    queryFn: async () => {
      const res = await lotteryApi.list(params)
      return res.data.data ?? []
    },
  })
}

export function useLottery(id?: string) {
  return useQuery({
    queryKey: ['lottery', id],
    enabled: !!id,
    queryFn: async () => (await lotteryApi.getById(id!)).data,
  })
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    staleTime: 10 * 60_000,
    queryFn: async () => (await lotteryApi.categories()).data,
  })
}

export function useMyLotteries() {
  return useQuery({
    queryKey: ['my-lotteries'],
    queryFn: async () => (await lotteryApi.myLotteries()).data,
  })
}
