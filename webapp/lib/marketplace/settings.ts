import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — the marketplace master switch (marketplace M2). SERVER-ONLY (service-role).
 *
 * Cloned from the games section's `platform_settings.games_settings.enabled` (plan §2.6): each
 * initiative gets one switch so the surface can be built in the open, admin-tested in production,
 * then opened — the pattern that already worked for Games.
 *
 * ── Why M2 needs one at all, when it has no UI ──────────────────────────────────────────────────
 * "Ships dark" usually means "nothing renders it". But M2 ships API ROUTES: `POST /api/products`
 * and an image upload. Routes are reachable whether or not a page links to them, so without this
 * switch M2 would hand every signed-in account a free image host, months before the first product
 * page exists. The switch is what makes dark an enforced state rather than an intention.
 *
 * ── Fail-closed ─────────────────────────────────────────────────────────────────────────────────
 * A missing key, a malformed value, or a database that will not answer all resolve to OFF. The
 * failure mode of "on" here is an open write endpoint; the failure mode of "off" is a feature
 * nobody can reach yet, which is where it already is.
 *
 * Not cached, deliberately: these routes are dark and low-traffic, and a stale cache on a switch an
 * admin has just flipped is a worse trade than one extra round trip.
 */

export interface MarketplaceSettings {
  /** Product create/update/delete + gallery upload. P1 is what flips this on. */
  productsEnabled: boolean
}

export const MARKETPLACE_DEFAULTS: MarketplaceSettings = { productsEnabled: false }

export async function getMarketplaceSettings(): Promise<MarketplaceSettings> {
  try {
    const db = createAdminClient()
    const { data, error } = await db
      .from('platform_settings')
      .select('value')
      .eq('key', 'marketplace_settings')
      .maybeSingle()
    if (error || !data?.value) return MARKETPLACE_DEFAULTS

    const value = data.value as Record<string, unknown>
    // `=== true` and not a truthy test: a string "false" out of a hand-edited settings row is
    // truthy, and that is the one input this function most has to get right.
    return { productsEnabled: value.products_enabled === true }
  } catch {
    return MARKETPLACE_DEFAULTS
  }
}

/** True when the product endpoints may run at all. */
export async function productsEnabled(): Promise<boolean> {
  return (await getMarketplaceSettings()).productsEnabled
}
