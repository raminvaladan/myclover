import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// service role — can read creator usernames (users RLS is own-row only).
// Only safe, public fields are selected/returned (no emails, no referral_code).
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// public-facing statuses (drafts stay private to the creator's own "My Lotteries")
const PUBLIC_STATUSES = ['active', 'completed', 'drawing', 'cancelled', 'refunded']

export async function GET() {
  const { data, error } = await supabaseAdmin
    .from('lotteries')
    .select('id,title,description,status,type,ticket_price,tickets_sold,ends_at,winner_count,total_collected,creator_id,cover_image,share_code,pinned,creator:users!creator_id(username)')
    .in('status', PUBLIC_STATUSES)
    .eq('hidden', false)                                   // admin-hidden lotteries never show publicly
    .order('pinned', { ascending: false })                // pinned lotteries first
    .order('pinned_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(60)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const lotteries = (data ?? []).map((l: Record<string, unknown>) => {
    const c = l.creator as { username?: string } | { username?: string }[] | null
    const creator = Array.isArray(c) ? c[0] : c
    const rest = { ...l }
    delete rest.creator
    return { ...rest, creator_username: creator?.username ?? null }
  })

  return NextResponse.json({ lotteries })
}
