import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// service role — میتونه همه users رو ببینه
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  const { data, error } = await supabaseAdmin
    .from('lotteries')
    .select(`
      *,
      creator:users!creator_id(username, display_name, avatar_url),
      category:lottery_categories(name, icon)
    `)
    .eq('id', id)
    .single()

  if (error || !data) return NextResponse.json({ error: 'not found' }, { status: 404 })

  // اگه completed بود برندگان رو هم بگیر
  let winners: any[] = []
  if (data.status === 'completed' || data.status === 'drawing') {
    const { data: winnersData } = await supabaseAdmin
      .from('lottery_winners')
      .select('place, prize_amount, prize_percent, tx_hash, draw_pool, draw_seed, ticket:lottery_tickets!ticket_id(ticket_number, ticket_code), user:users!user_id(username, display_name, avatar_url)')
      .eq('lottery_id', id)
      .order('place')
    winners = winnersData ?? []
  }

  return NextResponse.json({ ...data, winners })
}
