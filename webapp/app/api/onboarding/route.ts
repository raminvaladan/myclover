import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { isCountryCode } from '@/lib/countries'

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
/** Kept in step with MIN_AGE in components/BirthDatePicker.tsx and the DB trigger. */
const MIN_AGE = 18

/**
 * Completed years, in UTC. The client computes the same number in the user's own timezone, so the
 * two can differ by a day for someone born exactly 18 years ago — the client is the lenient side
 * only where it is already midnight locally, and a day either way on a birthday is not a hole worth
 * a timezone round-trip. What matters is that the server never accepts an obvious minor.
 */
function ageFrom(y: number, mo: number, d: number): number {
  const now = new Date()
  let age = now.getUTCFullYear() - y
  const had = now.getUTCMonth() + 1 > mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() >= d)
  if (!had) age -= 1
  return age
}

/**
 * One-time onboarding for OAuth (Google) signups. Google gives us no chance to
 * ask for a username / real name / country, so the account lands with an
 * email-derived username, the Google display name, and no country — and
 * users.onboarded_at stays NULL (set by the handle_new_auth_user trigger). This
 * route collects those three fields and stamps onboarded_at, which is what stops
 * the middleware from bouncing the user back to /onboarding.
 *
 * Runs with the service role but is always scoped to the caller's own row, and
 * the write only fires while onboarded_at IS NULL — so it can't be replayed later
 * to sidestep the 30-day username cooldown.
 */
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let body: {
    display_name?: unknown; username?: unknown; country?: unknown
    date_of_birth?: unknown; terms_accepted?: unknown
  }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }

  // ── validate ────────────────────────────────────────────────────────────────
  const displayName = String(body.display_name ?? '').trim()
  if (displayName.length < 2 || displayName.length > 30) {
    return NextResponse.json({ error: 'Please enter your name (2–30 characters).' }, { status: 400 })
  }

  const username = String(body.username ?? '').trim()
  if (!USERNAME_RE.test(username)) {
    return NextResponse.json({ error: 'Username must be 3–20 letters, numbers or underscores.' }, { status: 400 })
  }

  const country = String(body.country ?? '').trim().toUpperCase()
  if (!isCountryCode(country)) {
    return NextResponse.json({ error: 'Please select your country.' }, { status: 400 })
  }

  // ── the 18+ gate ────────────────────────────────────────────────────────────
  // This route runs with the SERVICE ROLE, which is exactly why the check has to be here: the
  // signup trigger's age check guards INSERTs into public.users, and this is an UPDATE that flies
  // straight past it. A client that posts its own JSON never touches the register form's zod.
  const dobRaw = String(body.date_of_birth ?? '').trim()
  const m = DATE_RE.exec(dobRaw)
  if (!m) return NextResponse.json({ error: 'Please enter your date of birth.' }, { status: 400 })
  const [y, mo, d] = [+m[1], +m[2], +m[3]]
  // Reject 2001-02-30: round-trip through Date and demand the same numbers back.
  const probe = new Date(Date.UTC(y, mo - 1, d))
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) {
    return NextResponse.json({ error: 'Please enter a valid date of birth.' }, { status: 400 })
  }
  const age = ageFrom(y, mo, d)
  if (age < MIN_AGE || age > 120) {
    // 422, not 400 — the client tells these apart to show the age message on the right field.
    return NextResponse.json({ error: `You must be at least ${MIN_AGE} to use MY CLOVER.` }, { status: 422 })
  }

  // Consent. Strict `!== true` so a truthy string like "false" cannot pass for agreement.
  if (body.terms_accepted !== true) {
    return NextResponse.json({ error: 'Please accept the Terms and the Privacy Policy.' }, { status: 400 })
  }

  // ── guard: only while not yet onboarded ──────────────────────────────────────
  const { data: current, error: curErr } = await admin
    .from('users')
    .select('username, onboarded_at')
    .eq('id', user.id)
    .single()
  if (curErr || !current) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
  if (current.onboarded_at) {
    // already done — tell the client to move on instead of erroring
    return NextResponse.json({ alreadyOnboarded: true }, { status: 200 })
  }

  // ── username uniqueness (case-insensitive, excluding self) ────────────────────
  if (username.toLowerCase() !== current.username.toLowerCase()) {
    const { data: taken } = await admin
      .from('users').select('id').ilike('username', username).neq('id', user.id).maybeSingle()
    if (taken) return NextResponse.json({ error: 'That username is already taken.' }, { status: 409 })
  }

  // ── write ─────────────────────────────────────────────────────────────────
  // The .is('onboarded_at', null) filter makes this idempotent + unspoofable: a
  // replayed call updates zero rows.
  const { data: updated, error: updErr } = await admin
    .from('users')
    .update({
      username,
      display_name: displayName,
      country,
      date_of_birth: dobRaw,
      terms_accepted_at: new Date().toISOString(),
      onboarded_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .is('onboarded_at', null)
    .select('username, display_name, country, onboarded_at')
    .maybeSingle()

  if (updErr) {
    if (updErr.code === '23505') return NextResponse.json({ error: 'That username is already taken.' }, { status: 409 })
    return NextResponse.json({ error: updErr.message }, { status: 500 })
  }
  if (!updated) {
    // lost a race — the row was onboarded between our check and this write
    return NextResponse.json({ alreadyOnboarded: true }, { status: 200 })
  }

  // Picking a username during onboarding tripped trg_username_cooldown, which
  // stamped username_changed_at = now() and would lock the name for 30 days. A
  // register-form signup keeps that stamp NULL (username is set at INSERT, not by
  // an UPDATE), so clear it here to give onboarding users the same one free change.
  // Only needed when the username actually changed (matches the trigger's test).
  if (username !== current.username) {
    await admin.from('users').update({ username_changed_at: null }).eq('id', user.id)
  }

  return NextResponse.json({ ok: true, profile: updated })
}
