import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  SUPPORT_BUCKET, MAX_ATTACHMENT_BYTES, isAllowedAttachment, attachmentKind,
} from '@/lib/support'

/**
 * POST /api/support/attachments — upload a file for one of the caller's own messages.
 *
 * multipart form: { ticket_id, message_id, file }. The caller must own the ticket AND the
 * message. Files land in the PRIVATE `support-attachments` bucket at {ticket_id}/{uuid}.ext
 * via the service role (browser uploads would hit storage RLS as anon). We store metadata in
 * support_attachments; the blob is later served only through short-lived signed URLs (GET).
 */
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'Invalid form data' }, { status: 400 }) }

  const ticketId = String(form.get('ticket_id') || '')
  const messageId = String(form.get('message_id') || '')
  const file = form.get('file')
  if (!ticketId || !messageId) return NextResponse.json({ error: 'ticket_id and message_id required' }, { status: 400 })
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
  if (file.size > MAX_ATTACHMENT_BYTES) return NextResponse.json({ error: 'fileTooBig' }, { status: 400 })
  if (!isAllowedAttachment(file.type)) return NextResponse.json({ error: 'fileType' }, { status: 400 })

  const admin = createAdminClient()

  // the caller must own the ticket …
  const { data: ticket } = await admin
    .from('support_tickets').select('id, user_id').eq('id', ticketId).single()
  if (!ticket || ticket.user_id !== user.id) return NextResponse.json({ error: 'notFound' }, { status: 404 })

  // … and the message must belong to this ticket and to the caller
  const { data: msg } = await admin
    .from('support_messages').select('id, ticket_id, author_id').eq('id', messageId).single()
  if (!msg || msg.ticket_id !== ticketId || msg.author_id !== user.id) {
    return NextResponse.json({ error: 'Invalid message' }, { status: 400 })
  }

  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
  const key = `${ticketId}/${crypto.randomUUID()}.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())

  const { error: upErr } = await admin.storage
    .from(SUPPORT_BUCKET)
    .upload(key, buffer, { contentType: file.type, upsert: false })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  const { data: row, error } = await admin
    .from('support_attachments')
    .insert({
      ticket_id: ticketId,
      message_id: messageId,
      uploaded_by: user.id,
      storage_path: key,
      file_name: file.name.slice(0, 255),
      mime_type: file.type,
      size_bytes: file.size,
      kind: attachmentKind(file.type),
    })
    .select('id, file_name, mime_type, size_bytes, kind')
    .single()
  if (error || !row) {
    // best-effort cleanup so we don't orphan the blob
    await admin.storage.from(SUPPORT_BUCKET).remove([key])
    return NextResponse.json({ error: error?.message || 'Failed to save attachment' }, { status: 500 })
  }

  return NextResponse.json(row)
}
