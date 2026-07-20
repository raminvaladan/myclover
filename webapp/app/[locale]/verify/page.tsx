import { getLocale } from 'next-intl/server'
import { redirect } from '@/i18n/navigation'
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

  // Locale-aware redirect: keep the visitor on their /{locale} prefix (next-intl's redirect prepends
  // it, or stays unprefixed for the default locale). A plain next/navigation redirect would drop the
  // prefix and, with localeDetection off, silently reset the language to the default.
  const locale = await getLocale()
  redirect({ href: data?.id ? `/verify/${data.id}` : '/', locale })
}
