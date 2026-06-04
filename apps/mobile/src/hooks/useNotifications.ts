import { useEffect } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useUserId } from '@/providers/auth'
import type { AppNotification } from '@/types'

const listKey = (uid?: string) => ['notifications', uid]

/** Notification feed with live INSERT/UPDATE via Supabase Realtime. */
export function useNotifications() {
  const userId = useUserId()
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: listKey(userId),
    enabled: !!userId,
    queryFn: async (): Promise<AppNotification[]> => {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId!)
        .order('created_at', { ascending: false })
        .limit(40)
      if (error) throw error
      return (data ?? []) as AppNotification[]
    },
  })

  useEffect(() => {
    if (!userId) return
    const ch = supabase
      .channel(`notifs-${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (p) => {
          const n = p.new as AppNotification
          qc.setQueryData<AppNotification[]>(listKey(userId), (prev) => [n, ...(prev ?? [])])
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (p) => {
          const u = p.new as AppNotification
          qc.setQueryData<AppNotification[]>(listKey(userId), (prev) =>
            (prev ?? []).map((n) => (n.id === u.id ? u : n))
          )
        }
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(ch)
    }
  }, [userId, qc])

  return query
}

export function unreadFrom(list: AppNotification[] | undefined): number {
  return (list ?? []).filter((n) => !n.is_read).length
}

/** Best-effort mark-all-read (optimistic; persists if RLS permits own-row update). */
export function useMarkAllRead() {
  const userId = useUserId()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await supabase.from('notifications').update({ is_read: true }).eq('user_id', userId!).eq('is_read', false)
    },
    onMutate: () => {
      qc.setQueryData<AppNotification[]>(listKey(userId), (prev) =>
        (prev ?? []).map((n) => ({ ...n, is_read: true }))
      )
    },
  })
}
