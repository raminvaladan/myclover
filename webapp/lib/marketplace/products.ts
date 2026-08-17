import { SUN_PER_TRX } from '@/lib/games/registry'

/**
 * MY CLOVER — the product model (marketplace M2). Pure data + pure functions.
 *
 * Importable from BOTH server and client: no server-only imports, no JSX — the same contract
 * `lib/games/registry.ts` and `lib/admin/capabilities.ts` keep. Anything that needs the service
 * role lives in `lib/marketplace/settings.ts` or in the route handlers.
 *
 * ── What a product is, and what it deliberately is not ──────────────────────────────────────────
 * A product describes a physical thing: a title, a condition, a valuation, where it can be shipped.
 * It does not know whether it will be raffled (P1) or auctioned (A3), it holds no money, and it has
 * no fulfilment state. A lottery references a product; the product references neither. That one
 * direction of ignorance is why both consumers can share it.
 *
 * ⚠️ `SUN_PER_TRX` is imported rather than restated. It is an odd home for a platform-wide constant,
 * but a second copy of "how many sun in a coin" is exactly the shape M0 spent a phase deleting.
 */

/* ───────────────────────────── shapes ───────────────────────────── */

/** The five labels `products.condition` accepts. Translated in `marketplace.condition.*`. */
export const PRODUCT_CONDITIONS = ['new', 'like_new', 'used_good', 'used_fair', 'refurbished'] as const
export type ProductCondition = (typeof PRODUCT_CONDITIONS)[number]

/**
 * `draft` — the seller is still building it, nothing references it, it can still be deleted.
 * `listed` — attached to a live lottery or auction. P1/A3 set this; M2 never does.
 * `archived` — retired but kept, because settled history points at it.
 */
export const PRODUCT_STATUSES = ['draft', 'listed', 'archived'] as const
export type ProductStatus = (typeof PRODUCT_STATUSES)[number]

export interface ProductImage {
  id: string
  url: string
  /** 0 is the cover. The DB keeps these gap-free; see the compaction trigger in the M2 migration. */
  sortOrder: number
  width: number | null
  height: number | null
  bytes: number | null
}

export interface Product {
  id: string
  sellerId: string
  categoryId: string
  title: string
  description: string | null
  condition: ProductCondition
  estimatedValueSun: number
  shipsWorldwide: boolean
  /** Canonical (upper-cased, de-duplicated, sorted) ISO 3166-1 alpha-2 codes. */
  shipsTo: string[]
  cashAlternative: boolean
  status: ProductStatus
  images: ProductImage[]
  createdAt: string
  updatedAt: string
}

/** What the create/update routes accept. Every field is validated by {@link validateProductDraft}. */
export interface ProductDraft {
  title: string
  description: string | null
  categoryId: string
  condition: ProductCondition
  estimatedValueSun: number
  shipsWorldwide: boolean
  shipsTo: string[]
  cashAlternative: boolean
}

/* ───────────────────────────── limits ───────────────────────────── */

/** Six slots, enforced by `product_images.sort_order BETWEEN 0 AND 5` + a unique index, not by this. */
export const MAX_PRODUCT_IMAGES = 6
/** ⚠️ "5 MB" is also written out in `marketplace.errors.fileTooBig` in all 22 locales — changing
 *  this number means changing those too, or the message stops matching the rule it explains. */
export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024
export const PRODUCT_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'] as const
/** Longest-edge cap for a stored gallery image, same reasoning as the lottery cover route. */
export const PRODUCT_IMAGE_MAX_DIM = 1600

export const PRODUCT_TITLE_MIN = 3
export const PRODUCT_TITLE_MAX = 140
export const PRODUCT_DESCRIPTION_MAX = 4000
/** 1e15 sun = one billion coin. Mirrors the CHECK; a slipped digit is a typo, not a valuation. */
export const MAX_ESTIMATED_VALUE_SUN = 1_000_000_000_000_000

export const PRODUCT_IMAGES_BUCKET = 'product-images'

/* ───────────────────────────── coverage ───────────────────────────── */

/**
 * Can this product reach `country`?
 *
 * 🎯 **`shipsWorldwide` DOMINATES** — `shipsTo` is consulted only when it is false. The list is kept
 * rather than cleared when worldwide is on, so a seller who toggles the switch off gets their
 * countries back; that convenience is only safe because this function never reads both at once.
 *
 * This is the one implementation. P2 gates ticket purchase on the ticket OWNER's country (not the
 * payer's — gifts) and must call this rather than re-deriving it.
 */
export function productShipsTo(
  product: Pick<Product, 'shipsWorldwide' | 'shipsTo'>,
  country: string | null | undefined,
): boolean {
  if (product.shipsWorldwide) return true
  if (!country) return false
  return product.shipsTo.includes(country.trim().toUpperCase())
}

/**
 * Upper-case, trim, drop blanks, de-duplicate, sort — the same normalization the DB trigger applies,
 * so the client shows exactly what will be stored instead of a list that silently changes on save.
 */
export function normalizeCoverage(codes: readonly string[]): string[] {
  const seen = new Set<string>()
  for (const raw of codes) {
    const code = String(raw ?? '').trim().toUpperCase()
    if (/^[A-Z]{2}$/.test(code)) seen.add(code)
  }
  return [...seen].sort()
}

/**
 * A product that ships nowhere can never be won by anybody — P2 would gate every buyer out of it.
 * The schema refuses it too (`products_coverage_not_empty`); this is so the form can say why first.
 */
