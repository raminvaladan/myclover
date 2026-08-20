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
  /**
   * The auction surface: listing, the board, bidding, Buy-It-Now, Q&A. A6 is what flips this on.
   *
   * 🩸 Turning it back OFF hides the surface; it does NOT stop the machine. `AuctionSweeper` and
   * `AuctionSettlementService` read no switch at all, because closing an auction somebody has bid on
   * and collecting a payment somebody authorised are obligations (rule 5 of this initiative). So
   * "we can always switch it off again" is true only BEFORE the first bid.
   */
  auctionsEnabled: boolean
}

export const MARKETPLACE_DEFAULTS: MarketplaceSettings = {
  productsEnabled: false,
  auctionsEnabled: false,
}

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
    return {
      productsEnabled: value.products_enabled === true,
      auctionsEnabled: value.auctions_enabled === true,
    }
  } catch {
    return MARKETPLACE_DEFAULTS
  }
}

/** True when the product endpoints may run at all. */
export async function productsEnabled(): Promise<boolean> {
  return (await getMarketplaceSettings()).productsEnabled
}

/**
 * True when the auction surface is open.
 *
 * ⚠️ For DRAWING things, not for GUARDING them. The auction endpoints live on the .NET API and ask
 * `marketplace_settings` themselves under the row lock; this is the webapp's read of the same row so
 * a client component can decide whether to show a menu entry. A guard that lived here would be a
 * second answer to a question the API already answers authoritatively.
 */
export async function auctionsEnabled(): Promise<boolean> {
  return (await getMarketplaceSettings()).auctionsEnabled
}
