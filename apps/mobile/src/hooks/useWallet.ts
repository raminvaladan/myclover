import { useQuery } from '@tanstack/react-query'
import { walletApi } from '@/lib/api'

export function useWallet() {
  return useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await walletApi.getMyWallet()).data,
    staleTime: 5 * 60_000,
  })
}

export function useBalance() {
  return useQuery({
    queryKey: ['balance'],
    queryFn: async () => (await walletApi.getBalance()).data,
    staleTime: 20_000,
    refetchInterval: 30_000,
  })
}

export function useTransactions() {
  return useQuery({
    queryKey: ['transactions'],
    queryFn: async () => (await walletApi.getTransactions()).data,
  })
}
