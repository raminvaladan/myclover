import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { SUPPORT_BUCKET } from '@/lib/support'

/**
 * GET /api/support/attachments/:id — mint a short-lived signed URL and redirect to it.
 *
 * The bucket is PRIVATE, so this is the only way to reach a file. Authorization: the ticket
 * owner may open attachments on the PUBLIC thread of their own ticket; an admin may open any.
 * Internal-note attachments (note_id set) are NEVER served to a non-admin. `?download=1`
 * forces a download with the original filename.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const admin = createAdminClient()
  const { data: att } = await admin
    .from('support_attachments')
    .select('id, ticket_id, note_id, storage_path, file_name')
    .eq('id', id)
    .single()
  if (!att) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const { data: me } = await admin.from('users').select('role').eq('id', user.id).single()
  const isAdmin = me?.role === 'admin'

  if (!isAdmin) {
    if (att.note_id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { data: ticket } = await admin
      .from('support_tickets').select('user_id').eq('id', att.ticket_id).single()
    if (!ticket || ticket.user_id !== user.id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const download = req.nextUrl.searchParams.get('download') === '1'
  const { data: signed, error } = await admin.storage
    .from(SUPPORT_BUCKET)
    .createSignedUrl(att.storage_path, 120, download ? { download: att.file_name } : undefined)
  if (error || !signed) return NextResponse.json({ error: error?.message || 'Failed' }, { status: 500 })

  return NextResponse.redirect(signed.signedUrl)
}
