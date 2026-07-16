import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { imageExtension } from '@/lib/upload'

const BUCKET = 'lottery-images'
const MAX_BYTES = 5 * 1024 * 1024
const ALLOWED = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']

const admin = createAdminClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/**
 * Uploads a lottery cover image server-side with the service role, then saves
 * its public URL on the lottery. Done here (not from the browser) because the
 * browser-side upload was hitting storage RLS as anon ("new row violates
 * row-level security policy"). We re-establish security explicitly: the caller
 * must be signed in AND own the lottery.
 */
export async function POST(req: NextRequest) {
  // 1) authenticate the caller from their Supabase session cookie
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  // 2) parse the upload
  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'Invalid form data' }, { status: 400 }) }
  const lotteryId = form.get('lotteryId')
  const file = form.get('file')
  if (typeof lotteryId !== 'string' || !lotteryId) return NextResponse.json({ error: 'lotteryId required' }, { status: 400 })
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image must be up to 5 MB' }, { status: 400 })
  if (!ALLOWED.includes(file.type)) return NextResponse.json({ error: 'Use PNG, JPG, WEBP or GIF' }, { status: 400 })

  // 3) ownership check — only the creator may set the cover
  const { data: lot, error: lotErr } = await admin
    .from('lotteries').select('creator_id').eq('id', lotteryId).single()
  if (lotErr || !lot) return NextResponse.json({ error: 'Lottery not found' }, { status: 404 })
  if (lot.creator_id !== user.id) return NextResponse.json({ error: 'Not your lottery' }, { status: 403 })

  // 4) upload via service role (bypasses storage RLS) at {uid}/{lotteryId}.ext
  const ext = imageExtension(file.name)
  const path = `${user.id}/${lotteryId}.${ext}`
  const buffer = Buffer.from(await file.arrayBuffer())
  const { error: upErr } = await admin.storage
    .from(BUCKET)
    .upload(path, buffer, { upsert: true, cacheControl: '3600', contentType: file.type })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  // 5) public URL (cache-busted) → save on the lottery
  const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`
  const { error: updErr } = await admin.from('lotteries').update({ cover_image: url }).eq('id', lotteryId)
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 })

  return NextResponse.json({ url })
}