export function coverageIsComplete(shipsWorldwide: boolean, shipsTo: readonly string[]): boolean {
  return shipsWorldwide || normalizeCoverage(shipsTo).length > 0
}

/* ───────────────────────────── money ───────────────────────────── */

/**
 * A typed coin amount → sun, or null when the text is not a valid amount.
 *
 * 🩸 Deliberately string arithmetic. `Math.round(parseFloat(s) * 1e6)` is the obvious version and it
 * is wrong: binary floats cannot hold most decimal fractions, so a valuation can land a sun off, and
 * "a sun off" on a money column is a discrepancy somebody eventually has to explain.
 *
 * Returns null rather than a coerced value: the caller REPORTS validity and never rewrites what the
 * user typed (see numeric-input-must-not-rewrite).
 */
export function coinToSun(raw: string): number | null {
  const s = String(raw ?? '').trim()
  if (!/^\d{1,10}(\.\d{1,6})?$/.test(s)) return null
  const [whole, frac = ''] = s.split('.')
  const sun = Number(whole) * SUN_PER_TRX + Number(frac.padEnd(6, '0'))
  if (!Number.isSafeInteger(sun) || sun <= 0 || sun > MAX_ESTIMATED_VALUE_SUN) return null
  return sun
}

/** sun → a plain coin string for putting back into a text input (no grouping, no locale). */
export function sunToCoinInput(sun: number): string {
  const whole = Math.floor(sun / SUN_PER_TRX)
  const frac = String(sun % SUN_PER_TRX).padStart(6, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : String(whole)
}

/** sun → a grouped, localized amount for display. */
export function formatSun(sun: number, locale: string): string {
  return (sun / SUN_PER_TRX).toLocaleString(locale, { maximumFractionDigits: 6 })
}

/* ───────────────────────────── validation ───────────────────────────── */

/**
 * Reason codes, not sentences — every one of them is a key under `marketplace.errors.*`, so the API
 * and the form say the same thing in the caller's own language instead of the API's English.
 */
export type ProductProblem =
  | 'title' | 'description' | 'category' | 'condition' | 'value' | 'coverage'

/** Every problem with a draft, in field order. Empty ⇒ it is safe to send. */
export function validateProductDraft(draft: Partial<ProductDraft>): ProductProblem[] {
  const problems: ProductProblem[] = []

  const title = String(draft.title ?? '').trim()
  if (title.length < PRODUCT_TITLE_MIN || title.length > PRODUCT_TITLE_MAX) problems.push('title')

  if ((draft.description ?? '').length > PRODUCT_DESCRIPTION_MAX) problems.push('description')

  if (!draft.categoryId) problems.push('category')

  if (!draft.condition || !PRODUCT_CONDITIONS.includes(draft.condition)) problems.push('condition')

  const value = draft.estimatedValueSun
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > MAX_ESTIMATED_VALUE_SUN) {
    problems.push('value')
  }

  if (!coverageIsComplete(!!draft.shipsWorldwide, draft.shipsTo ?? [])) problems.push('coverage')

  return problems
}

/* ───────────────────────────── row mapping ───────────────────────────── */

/** `products` as PostgREST returns it, with `product_images` optionally embedded. */
export interface ProductRow {
  id: string
  seller_id: string
  category_id: string
  title: string
  description: string | null
  condition: ProductCondition
  estimated_value_sun: number | string
  ships_worldwide: boolean
  ships_to: string[] | null
  cash_alternative: boolean
  status: ProductStatus
  created_at: string
  updated_at: string
  product_images?: ProductImageRow[] | null
}

export interface ProductImageRow {
  id: string
  url: string
  sort_order: number
  width: number | null
  height: number | null
  bytes: number | null
}

/**
 * ⚠️ `estimated_value_sun` is a bigint, so it is coerced with `Number()` rather than trusted.
 *
 * Measured, not assumed: this stack's PostgREST returns it as a JSON **number** (verified against the
 * live database — an earlier version of this comment claimed "string" and was wrong). The coercion
 * stays because it normalizes either shape, and because the shape is a property of the serializer
 * rather than of our schema: a config change or a value past 2^53 could make it a string, and then a
 * number field would silently hold `"1000000"` and every comparison would become a string comparison.
 * Our cap is 1e15 sun, comfortably inside the safe-integer range, so the number form is lossless today.
 */
export function mapProduct(row: ProductRow): Product {
  return {
    id: row.id,
    sellerId: row.seller_id,
    categoryId: row.category_id,
    title: row.title,
    description: row.description,
    condition: row.condition,
    estimatedValueSun: Number(row.estimated_value_sun),
    shipsWorldwide: row.ships_worldwide,
    shipsTo: row.ships_to ?? [],
    cashAlternative: row.cash_alternative,
    status: row.status,
    images: (row.product_images ?? [])
      .map((i) => ({
        id: i.id, url: i.url, sortOrder: i.sort_order,
        width: i.width, height: i.height, bytes: i.bytes,
      }))
      .sort((a, b) => a.sortOrder - b.sortOrder),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** The columns every read of a product asks for. Listed once so no caller invents a `select('*')`. */
export const PRODUCT_COLUMNS =
  'id, seller_id, category_id, title, description, condition, estimated_value_sun, ' +
  'ships_worldwide, ships_to, cash_alternative, status, created_at, updated_at'

export const PRODUCT_WITH_IMAGES_COLUMNS =
  `${PRODUCT_COLUMNS}, product_images(id, url, sort_order, width, height, bytes)`
