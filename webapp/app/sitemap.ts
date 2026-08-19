import type { MetadataRoute } from 'next'
import { createClient } from '@supabase/supabase-js'
import { SITE_URL } from '@/lib/site'
import { hreflangLanguages } from '@/lib/seo/hreflang'
import { getPublicRegistry } from '@/lib/games/public'
import { listPublicTournaments } from '@/lib/games/tournaments-public'
import { getPublicCategories } from '@/lib/seo/categories'
import { listPublicAuctions } from '@/lib/marketplace/auctions'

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
  // Each public URL carries its full hreflang cluster (22 locales + x-default → en) — ONE entry per
  // canonical URL, NOT 22 rows (SEO Phase 5c). The languages map matches the page <head> alternates
  // exactly (both from hreflangLanguages). Home uses the no-trailing-slash form to match the landing's
  // self-canonical (${SITE_URL}).
  const staticEntries: MetadataRoute.Sitemap = [
    { url: SITE_URL, changeFrequency: 'daily', priority: 1, alternates: { languages: hreflangLanguages('') } },
    { url: `${SITE_URL}/browse`, changeFrequency: 'hourly', priority: 0.9, alternates: { languages: hreflangLanguages('/browse') } },
    { url: `${SITE_URL}/become-creator`, changeFrequency: 'monthly', priority: 0.7, alternates: { languages: hreflangLanguages('/become-creator') } },
    { url: `${SITE_URL}/how-it-works`, changeFrequency: 'monthly', priority: 0.7, alternates: { languages: hreflangLanguages('/how-it-works') } },
    { url: `${SITE_URL}/faq`, changeFrequency: 'monthly', priority: 0.6, alternates: { languages: hreflangLanguages('/faq') } },
    { url: `${SITE_URL}/terms`, changeFrequency: 'yearly', priority: 0.3, alternates: { languages: hreflangLanguages('/terms') } },
    { url: `${SITE_URL}/privacy`, changeFrequency: 'yearly', priority: 0.3, alternates: { languages: hreflangLanguages('/privacy') } },
  ]

  // Games (Phase 8) — listed ONLY when a logged-out visitor can actually reach them. `getPublicRegistry`
  // asks the API with no credentials, so it sees exactly what a crawler sees: a dark section returns no
  // games and nothing is added here. That is not an optimisation — a sitemap entry for a page that 404s
  // both wastes crawl budget and announces a section we have deliberately not launched.
  const gameEntries: MetadataRoute.Sitemap = []
  try {
    const registry = await getPublicRegistry()
    if (registry.games.length > 0) {
      gameEntries.push({ url: `${SITE_URL}/games`, changeFrequency: 'weekly', priority: 0.8, alternates: { languages: hreflangLanguages('/games') } })
      for (const g of registry.games) {
        gameEntries.push({
          url: `${SITE_URL}/games/${g.slug}`,
          changeFrequency: 'weekly',
          priority: 0.7,
          alternates: { languages: hreflangLanguages(`/games/${g.slug}`) },
        })
      }
    }
  } catch {
    /* the API being unreachable means "cannot confirm it is public" ⇒ list nothing */
  }
  staticEntries.push(...gameEntries)

  // Categories (marketplace M1). Unlike games and tournaments there is no dark-launch switch to
  // respect — a category page is public the moment the row is active, and it renders its own empty
  // state rather than 404ing when nothing is filed under it yet. Priority sits below /browse: these
  // are facets of it, not competitors to it.
  try {
    for (const c of await getPublicCategories('en')) {
      staticEntries.push({
        url: `${SITE_URL}/browse/${c.slug}`,
        changeFrequency: 'daily',
        priority: 0.6,
        alternates: { languages: hreflangLanguages(`/browse/${c.slug}`) },
      })
    }
  } catch {
    /* categories unreachable ⇒ list none, exactly like every other section here */
  }

  // Tournaments (Phase 5) — same rule, same reason. `listPublicTournaments` asks the API with no
  // credentials and returns an empty array while `games_settings.tournaments.enabled` is false, so a
  // dark surface contributes not one URL. Only the hub is listed when there are no tournaments to
  // link from it: an empty hub in the sitemap would announce a section we have not launched.
  try {
    const tournaments = await listPublicTournaments()
    if (tournaments.length > 0) {
      staticEntries.push({
        url: `${SITE_URL}/tournaments`,
        changeFrequency: 'hourly',
        priority: 0.7,
        alternates: { languages: hreflangLanguages('/tournaments') },
      })
      for (const t of tournaments) {
        staticEntries.push({
          url: `${SITE_URL}/tournaments/${t.id}`,
          // A running bracket changes by the minute; a finished one never changes again.
          changeFrequency: t.status === 'finished' || t.status === 'cancelled' ? 'yearly' : 'hourly',
          priority: t.status === 'finished' || t.status === 'cancelled' ? 0.5 : 0.7,
          alternates: { languages: hreflangLanguages(`/tournaments/${t.id}`) },
        })
      }
    }
  } catch {
    /* same posture: cannot confirm it is public ⇒ list nothing */
  }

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
      alternates: { languages: hreflangLanguages(`/lottery/${l.id}`) },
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
        alternates: { languages: hreflangLanguages(`/verify/${l.id}`) },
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
        alternates: { languages: hreflangLanguages(`/u/${u.username}`) },
      }))
    }

    // Auctions (marketplace A3) — the same rule as games and tournaments, and here it matters more
    // than anywhere else on this file. `listPublicAuctions` asks the API with NO credentials, so it
    // sees exactly what a crawler sees: while `auctions_enabled` is false the API answers an empty
    // page, nothing is added, and the section is not advertised. A sitemap entry for a page that
    // renders "not available" both wastes crawl budget and announces a surface we have deliberately
    // not opened. `/auctions` itself is listed only when there is at least one auction on it.
    let auctionEntries: MetadataRoute.Sitemap = []
    try {
      // One page's worth. A sitemap is a crawl hint, not an export, and the list page itself is the
      // path to the rest — deep-paging it here would publish hundreds of URLs that change hourly.
      const auctions = await listPublicAuctions({ pageSize: 60, sort: 'ending' })
      if (auctions.items.length > 0) {
        auctionEntries.push({
          url: `${SITE_URL}/auctions`,
          changeFrequency: 'hourly',
          priority: 0.8,
          alternates: { languages: hreflangLanguages('/auctions') },
        })
        // Fetched here rather than reused: the category loop above iterates its result inline, and
        // reaching for a variable that does not exist is how a build breaks at the last step.
        for (const c of await getPublicCategories('en')) {
          auctionEntries.push({
            url: `${SITE_URL}/auctions/${c.slug}`,
            changeFrequency: 'daily',
            priority: 0.6,
            alternates: { languages: hreflangLanguages(`/auctions/${c.slug}`) },
          })
        }
        auctionEntries = auctionEntries.concat(auctions.items.map((a) => ({
          url: `${SITE_URL}/auction/${a.id}`,
          // An auction's price and clock move constantly, so `hourly` is the honest hint. There is no
          // lastModified: the board changes without the row's own timestamp necessarily moving.
          changeFrequency: 'hourly' as const,
          priority: 0.7,
          alternates: { languages: hreflangLanguages(`/auction/${a.id}`) },
        })))
      }
    } catch {
      /* the auction API being unreachable must never take the whole sitemap down */
    }

    return [...staticEntries, ...lotteryEntries, ...verifyEntries, ...creatorEntries, ...auctionEntries]
  } catch {
    // DB unreachable (e.g. a build/preview host without Supabase access): serve a
    // valid sitemap of the static pages rather than a 500. The dynamic URLs fill
    // in on the production box, which can reach the DB.
    return staticEntries
  }
}
