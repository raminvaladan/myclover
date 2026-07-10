import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { stateOf, type AccessSnapshot, type PermState } from '@/lib/admin/capabilities'

/**
 * Uploads the media-kit ZIP that /become-creator offers applicants under "Before you submit".
 *
 * Bytes only — publishing the pointer is a separate, gated + audited step (the
 * `creator.save_media_kit` registry action, called from the control room after this returns).
 * Splitting them keeps an approval-gated admin's upload invisible until a senior admin approves,
 * and lets a 50 MB body go straight to storage instead of through a Server Action.
 *
 * Guarded here rather than by guard.ts's requireCapability(), which redirect()s — meaningless for
 * a fetch(). `block` on `creators.config` is the only state that can't upload; `approval` may,
 * because the upload alone changes nothing an applicant can see.
 */

const BUCKET = 'creator-media-kit'
const OBJECT_PATH = 'kit/media-kit.zip' // fixed → re-uploads overwrite, never orphan a blob
const MAX_BYTES = 50 * 1024 * 1024 // matches the bucket's file_size_limit and the project global cap

type Gate = { error: NextResponse } | { db: ReturnType<typeof createAdminClient> }

async function requireMediaKitAdmin(): Promise<Gate> {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Not signed in' }, { status: 401 }) }

  const db = createAdminClient()
  const { data: profile } = await db.from('users').select('role').eq('id', user.id).single()
  if (profile?.role !== 'admin') return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }

  const { data: row } = await db.from('admin_access').select('is_owner, permissions').eq('user_id', user.id).maybeSingle()
  const access: AccessSnapshot = {
    isOwner: !!row?.is_owner,
    permissions: (row?.permissions as Record<string, PermState>) || {},
  }
  if (stateOf(access, 'creators.config') === 'block') {
    return { error: NextResponse.json({ error: 'You don’t have permission to edit creator settings.' }, { status: 403 }) }
  }
  return { db }
}

export async function POST(req: NextRequest) {
  const gate = await requireMediaKitAdmin()
  if ('error' in gate) return gate.error
  const { db } = gate

  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'Invalid form data' }, { status: 400 }) }
  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
  if (file.size === 0) return NextResponse.json({ error: 'The file is empty' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'The ZIP must be 50 MB or smaller' }, { status: 400 })
  if (!file.name.toLowerCase().endsWith('.zip')) return NextResponse.json({ error: 'Upload a .zip file' }, { status: 400 })

  const buffer = Buffer.from(await file.arrayBuffer())
  // A ZIP always opens with a local-file (PK\x03\x04) or end-of-central-directory (PK\x05\x06) header.
  // Browsers report .zip as any of three MIME types, so trust the bytes rather than file.type.
  const pk = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05)
  if (!pk) return NextResponse.json({ error: 'That file is not a valid ZIP archive' }, { status: 400 })

  const { error: upErr } = await db.storage
    .from(BUCKET)
    .upload(OBJECT_PATH, buffer, { upsert: true, cacheControl: '300', contentType: 'application/zip' })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  const { data: pub } = db.storage.from(BUCKET).getPublicUrl(OBJECT_PATH)
  // Cache-bust: the object path is fixed, so a re-upload would otherwise serve the old bytes from the CDN.
  return NextResponse.json({
    url: `${pub.publicUrl}?v=${Date.now()}`,
    name: file.name.slice(0, 120),
    size: file.size,
  })
}
