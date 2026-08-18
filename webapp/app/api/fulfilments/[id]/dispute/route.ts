import { NextRequest, NextResponse } from 'next/server'
import { PostgrestError } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireFulfilmentParty } from '@/lib/marketplace/guard'
import {
  DISPUTE_EVIDENCE_BUCKET, DISPUTE_EVIDENCE_MIME, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES,
  MIN_DISPUTE_REASON,
} from '@/lib/marketplace/disputes'

/**
 * MY CLOVER — either party disputes a delivery, and files evidence for it. Marketplace M4.
 *
 * `POST` opens the dispute (JSON), `PUT` attaches one file to it (multipart). Two methods on one
 * route rather than two routes, because both need the same thing proven first — that the caller is a
 * party to this fulfilment — and that check is the whole security surface here.
 *
 * ── No feature switch, same reasoning as the fulfilment routes ──────────────────────────────────
 * A dispute is how somebody says "my money went somewhere it should not have". Putting that behind a
 * toggle would mean an operator could switch off the complaint channel for money already at stake.
 */

export const runtime = 'nodejs'

function translate(e: PostgrestError): NextResponse {
  if (e.code === '42501') return NextResponse.json({ error: 'wrongParty' }, { status: 403 })
  if (e.code === '23514') return NextResponse.json({ error: 'wrongState' }, { status: 409 })
  if (e.code === '23505') return NextResponse.json({ error: 'alreadyDisputed' }, { status: 409 })
  if (e.code === '02000') return NextResponse.json({ error: 'notFound' }, { status: 404 })
  return NextResponse.json({ error: 'serverError' }, { status: 500 })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireFulfilmentParty(id)
  if (!access.ok) return access.response

  let body: { reason?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const reason = String(body.reason ?? '').trim()
  if (reason.length < MIN_DISPUTE_REASON) {
    return NextResponse.json({ error: 'invalid', problems: ['reason'] }, { status: 400 })
  }

  const db = createAdminClient()
  const { data, error } = await db.rpc('fulfilment_open_dispute', {
    p_fulfilment_id: id, p_actor: access.userId, p_reason: reason.slice(0, 2000),
  })
  if (error) return translate(error)

  return NextResponse.json({ disputeId: data as string }, { status: 201 })
}

/**
 * `PUT` — attach one evidence file.
 *
 * 🩸 The bucket is PRIVATE and carries no storage policy at all, unlike `product-images`. A parcel
 * photo shows somebody's doorway and a receipt shows their address; this is the support-attachment
 * posture. Nothing here returns a public URL — reads happen through short-lived signed URLs minted
 * server-side after the caller has been checked again.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await requireFulfilmentParty(id)
  if (!access.ok) return access.response

  const db = createAdminClient()

  // The dispute must exist, belong to this fulfilment, and still be open. Evidence filed after a
  // verdict cannot change it, so accepting it would be a promise the platform does not keep.
  const { data: dispute } = await db
    .from('disputes').select('id, status').eq('fulfilment_id', id).maybeSingle()
  if (!dispute) return NextResponse.json({ error: 'notFound' }, { status: 404 })
  if (dispute.status !== 'open') return NextResponse.json({ error: 'alreadyRuled' }, { status: 409 })

  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'badRequest' }, { status: 400 }) }

  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'fileRequired' }, { status: 400 })
  if (file.size > MAX_EVIDENCE_BYTES) return NextResponse.json({ error: 'fileTooBig' }, { status: 400 })
  if (!(DISPUTE_EVIDENCE_MIME as readonly string[]).includes(file.type)) {
    return NextResponse.json({ error: 'fileType' }, { status: 400 })
  }

  // Counted per UPLOADER, not per dispute: a cap on the dispute would let whoever files first use up
  // the other side's allowance, which on an evidence surface is a way to win by going early.
  const { count } = await db
    .from('dispute_evidence').select('id', { count: 'exact', head: true })
    .eq('dispute_id', dispute.id).eq('uploaded_by', access.userId)
  if ((count ?? 0) >= MAX_EVIDENCE_FILES) {
    return NextResponse.json({ error: 'evidenceFull' }, { status: 409 })
  }

  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
  const key = `${dispute.id}/${crypto.randomUUID()}.${ext}`
  const bytes = Buffer.from(await file.arrayBuffer())

  const { error: upErr } = await db.storage
    .from(DISPUTE_EVIDENCE_BUCKET)
    .upload(key, bytes, { contentType: file.type, upsert: false })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  const { data: row, error } = await db
    .from('dispute_evidence')
    .insert({
      dispute_id: dispute.id, uploaded_by: access.userId, storage_path: key,
      file_name: file.name.slice(0, 255), mime_type: file.type, size_bytes: file.size,
    })
    .select('id, file_name, mime_type, size_bytes, created_at')
    .single()

  if (error || !row) {
    // The row is the record; the blob without it is litter nothing can find again.
    await db.storage.from(DISPUTE_EVIDENCE_BUCKET).remove([key])
    return NextResponse.json({ error: error?.message ?? 'serverError' }, { status: 500 })
  }

  return NextResponse.json({
    evidence: {
      id: row.id, fileName: row.file_name, mimeType: row.mime_type,
      sizeBytes: row.size_bytes, createdAt: row.created_at,
    },
  }, { status: 201 })
}
