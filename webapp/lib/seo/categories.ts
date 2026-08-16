import { createClient } from '@supabase/supabase-js'
import { createTtlCache } from '@/lib/ttl-cache'

/**
 * MY CLOVER — public lottery categories (marketplace M1). SERVER-ONLY.
 *
 * The table, `lotteries.category_id`, the API endpoint and the DTO field have all existed since long
 * before this phase — and nothing ever rendered them, so every row sat unused. M1 is where they
 * become a surface: a picker in the create wizard, chips on `/browse`, and a crawlable
 * `/browse/[category]` page per category.
 *
 * Names are localized the same way support categories are — a `name_i18n` jsonb with one key per
 * locale — rather than a second convention for the same problem. **Slugs stay English**: they are the
 * URL, they get indexed the moment this ships, and a translated slug would mean 22 different paths
 * for one page.
 */

export interface PublicCategory {
  id: string
  slug: string
  /** Already resolved for the requested locale, with English as the fallback. */
  name: string
  icon: string | null
  sortOrder: number
}

/** Cached shape: every locale's name, resolved per request rather than per cache entry — one cached
 *  copy serves all 22 locales instead of 22 near-identical ones. */
interface CachedCategory {
  id: string
  slug: string
  icon: string | null
  sortOrder: number
  names: Record<string, string>
}

// Categories change about as often as the product does. A 5-minute cache with the shared 'lotteries'
// namespace means the clustered web instances warm one copy between them.
const cache = createTtlCache<CachedCategory[]>(5 * 60_000, 'lotteries')

type Row = { id: string; slug: string; name: string; icon: string | null; sort_order: number; name_i18n: Record<string, string> | null }

/**
 * Every active category, in display order.
 *
 * Reads with the service-role client because `lottery_categories` has RLS on; the rows are public by
 * policy anyway, and this keeps the call identical whether or not a visitor is signed in.
 * A DB failure returns `[]` rather than throwing — a category strip is navigation, and losing it must
 * never take a public page down with it (same posture as `getPublicLotteries`'s caller).
 */
export async function getPublicCategories(locale: string): Promise<PublicCategory[]> {
  const rows: CachedCategory[] = await cache.get('all', async () => {
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
    const { data, error } = await db
      .from('lottery_categories')
      .select('id, slug, name, icon, sort_order, name_i18n')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true })
    if (error) throw new Error(error.message)
    return (data ?? []).map((r: Row) => ({
      id: r.id,
      slug: r.slug,
      icon: r.icon,
      sortOrder: r.sort_order,
      // `name` is the English fallback column, kept so a locale missing from the jsonb still renders
      // a word rather than an empty chip.
      names: { en: r.name, ...(r.name_i18n ?? {}) },
    }))
  }).catch(() => [])

  return rows.map((r) => ({
    id: r.id, slug: r.slug, icon: r.icon, sortOrder: r.sortOrder,
    name: r.names[locale] || r.names.en || r.slug,
  }))
}

/** One category by slug, or null — the 404 signal for `/browse/[category]`. */
export async function getCategoryBySlug(slug: string, locale: string): Promise<PublicCategory | null> {
  const all = await getPublicCategories(locale)
  return all.find((c) => c.slug === slug) ?? null
}
