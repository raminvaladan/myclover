import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

// /verify — entry point from the landing's flow graph. There is no generic
// verification page: every verification belongs to a draw, so send the
// visitor to the most recently completed draw's public verify page (a real,
// live proof beats an explainer). Falls back home when nothing is drawn yet.
export const dynamic = 'force-dynamic'

export default async function VerifyIndex() {
  const supabase = await createClient()
  const { data } = await supabase
    .from('lotteries')
    .select('id')
    .eq('status', 'completed')
    .order('drawn_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  redirect(data?.id ? `/verify/${data.id}` : '/')
}
