import { useQuery } from '@tanstack/react-query'
import { lotteryApi } from '@/lib/api'
import type { Ticket } from '@/types'

export function useMyTickets() {
  return useQuery({
    queryKey: ['my-tickets'],
    queryFn: async (): Promise<Ticket[]> => (await lotteryApi.myTickets()).data,
  })
}

/** Tickets whose lottery is still live (drives the "In Play" KPI). */
export function liveTicketCount(tickets: Ticket[] | undefined): number {
  if (!tickets) return 0
  return tickets.filter((t) => t.lottery?.status === 'active').length
}
