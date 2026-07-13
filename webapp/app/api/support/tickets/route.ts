import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { MAX_OPEN_TICKETS_PER_USER, SUPPORT_PRIORITIES, type SupportPriority } from '@/lib/support'

/**
 * POST /api/support/tickets — open a new support ticket.
 *
 * Auth from the Supabase session cookie; the write goes through the service role (support_*
 * tables are service-role-write, RLS-read). The ticket's first message IS the description.
 * The user's requested priority seeds both user_priority and the admin triage priority (which
 * an admin can later retune). Returns { id, ticket_number, message_id } so the client can then
 * upload attachments against message_id and redirect to the thread.
 */
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let payload: { subject?: string; message?: string; category_id?: string | null; priority?: string }
  try { payload = await req.json() } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }

  const subject = (payload.subject || '').trim().slice(0, 160)
  const message = (payload.message || '').trim().slice(0, 8000)
  const categoryId = payload.category_id || null
  const priority: SupportPriority =
    (SUPPORT_PRIORITIES as readonly string[]).includes(payload.priority || '')
      ? (payload.priority as SupportPriority) : 'normal'

  if (!subject) return NextResponse.json({ error: 'subjectRequired' }, { status: 400 })
  if (!message) return NextResponse.json({ error: 'messageRequired' }, { status: 400 })

  const admin = createAdminClient()

  // validate the category (if given) exists and is active
  if (categoryId) {
    const { data: cat } = await admin
      .from('support_categories').select('id').eq('id', categoryId).eq('is_active', true).maybeSingle()
    if (!cat) return NextResponse.json({ error: 'categoryRequired' }, { status: 400 })
  }

  // anti-spam: cap concurrent open tickets per user
  const { count } = await admin
    .from('support_tickets')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .in('status', ['open', 'in_progress', 'waiting_user'])
  if ((count ?? 0) >= MAX_OPEN_TICKETS_PER_USER) {
    return NextResponse.json({ error: 'tooManyOpen' }, { status: 429 })
  }

  const nowIso = new Date().toISOString()
  const { data: ticket, error: tErr } = await admin
    .from('support_tickets')
    .insert({
      user_id: user.id,
      category_id: categoryId,
      subject,
      user_priority: priority,
      priority,                    // admin triage priority starts at the user's ask; admin can retune
      status: 'open',
      last_message_at: nowIso,
      last_message_by: 'user',
    })
    .select('id, ticket_number')
    .single()
  if (tErr || !ticket) return NextResponse.json({ error: tErr?.message || 'Failed to create ticket' }, { status: 500 })

  const { data: msg, error: mErr } = await admin
    .from('support_messages')
    .insert({ ticket_id: ticket.id, author_id: user.id, author_role: 'user', body: message })
    .select('id')
    .single()
  if (mErr || !msg) return NextResponse.json({ error: mErr?.message || 'Failed to save message' }, { status: 500 })

  return NextResponse.json({ id: ticket.id, ticket_number: ticket.ticket_number, message_id: msg.id })
}
