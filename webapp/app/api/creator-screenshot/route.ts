import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { imageExtension } from '@/lib/upload'

const BUCKET = 'creator-applications'
const MAX_BYTES = 5 * 1024 * 1024
const ALLOWED = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp']

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/**
 * Uploads a creator-application proof screenshot server-side with the service role, then returns
 * its public URL (which the client passes to POST /creator/application/submit as screenshot_url).
 * Done here — not from the browser — because browser-side storage uploads hit storage RLS as anon,
 * the same reason the avatar / lottery-cover uploads live in their own API routes. Security is
 * re-established explicitly: the caller must be signed in; the object lives at the unguessable
 * path {uid}/{applicationId}.ext under the caller's own id.
 */
export async function POST(req: NextRequest) {
  // 1) authenticate the caller from their Supabase session cookie
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  // 2) parse the upload
  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'Invalid form data' }, { status: 400 }) }
  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image must be up to 5 MB' }, { status: 400 })
  if (!ALLOWED.includes(file.type)) return NextResponse.json({ error: 'Use PNG, JPG or WEBP' }, { status: 400 })

  // Key by the application id when provided (a fresh application after a restart gets its own object);
  // fall back to a stable name so a mid-draft re-upload just overwrites.
  const rawId = String(form.get('applicationId') || '').trim()
  const safeId = /^[0-9a-f-]{6,64}$/i.test(rawId) ? rawId : 'proof'

  // 3) upload via service role (bypasses storage RLS) at {uid}/{applicationId}.ext
  const ext = imageExtension(file.name)
  const path = `${user.id}/${safeId}.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())
  const { error: upErr } = await admin.storage
    .from(BUCKET)
    .upload(path, buffer, { upsert: true, cacheControl: '3600', contentType: file.type })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  // 4) public URL (cache-busted)
  const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`
  return NextResponse.json({ url })
}
