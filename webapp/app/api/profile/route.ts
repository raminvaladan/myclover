import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/
const COOLDOWN_DAYS = 30
const DAY_MS = 86_400_000

/**
 * Updates the signed-in user's editable profile fields: display_name, bio, and
 * username. Username changes are rate-limited to once every 30 days — enforced
 * authoritatively by the DB trigger trg_username_cooldown, but pre-checked here
 * so the user gets a friendly message instead of a raw SQL error. Email is never
 * editable. Runs with the service role but is always scoped to the caller's row.
 */
export async function PATCH(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let body: { display_name?: unknown; bio?: unknown; username?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }

  // current row — needed to detect username changes and check the cooldown
  const { data: current, error: curErr } = await admin
    .from('users')
    .select('username, username_changed_at')
    .eq('id', user.id)
    .single()
  if (curErr || !current) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })

  const updates: Record<string, string | null> = {}

  // ── display_name ──────────────────────────────────────────────────────────
  if (body.display_name !== undefined) {
    const dn = String(body.display_name ?? '').trim()
    if (dn.length > 30) return NextResponse.json({ error: 'Display name must be 30 characters or fewer' }, { status: 400 })
    updates.display_name = dn || null
  }

  // ── bio ───────────────────────────────────────────────────────────────────
  if (body.bio !== undefined) {
    const bio = String(body.bio ?? '').trim()
    if (bio.length > 160) return NextResponse.json({ error: 'Bio must be 160 characters or fewer' }, { status: 400 })
    updates.bio = bio || null
  }

  // ── username (rate-limited, unique) ───────────────────────────────────────
  if (body.username !== undefined) {
    const next = String(body.username ?? '').trim()
    if (next && next.toLowerCase() !== current.username.toLowerCase()) {
      if (!USERNAME_RE.test(next)) {
        return NextResponse.json({ error: 'Username must be 3–20 letters, numbers or underscores' }, { status: 400 })
      }
      // cooldown
      if (current.username_changed_at) {
        const last = new Date(current.username_changed_at).getTime()
        const nextAllowed = last + COOLDOWN_DAYS * DAY_MS
        if (Date.now() < nextAllowed) {
          const daysLeft = Math.ceil((nextAllowed - Date.now()) / DAY_MS)
          return NextResponse.json(
            { error: `You can change your username again in ${daysLeft} day${daysLeft === 1 ? '' : 's'}.`, nextAllowedAt: new Date(nextAllowed).toISOString() },
            { status: 429 }
          )
        }
      }
      // uniqueness (case-insensitive, excluding self)
      const { data: taken } = await admin
        .from('users').select('id').ilike('username', next).neq('id', user.id).maybeSingle()
      if (taken) return NextResponse.json({ error: 'That username is already taken' }, { status: 409 })

      updates.username = next
    }
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  const { data: updated, error: updErr } = await admin
    .from('users')
    .update(updates)
    .eq('id', user.id)
    .select('username, display_name, bio, username_changed_at')
    .single()

  if (updErr) {
    // DB trigger / unique index backstops in case of a race
    if (updErr.code === '23514') return NextResponse.json({ error: `You can change your username again in ${COOLDOWN_DAYS} days.` }, { status: 429 })
    if (updErr.code === '23505') return NextResponse.json({ error: 'That username is already taken' }, { status: 409 })
    return NextResponse.json({ error: updErr.message }, { status: 500 })
  }

  return NextResponse.json({ profile: updated })
}
