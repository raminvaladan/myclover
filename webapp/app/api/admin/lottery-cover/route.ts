import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { can, type AccessSnapshot, type PermState } from '@/lib/admin/capabilities'
import { SYSTEM_ACCOUNT_ID } from '@/lib/admin/constants'
import { coverFileError, storeLotteryCover } from '@/lib/lottery-cover'

export const runtime = 'nodejs' // sharp (via lib/lottery-cover) is a native module

/**
 * An admin replaces a lottery's cover image — the "Cover image" field of the Edit modal on
 * /admin/lotteries/[id]. Before this, only the creator could ever set a cover.
 *
 * A route handler rather than a Server Action, for the media-kit route's reasons: a cover may be
 * 5 MB and Server Actions are capped at 4 MB (next.config.ts), and guard.ts's requireCapability()
 * redirect()s, which means nothing to a fetch().
 *
 * `lotteries.edit` must be ALLOW (or owner). Like the avatar upload under `users.edit`, a File
 * cannot be JSON-queued for approval, so an approval-level admin is refused, not silently queued.
 *
 * Same pipeline as the creator's own upload (lib/lottery-cover.ts), stored at the CREATOR's path so
 * the replacement overwrites their file, and audited as `lottery.cover_change` with the URL it
 * replaced — a cover is the first thing a buyer sees, so who changed it has to be answerable.
 */
export async function POST(req: NextRequest) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const db = createAdminClient()
  const { data: profile } = await db.from('users').select('role').eq('id', user.id).single()
  // the SYSTEM account carries role='admin' but is refused by id, exactly as requireAdmin() does
  if (profile?.role !== 'admin' || user.id === SYSTEM_ACCOUNT_ID) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { data: row } = await db.from('admin_access').select('is_owner, permissions').eq('user_id', user.id).maybeSingle()
  const access: AccessSnapshot = {
    isOwner: !!row?.is_owner,
    permissions: (row?.permissions as Record<string, PermState>) || {},
  }
  if (!can(access, 'lotteries.edit')) {
    return NextResponse.json(
      { error: 'Changing a cover needs “Edit lottery” set to allow — ask an admin who has it.' },
      { status: 403 },
    )
  }

  let form: FormData
  try { form = await req.formData() } catch { return NextResponse.json({ error: 'Invalid form data' }, { status: 400 }) }
  const lotteryId = form.get('lotteryId')
  const file = form.get('file')
  if (typeof lotteryId !== 'string' || !lotteryId) return NextResponse.json({ error: 'lotteryId required' }, { status: 400 })
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
  const bad = coverFileError(file)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })

  // a malformed id fails this lookup too, so nothing unvalidated ever reaches the storage path
  const { data: lot } = await db.from('lotteries').select('creator_id, cover_image').eq('id', lotteryId).maybeSingle()
  if (!lot) return NextResponse.json({ error: 'Lottery not found' }, { status: 404 })

  const stored = await storeLotteryCover(lot.creator_id, lotteryId, file)
  if ('error' in stored) return NextResponse.json({ error: stored.error }, { status: 500 })

  try {
    await db.from('audit_logs').insert({
      user_id: user.id, action: 'lottery.cover_change', resource: 'lottery', resource_id: lotteryId,
      metadata: { cover_image: stored.url, previous: lot.cover_image },
    })
  } catch { /* never let audit failure break the action */ }
  revalidatePath(`/admin/lotteries/${lotteryId}`)
  revalidatePath('/admin/lotteries')
  return NextResponse.json({ url: stored.url })
}
