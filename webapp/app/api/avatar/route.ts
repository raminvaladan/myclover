import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { imageExtension } from '@/lib/upload'

const BUCKET = 'avatars'
const MAX_BYTES = 2 * 1024 * 1024
const ALLOWED = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/**
 * Uploads a profile avatar server-side with the service role, then saves its
 * public URL on the user's row. Done here (not from the browser) because
 * browser-side storage uploads hit storage RLS as anon — same reason the
 * lottery cover upload lives in /api/lottery-cover. Security is re-established
 * explicitly: the caller must be signed in, and only ever writes their own row.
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
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image must be up to 2 MB' }, { status: 400 })
  if (!ALLOWED.includes(file.type)) return NextResponse.json({ error: 'Use PNG, JPG, WEBP or GIF' }, { status: 400 })

  // 3) upload via service role (bypasses storage RLS) at {uid}/avatar.ext
  const ext = imageExtension(file.name)
  const path = `${user.id}/avatar.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())
  const { error: upErr } = await admin.storage
    .from(BUCKET)
    .upload(path, buffer, { upsert: true, cacheControl: '3600', contentType: file.type })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  // 4) public URL (cache-busted) → save on the user
  const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`
  const { error: updErr } = await admin.from('users').update({ avatar_url: url }).eq('id', user.id)
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 })

  return NextResponse.json({ url })
}
