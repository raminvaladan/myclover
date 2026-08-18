import { type Product, type ProductRow, mapProduct, PRODUCT_COLUMNS } from './products'

/**
 * MY CLOVER — the PUBLIC face of a product prize (marketplace P2). Pure data + pure functions.
 *
 * Importable from BOTH server and client, the same contract `products.ts` keeps: the server hero
 * (`SsrLotteryHero`), `generateMetadata`, the JSON-LD builder and the client panel
 * (`ProductPrizePanel`) all shape the same row, so the shaping lives in one place. Anything needing
 * the service role is in `public-read.ts`, which is server-only.
 *
 * ── Why a second module rather than more of `products.ts` ────────────────────────────────────────
 * `products.ts` is the SELLER's model: drafts, validation, upload limits, the editable fields. This
 * is the BUYER's: one embed string, one mapper, and the two derived facts a stranger actually needs
 * (can it reach me, and has this seller delivered before). Keeping them apart is what stops a public
 * page from importing 5 MB upload caps and a validation table it will never run.
 *
 * ⚠️ **Nothing here may be cached across requests.** A product lottery's product is immutable once
 * the lottery is published (`requireDraft`), but the lottery's STATUS is not, and a page that cached
 * "buyable" would keep saying so after the draw. See `nextjs-cached-read-outlives-source`.
 */

/* ───────────────────────────── the embed ───────────────────────────── */

/**
 * The product half of a `lotteries` select, as ONE string used by every reader.
 *
 * 🩸 Measured against the live PostgREST, not assumed (2026-08-20): `product` comes back as an
 * **object or null**, because `lotteries.product_id` is a to-one FK — so a reader that did
 * `row.product[0]` would find `undefined`, the query would succeed and the prize would silently
 * vanish from the page. `product_images` and the category are the shapes their cardinality implies:
 * an array and an object. A deliberately misspelled relationship answered 400, which is what makes
 * the 200 on this one evidence rather than a coincidence.
 *
 * ⚠️ `!product_id` names the FK explicitly. `lotteries` now points at enough tables that an
 * unhinted embed is one schema change away from ambiguity — the same lesson `lottery_tickets`
 * taught when it gained a second FK to `users`.
 */
export const PRODUCT_PRIZE_EMBED =
  `product:products!product_id(${PRODUCT_COLUMNS}, ` +
  'product_images(id, url, sort_order, width, height, bytes), ' +
  'category:lottery_categories!category_id(id, name, slug, icon, name_i18n))'

/* ───────────────────────────── shapes ───────────────────────────── */

export interface ProductPrizeCategory {
  id: string
  slug: string
  /** Already resolved for the caller's locale, English as the fallback — as `PublicCategory` does. */
  name: string
  icon: string | null
}

/**
 * What `seller_fulfilment_stats()` answers, in this app's casing. Live since M4.
 *
 * `inFlight` is deliberately included and deliberately NOT presented as a negative: a seller with
 * three parcels in the post is busy, not suspect.
 */
export interface SellerReputation {
  delivered: number
  failed: number
  disputedLost: number
  strikes: number
  inFlight: number
}

export interface ProductPrize {
  product: Product
  category: ProductPrizeCategory | null
  /** null when the stats could not be read at all — distinct from a seller whose counts are 0. */
  reputation: SellerReputation | null
}

/* ───────────────────────────── row mapping ───────────────────────────── */

interface CategoryRowEmbed {
  id: string
  name: string
  slug: string
  icon: string | null
  name_i18n: Record<string, string> | null
}

/** `products` as the embed above returns it. */
export type ProductPrizeRow = ProductRow & { category?: CategoryRowEmbed | null }

/** The same locale rule `lib/seo/categories.ts` applies: exact locale, then English, then the column. */
function categoryName(row: CategoryRowEmbed, locale: string): string {
  return row.name_i18n?.[locale] || row.name_i18n?.en || row.name
}

/**
 * Shape one embedded product for a public reader. Returns null for a lottery with no product, so a
 * caller can branch on the result rather than on the lottery's `type` — the two are held equal only
 * for a published lottery (`lotteries_product_shape` exempts drafts), and `product_id` is the column
 * that actually decides whether there is anything to render.
 */
export function mapProductPrize(
  row: ProductPrizeRow | null | undefined,
  locale: string,
  reputation: SellerReputation | null = null,
): ProductPrize | null {
  if (!row) return null
  return {
    product: mapProduct(row),
    category: row.category
      ? { id: row.category.id, slug: row.category.slug, name: categoryName(row.category, locale), icon: row.category.icon }
      : null,
    reputation,
  }
}

/** `seller_fulfilment_stats()`'s row → {@link SellerReputation}. bigints arrive as number|string. */
export function mapSellerReputation(row: unknown): SellerReputation | null {
  if (!row || typeof row !== 'object') return null
  const r = row as Record<string, unknown>
  const n = (v: unknown) => Number(v ?? 0) || 0
  return {
    delivered: n(r.delivered),
    failed: n(r.failed),
    disputedLost: n(r.disputed_lost),
    strikes: n(r.strikes),
    inFlight: n(r.in_flight),
  }
}

/* ───────────────────────────── derived facts ───────────────────────────── */

/** Deliveries that reached a verdict — the denominator any "x of y" statement has to use. */
export function settledDeliveries(rep: SellerReputation): number {
  return rep.delivered + rep.failed
}

/**
 * Is this seller a known quantity yet?
 *
 * A brand-new seller and a seller who has failed everything both have `delivered = 0`, and showing
 * "0 delivered" for the first is a slur the data does not support. Callers render the counts only
 * when this is true, and a neutral "first item" line when it is not.
 */
export function hasTrackRecord(rep: SellerReputation | null): boolean {
  return !!rep && (settledDeliveries(rep) > 0 || rep.strikes > 0)
}
