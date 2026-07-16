import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// service role — میتونه همه users رو ببینه
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// The draw's secret half — the two columns the commit-reveal is built to withhold.
//
// SealAsync writes server_seed into the lotteries row in the same statement that flips the lottery to
// 'sealed', i.e. a full countdown (300s) before the reveal, and it commits to a beacon block only 20
// blocks ahead — ~60s on TRON. So for roughly the last four minutes of every countdown the block hash
// is already final and public on-chain, and these two columns are the only missing input: with them,
// anyone recomputes master_seed = SHA256(server_seed | block_hash | participants_hash) and reads the
// winners straight off the frozen line, before the show reveals them.
//
// The API gates these for exactly this reason (DrawShowService.GetDrawStateAsync: "Secrets ONLY after
// completion → nobody can recompute the outcome mid-show"), and webapp/components/draw/types.ts states
// the same contract: `server_seed: string | null // null until completed`. This route is unauthenticated
// and holds the service-role key, so it must honour that contract rather than be the hole in it.
//
// After completion they are public BY DESIGN — /verify recomputes the whole draw from them.
//
// NOTE: the query below is select('*'), so this list is the only thing standing between a new secret
// column on `lotteries` and an anonymous caller. Any future secret must be added here.
const DRAW_SECRETS = ['server_seed', 'master_seed'] as const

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

  // Withhold the seeds until the draw is revealed — same rule the API applies (status === 'completed').
  if (data.status !== 'completed') {
    for (const k of DRAW_SECRETS) data[k] = null
  }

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
