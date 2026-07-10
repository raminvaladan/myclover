import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { parseMediaKit } from '@/lib/admin/creators-config'

/**
 * The applicant-facing half of the media kit: what an admin authored in /admin/creators.
 * Read here rather than folded into the .NET GET /creator/access payload so the caption and the
 * downloadable ZIP stay a webapp-only concern (no API redeploy to change either).
 *
 * `captionTemplate: ''` ⇒ /become-creator falls back to its LOCALIZED default caption.
 * `asset: null` ⇒ the "Download media kit" button is hidden.
 *
 * Lives outside /api/creator/* on purpose — that path is a catch-all proxy to the .NET backend.
 */
export async function GET() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const { data } = await createAdminClient()
    .from('platform_settings')
    .select('value')
    .eq('key', 'creator_media_kit')
    .maybeSingle()

  return NextResponse.json(parseMediaKit(data?.value as Record<string, unknown> | null), {
    headers: { 'Cache-Control': 'no-store' },
  })
}
