import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
}

// Put the signed-in user's JWT on the Realtime socket BEFORE any channel joins.
// Without this, a channel can `.subscribe()` in the window before the auth session has
// finished loading, join the tenant as `anon`, and RLS then hides every user-scoped row —
// so filtered postgres_changes (notifications, transactions, messages) deliver NOTHING
// until a full reload. Await it immediately before `.subscribe()`. Safe to call repeatedly
// (the browser client is a singleton, so this sets the token for the one shared socket).
export async function authedRealtime(supabase: SupabaseClient) {
  const { data: { session } } = await supabase.auth.getSession()
  if (session?.access_token) await supabase.realtime.setAuth(session.access_token)
}
