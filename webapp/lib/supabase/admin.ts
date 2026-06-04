import { createClient } from '@supabase/supabase-js'

/**
 * MY CLOVER — service-role Supabase client for the ADMIN panel.
 *
 * ⚠️ SERVER-ONLY. This client uses the service-role key and therefore BYPASSES
 * Row-Level Security — it can read/write every row in every table. It must NEVER
 * be imported into a Client Component or shipped to the browser.
 *
 * The protection that makes this safe: `SUPABASE_SERVICE_ROLE_KEY` is a non-public
 * env var (no NEXT_PUBLIC_ prefix), so it only exists on the server. If this module
 * were ever pulled into a client bundle the key would be `undefined` and the client
 * would fail to authenticate — same pattern already used by app/api/stats/route.ts.
 *
 * Every admin page/action is additionally gated by requireAdmin() (see lib/admin/guard.ts).
 */
export function createAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}
