import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createClient as createServerClient } from '@/lib/supabase/server'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(req: NextRequest) {
  const lotteryId = req.nextUrl.searchParams.get('lottery_id')
  if (!lotteryId) return NextResponse.json({ has_ticket: false })

  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ has_ticket: false })

  const { data } = await supabaseAdmin
    .from('lottery_tickets')
    .select('id')
    .eq('lottery_id', lotteryId)
    .eq('user_id', user.id)
    .maybeSingle()

  return NextResponse.json({ has_ticket: !!data })
}
