import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/**
 * Marks the first-time dashboard tour ("Clover Guide") as completed for the
 * signed-in user. Called when the user finishes, skips, or acts on the tour.
 *
 * Runs with the service role but is always scoped to the caller's own row, and
 * the `.is('dashboard_tour_completed_at', null)` filter makes it idempotent — a
 * replayed call updates zero rows and never overwrites the original timestamp.
 * There is deliberately no client UPDATE grant on this column (see the migration
 * 20260722120000): the completion write only ever happens here.
 */
export async function POST() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const { error } = await admin
    .from('users')
    .update({ dashboard_tour_completed_at: new Date().toISOString() })
    .eq('id', user.id)
    .is('dashboard_tour_completed_at', null)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
