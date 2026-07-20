import type { MetadataRoute } from 'next'
import { createClient } from '@supabase/supabase-js'
import { SITE_URL } from '@/lib/site'

// Always render at request time. Two reasons: (1) the build host cannot always
// reach Supabase (geo-restricted), so prerendering at build would bake an empty
// sitemap; (2) the URL set changes as lotteries are created/drawn, and crawlers
// fetch this rarely, so a live query per fetch is cheap and always fresh.
export const dynamic = 'force-dynamic'

// service-role: `users` RLS is own-row only, so reading creator usernames needs it.
// Only ids/usernames/timestamps are read here — no emails or secrets leave this file.
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const staticEntries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE_URL}/browse`, changeFrequency: 'hourly', priority: 0.9 },
    { url: `${SITE_URL}/become-creator`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${SITE_URL}/terms`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${SITE_URL}/privacy`, changeFrequency: 'yearly', priority: 0.3 },
  ]

  try {
    // Public lotteries = everything that isn't a private draft. State the RULE
    // (`status <> 'draft'`), never an allow-list of statuses: an enumerated list
    // silently goes stale the moment a status is added (exactly how `sealed`/
    // `refunding` once fell off the public grid). `hidden=false` still excludes
    // admin-hidden lotteries, matching GET /api/lotteries.
    const { data: lotteries } = await supabase
      .from('lotteries')
      .select('id, updated_at, status, creator_id')
      .neq('status', 'draft')
      .eq('hidden', false)
      .limit(10000)

    const rows = lotteries ?? []

    const lotteryEntries: MetadataRoute.Sitemap = rows.map((l) => ({
      url: `${SITE_URL}/lottery/${l.id}`,
      lastModified: l.updated_at ? new Date(l.updated_at as string) : undefined,
      changeFrequency: 'hourly',
      priority: 0.8,
    }))

    // A completed draw has a permanent, public proof page at /verify/[id].
    // `completed` is a terminal state (unlike the churn-prone active statuses),
    // so naming it here does not rot the way an active-status allow-list would.
    const verifyEntries: MetadataRoute.Sitemap = rows
      .filter((l) => l.status === 'completed')
      .map((l) => ({
        url: `${SITE_URL}/verify/${l.id}`,
        lastModified: l.updated_at ? new Date(l.updated_at as string) : undefined,
        changeFrequency: 'yearly',
        priority: 0.6,
      }))

    // Creator profiles = distinct creators of the visible lotteries above.
    const creatorIds = [...new Set(rows.map((l) => l.creator_id).filter(Boolean))] as string[]
    let creatorEntries: MetadataRoute.Sitemap = []
    if (creatorIds.length) {
      const { data: creators } = await supabase
        .from('users')
        .select('username, updated_at')
        .in('id', creatorIds)
        .not('username', 'is', null)
      creatorEntries = (creators ?? []).map((u) => ({
        url: `${SITE_URL}/u/${u.username}`,
        lastModified: u.updated_at ? new Date(u.updated_at as string) : undefined,
        changeFrequency: 'weekly',
        priority: 0.6,
      }))
    }

    return [...staticEntries, ...lotteryEntries, ...verifyEntries, ...creatorEntries]
  } catch {
    // DB unreachable (e.g. a build/preview host without Supabase access): serve a
    // valid sitemap of the static pages rather than a 500. The dynamic URLs fill
    // in on the production box, which can reach the DB.
    return staticEntries
  }
}
