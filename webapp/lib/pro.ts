/**
 * Helpers to find which displayed users currently hold an active Pro plan, so a
 * gold ProBadge can be shown next to their name. Pro status lives on the public
 * `user_public_profiles` view (column `is_pro`, evaluated live) which is a
 * SECURITY DEFINER view readable by the client — so we can look up *any* user's
 * Pro status without breaching the RLS on the subscriptions table.
 *
 * Use proIdSet when the rendered data carries user ids (comments, followers,
 * hosts) and proUsernameSet when it only carries usernames (winners, on-chain
 * counterparties). Both return a Set you test with `.has(...)` while rendering.
 */
import { createClient } from '@/lib/supabase/client'

export async function proIdSet(ids: (string | null | undefined)[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean) as string[])]
  if (uniq.length === 0) return new Set()
  const { data } = await createClient()
    .from('user_public_profiles')
    .select('id')
    .in('id', uniq)
    .eq('is_pro', true)
  return new Set((data ?? []).map((r: { id: string }) => r.id))
}

export async function proUsernameSet(usernames: (string | null | undefined)[]): Promise<Set<string>> {
  const uniq = [...new Set(usernames.filter(Boolean) as string[])]
  if (uniq.length === 0) return new Set()
  const { data } = await createClient()
    .from('user_public_profiles')
    .select('username')
    .in('username', uniq)
    .eq('is_pro', true)
  return new Set((data ?? []).map((r: { username: string }) => r.username))
}
