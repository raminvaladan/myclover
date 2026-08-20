import { NextResponse } from 'next/server'
import { getMarketplaceSettings } from '@/lib/marketplace/settings'

/**
 * MY CLOVER — `GET /api/marketplace/settings`. Marketplace P1.
 *
 * The one thing a CLIENT component legitimately needs to know about the marketplace: whether the
 * product features are switched on. The creator wizard is a client component and cannot read
 * `platform_settings` itself, and probing `/api/products` to infer the answer from a 404 would make
 * the wizard depend on another route's error shape.
 *
 * ── Why this is safe to expose, stated rather than assumed ──────────────────────────────────────
 * It returns exactly one boolean, and that boolean is already observable: with the switch on, the
 * product routes answer 401 instead of 404, and a product-prize lottery appears on `/browse`. It
 * carries no user data, no ids and no counts, so there is nothing here for an unauthenticated
 * caller to learn that the site does not already show them. Everything the switch actually GATES is
 * still gated where it was — `requireProductAccess()` reads the same setting server-side on every
 * product route, and this endpoint has no power to change it.
 *
 * Fail-closed by inheritance: `getMarketplaceSettings()` resolves a missing key, a malformed value
 * or an unreachable database to OFF, so an error here hides the feature rather than revealing it.
 */

export const runtime = 'nodejs'

export async function GET() {
  // A6 adds `auctionsEnabled`, for the `/my-auctions` menu entry. Safe for exactly the reason stated
  // above: it is one boolean that the site already shows — with the switch on, `/auctions` lists
  // auctions to anybody. It gates nothing; the .NET API asks the same row on every auction route.
  const { productsEnabled, auctionsEnabled } = await getMarketplaceSettings()
  return NextResponse.json({ productsEnabled, auctionsEnabled })
}
