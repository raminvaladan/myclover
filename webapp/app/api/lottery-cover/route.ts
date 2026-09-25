import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { coverFileError, storeLotteryCover } from '@/lib/lottery-cover'

export const runtime = 'nodejs' // sharp is a native module — must run on the Node.js runtime, never Edge

/**
 * Uploads a lottery cover image server-side with the service role, then saves
 * its public URL on the lottery. Done here (not from the browser) because the
 * browser-side upload was hitting storage RLS as anon ("new row violates
 * row-level security policy"). We re-establish security explicitly: the caller
 * must be signed in AND own the lottery.
 *
 * The resize/encode/store pipeline lives in lib/lottery-cover.ts, shared with the
 * admin's replacement route (`/api/admin/lottery-cover`).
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
  const bad = coverFileError(file)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })

  // 3) ownership check — only the creator may set the cover
  const { data: lot, error: lotErr } = await createAdminClient()
    .from('lotteries').select('creator_id').eq('id', lotteryId).single()
  if (lotErr || !lot) return NextResponse.json({ error: 'Lottery not found' }, { status: 404 })
  if (lot.creator_id !== user.id) return NextResponse.json({ error: 'Not your lottery' }, { status: 403 })

  // 4) compress/resize, store at {uid}/{lotteryId}.ext, save the cache-busted URL on the lottery
  const stored = await storeLotteryCover(user.id, lotteryId, file)
  if ('error' in stored) return NextResponse.json({ error: stored.error }, { status: 500 })
  return NextResponse.json({ url: stored.url })
}
