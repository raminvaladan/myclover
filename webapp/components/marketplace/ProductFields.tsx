'use client'

import { useTranslations } from 'next-intl'
import Listbox from '@/components/ui/Listbox'
import ShippingCoverage from './ShippingCoverage'
import {
  PRODUCT_CONDITIONS, PRODUCT_TITLE_MAX, PRODUCT_TITLE_MIN, PRODUCT_DESCRIPTION_MAX,
  coinToSun, normalizeCoverage, sunToCoinInput,
  type ProductCondition, type ProductDraft, type Product,
} from '@/lib/marketplace/products'
import { fieldStyle, invalidField, labelStyle, hintStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — the fields that describe a physical prize (marketplace M2).
 *
 * P1 drops this into the create wizard as one step; M2 ships it with no consumer. Everything the
 * seller types about the THING lives here — title, description, category, condition, valuation,
 * coverage, cash fallback — and nothing about the lottery or the auction does. That is the same
 * split the `products` table makes, kept in the UI so one does not drift from the other.
 *
 * ── The estimated value is the field to be careful with ─────────────────────────────────────────
 * It is stored in sun and typed in coin, and the tempting implementation — `type="number"` plus a
 * sanitizer that strips what does not fit — is wrong twice over. A `type="number"` spinner changes a
 * focused value when the mouse wheel scrolls the form, and a sanitizer REWRITES what the user typed,
 * so a mistyped "1..5" silently becomes "1.5" and the seller never learns their input was wrong.
 * So: `type="text"` + `inputMode="decimal"`, the raw string is kept exactly as typed, and validity
 * is REPORTED. (See numeric-input-must-not-rewrite.)
 */

/** What the form holds. `estimatedValue` is the RAW string the seller typed, never a number. */
export interface ProductFormState {
  title: string
  description: string
  categoryId: string
  condition: ProductCondition | ''
  estimatedValue: string
  shipsWorldwide: boolean
  shipsTo: string[]
  cashAlternative: boolean
}

export const EMPTY_PRODUCT_FORM: ProductFormState = {
  title: '', description: '', categoryId: '', condition: '',
  estimatedValue: '', shipsWorldwide: false, shipsTo: [], cashAlternative: false,
}

/** An existing product back into form state, so an edit screen starts from what was saved. */
export function productToForm(product: Product): ProductFormState {
  return {
    title: product.title,
    description: product.description ?? '',
    categoryId: product.categoryId,
    condition: product.condition,
    estimatedValue: sunToCoinInput(product.estimatedValueSun),
    shipsWorldwide: product.shipsWorldwide,
    shipsTo: product.shipsTo,
    cashAlternative: product.cashAlternative,
  }
}

/**
 * Form state → the API's shape, or null when the typed value is not a valid amount.
 *
 * Returning null rather than 0 is the point: 0 would sail past `estimated_value_sun > 0` looking
 * like a decision somebody made, and a prize valued at nothing is a lottery nobody can price.
 */
export function toProductDraft(form: ProductFormState): ProductDraft | null {
  const sun = coinToSun(form.estimatedValue)
  if (sun === null || !form.condition) return null
  return {
    title: form.title.trim(),
    description: form.description.trim() || null,
    categoryId: form.categoryId,
    condition: form.condition,
    estimatedValueSun: sun,
    shipsWorldwide: form.shipsWorldwide,
    shipsTo: normalizeCoverage(form.shipsTo),
    cashAlternative: form.cashAlternative,
  }
}

export interface ProductCategoryOption {
  id: string
  name: string
  icon: string | null
}

export default function ProductFields({
  form, onChange, categories, symbol, disabled, showErrors, hideCategory,
}: {
  form: ProductFormState
  onChange: (patch: Partial<ProductFormState>) => void
  /** M1's active categories, already localized. The parent fetches them; this only renders them. */
  categories: ProductCategoryOption[]
  /**
   * The parent has already asked for the category and is supplying `form.categoryId` itself. The
   * lottery wizard asks it on step 1 (it decides the /browse page) from the SAME `lottery_categories`
   * list this component would show, so drawing the box again on step 2 asked one question twice
   * with two answers possible. The field is only hidden, never skipped: `toProductDraft` still
   * requires a category, so a parent that hides it must fill it.
   */
  hideCategory?: boolean
  /** Native coin symbol of the settlement chain — the parent knows it, this must not guess. */
  symbol: string
  disabled?: boolean
  /** Start showing field-level errors. The parent decides when (usually: after a failed submit). */
  showErrors?: boolean
}) {
  const t = useTranslations('marketplace')

  const title = form.title.trim()
  const titleBad = title.length > 0 && (title.length < PRODUCT_TITLE_MIN || title.length > PRODUCT_TITLE_MAX)
  const descBad = form.description.length > PRODUCT_DESCRIPTION_MAX
  // An empty box is not yet an error — it is a field nobody has reached. Only a non-empty value that
  // cannot be parsed is worth interrupting somebody for while they type.
  const valueBad = form.estimatedValue.trim().length > 0 && coinToSun(form.estimatedValue) === null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <label style={labelStyle}>{t('product.titleLabel')}</label>
        <input
          type="text"
          value={form.title}
          disabled={disabled}
          maxLength={PRODUCT_TITLE_MAX}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder={t('product.titlePlaceholder')}
          style={titleBad || (showErrors && !title) ? invalidField : fieldStyle}
        />
        {(titleBad || (showErrors && !title)) && <p style={errorStyle}>{t('errors.title')}</p>}
      </div>

      <div>
        <label style={labelStyle}>{t('product.descLabel')}</label>
        <textarea
          value={form.description}
          disabled={disabled}
          rows={4}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder={t('product.descPlaceholder')}
          style={{ ...(descBad ? invalidField : fieldStyle), resize: 'none' }}
        />
        {descBad && <p style={errorStyle}>{t('errors.description')}</p>}
      </div>

      {!hideCategory && (
        <div>
          <label style={labelStyle}>{t('product.categoryLabel')}</label>
          {/* Listbox, never a native <select>: the OPEN option list is painted by the operating system
              and reverts to OS grey the moment it opens. */}
          <Listbox
            label={t('product.categoryLabel')}
            value={form.categoryId}
            disabled={disabled}
            onChange={(categoryId) => onChange({ categoryId })}
            options={[
              { value: '', label: t('product.categoryPlaceholder') },
              ...categories.map((c) => ({ value: c.id, label: c.icon ? `${c.icon} ${c.name}` : c.name })),
            ]}
          />
          {showErrors && !form.categoryId && <p style={errorStyle}>{t('errors.category')}</p>}
        </div>
      )}

      <div>
        <label style={labelStyle}>{t('product.conditionLabel')}</label>
        <Listbox
          label={t('product.conditionLabel')}
          value={form.condition}
          disabled={disabled}
          onChange={(condition) => onChange({ condition: condition as ProductCondition })}
          options={[
            { value: '', label: t('product.conditionPlaceholder') },
            ...PRODUCT_CONDITIONS.map((c) => ({ value: c, label: t(`condition.${c}`) })),
          ]}
        />
        {showErrors && !form.condition && <p style={errorStyle}>{t('errors.condition')}</p>}
      </div>

      <div>
        <label style={labelStyle}>{t('product.valueLabel', { symbol })}</label>
        <input
          type="text"
          inputMode="decimal"
          value={form.estimatedValue}
          disabled={disabled}
          // No sanitizer. The value goes into state exactly as typed; `coinToSun` decides whether it
          // is an amount, and the message below says so.
          onChange={(e) => onChange({ estimatedValue: e.target.value })}
          placeholder={t('product.valuePlaceholder')}
          aria-invalid={valueBad || undefined}
          style={valueBad || (showErrors && !form.estimatedValue.trim()) ? invalidField : fieldStyle}
        />
        {valueBad || (showErrors && !form.estimatedValue.trim())
          ? <p style={errorStyle}>{t('errors.value')}</p>
          : <p style={hintStyle}>{t('product.valueHint')}</p>}
      </div>

      <ShippingCoverage
        shipsWorldwide={form.shipsWorldwide}
        shipsTo={form.shipsTo}
        disabled={disabled}
        showError={showErrors}
        onChange={({ shipsWorldwide, shipsTo }) => onChange({ shipsWorldwide, shipsTo })}
      />

      <div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: disabled ? 'default' : 'pointer' }}>
          <input
            type="checkbox"
            checked={form.cashAlternative}
            disabled={disabled}
            onChange={(e) => onChange({ cashAlternative: e.target.checked })}
            style={{ width: 16, height: 16, accentColor: 'var(--accent)' }}
          />
          <span style={{ fontSize: 14, color: 'var(--text-primary)' }}>{t('product.cashAlternativeLabel')}</span>
        </label>
        <p style={hintStyle}>{t('product.cashAlternativeHint', { symbol })}</p>
      </div>
    </div>
  )
}
