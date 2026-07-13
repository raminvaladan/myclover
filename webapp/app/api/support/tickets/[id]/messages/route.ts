import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * POST /api/support/tickets/:id/messages — the ticket owner posts a reply.
 *
 * Verifies the caller owns the ticket, appends a user message, and bumps the ticket:
 * a reply to a resolved/closed/waiting_user ticket reopens it. Returns { id } (the new
 * message id) so attachments can be uploaded against it.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let payload: { message?: string }
  try { payload = await req.json() } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }
  const body = (payload.message || '').trim().slice(0, 8000)
  if (!body) return NextResponse.json({ error: 'messageRequired' }, { status: 400 })

  const admin = createAdminClient()
  const { data: ticket } = await admin
    .from('support_tickets').select('id, user_id, status').eq('id', id).single()
  if (!ticket || ticket.user_id !== user.id) return NextResponse.json({ error: 'notFound' }, { status: 404 })

  const { data: msg, error } = await admin
    .from('support_messages')
    .insert({ ticket_id: id, author_id: user.id, author_role: 'user', body })
    .select('id')
    .single()
  if (error || !msg) return NextResponse.json({ error: error?.message || 'Failed to send' }, { status: 500 })

  const reopen = ['resolved', 'closed', 'waiting_user'].includes(ticket.status)
  await admin
    .from('support_tickets')
    .update({
      last_message_at: new Date().toISOString(),
      last_message_by: 'user',
      ...(reopen ? { status: 'open', resolved_at: null, closed_at: null } : {}),
    })
    .eq('id', id)

  return NextResponse.json({ id: msg.id })
}
