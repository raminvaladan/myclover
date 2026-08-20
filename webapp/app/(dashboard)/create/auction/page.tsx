'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import PageLoader from '@/components/PageLoader'
import Listbox from '@/components/ui/Listbox'
import ProductFields, {
  EMPTY_PRODUCT_FORM, toProductDraft, type ProductFormState, type ProductCategoryOption,
} from '@/components/marketplace/ProductFields'
import ShippingCoverage from '@/components/marketplace/ShippingCoverage'
import ProductGallery from '@/components/marketplace/ProductGallery'
import type { ProductImage } from '@/lib/marketplace/products'
import { coinLabel, parseCoinToSun } from '@/lib/marketplace/auctions'
import { createAuction } from '@/lib/marketplace/auctions-client'
import './create-auction.css'

/**
 * /create/auction — the seller's create-an-auction wizard. Marketplace A3.
 *
 * ⚠️ **It lives under `/create`, and that is load-bearing.** `proxy.ts` `protectedRoutes` matches on
 * PREFIX, so `/create/auction` inherits `/create`'s guard with no middleware change — and it must NOT
 * be put under `/auction` or `/auctions`, which are in `localizedRoutes` and are served by the intl
 * middleware *before* any auth logic runs. A seller's wizard there would be reachable logged out.
 *
 * ── 🩸 Why two saves, not one ───────────────────────────────────────────────────────────────────
 * The ITEM is created first through M2's `/api/products`, then the auction is opened over it. That is
 * not a quirk of the API: the gallery uploads against a product id, so the product has to exist
 * before a photo can be attached to it. The lottery wizard does exactly the same thing for exactly
 * the same reason, and this reuses its components rather than growing a second product form — M2
 * already owns what a sellable object is.
 *
 * ── The creator gate, twice ─────────────────────────────────────────────────────────────────────
 * Read here so a non-creator is sent to the hub instead of filling in a wizard that will 403, and
 * enforced again in `AuctionService.CreateAsync`, which is the one that counts. Hosting an auction is
 * the same privilege as hosting a lottery; the platform already answered that question once.
 */

/** Durations a seller may pick, in hours. The API clamps against `auction_max_days` regardless. */
const DURATIONS = [12, 24, 48, 72, 120, 168, 240, 336]

export default function CreateAuctionPage() {
  const router = useRouter()
  const t = useTranslations('auctions')
  const tm = useTranslations('marketplace')
  const tc = useTranslations('common')
  const locale = useLocale()
  const lp = localePrefix(locale)

  const [checking, setChecking] = useState(true)
  const [step, setStep] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showErrors, setShowErrors] = useState(false)

  const [categories, setCategories] = useState<ProductCategoryOption[]>([])
  const [form, setForm] = useState<ProductFormState>(EMPTY_PRODUCT_FORM)
  const [productId, setProductId] = useState('')
  const [images, setImages] = useState<ProductImage[]>([])

  // 🩸 Raw strings, kept exactly as typed. `numeric-input-must-not-rewrite`: a field that reformats
  // mid-keystroke eats the decimal point the moment somebody types "1." — so validity is REPORTED.
  const [startPrice, setStartPrice] = useState('')
  const [reserve, setReserve] = useState('')
  const [buyNow, setBuyNow] = useState('')
  const [increment, setIncrement] = useState('1')
  const [durationHours, setDurationHours] = useState(72)

  /* ── the gate ── */
  useEffect(() => {
    let alive = true
    void (async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.replace('/login'); return }
      const { data: profile } = await supabase.from('users').select('role').eq('id', user.id).single()
      if (!alive) return
      if (profile?.role === 'creator' || profile?.role === 'admin') setChecking(false)
      else router.replace(`${lp}/become-creator`)
    })()
    return () => { alive = false }
  }, [router, lp])

  /* ── categories: the same public-read the lottery wizard uses ── */
  useEffect(() => {
    const supabase = createClient()
    void supabase.from('lottery_categories')
      .select('id, name, icon, is_active')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .then(({ data }) => setCategories((data ?? []) as ProductCategoryOption[]))
  }, [])

  const startSun = useMemo(() => parseCoinToSun(startPrice), [startPrice])
  const incSun = useMemo(() => parseCoinToSun(increment), [increment])
  // An empty reserve is "no reserve", which is a valid choice and not an error.
  const reserveSun = useMemo(() => (reserve.trim() === '' ? null : parseCoinToSun(reserve)), [reserve])
  const reserveBad = reserve.trim() !== '' && (reserveSun === null || (startSun !== null && reserveSun < startSun))

  // A5. Empty is "no instant purchase", which is the default and the norm.
  //
  // 🩸 Two floors, both of them refused by `auctions_buy_now_sane` as a CHECK and by the API before
  // that. A Buy-It-Now under the OPENING price is an opening price nobody would ever bid; a
  // Buy-It-Now under the RESERVE would sell the item instantly at a price the seller had, one field
  // earlier, said they would not accept. The second is the one worth catching in the form, because
  // it is the one a seller sets by accident while thinking about two different numbers.
  const buyNowSun = useMemo(() => (buyNow.trim() === '' ? null : parseCoinToSun(buyNow)), [buyNow])
  const buyNowBad = buyNow.trim() !== '' && (
    buyNowSun === null
    || (startSun !== null && buyNowSun < startSun)
    || (reserveSun !== null && buyNowSun < reserveSun)
  )

  const itemReady = toProductDraft(form) !== null
    && (form.shipsWorldwide || form.shipsTo.length > 0)
  const termsReady = startSun !== null && incSun !== null && !reserveBad && !buyNowBad && images.length > 0

  /** Save (or update) the item, so the gallery has something to attach photos to. */
  const saveItem = useCallback(async () => {
    const draft = toProductDraft(form)
    if (!draft) { setShowErrors(true); setError(t('create.itemIncomplete')); return }
    if (!form.shipsWorldwide && form.shipsTo.length === 0) { setShowErrors(true); setError(tm('errors.coverage')); return }

    setBusy(true); setError('')
    try {
      const res = await fetch(productId ? `/api/products/${productId}` : '/api/products', {
        method: productId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      })
      if (!res.ok) {
        // 404 = the marketplace switch went off between page load and submit. "Not found" would be
        // true and useless; saying the feature is unavailable is both true and actionable.
        throw new Error(res.status === 404 ? tm('errors.productUnavailable') : tm('errors.requestFailed'))
      }
      const saved = await res.json()
      setProductId(saved.product.id)
      setImages(saved.product.images ?? [])
      setStep(2)
    } catch (e) {
      setError(e instanceof Error ? e.message : tm('errors.requestFailed'))
    } finally {
      setBusy(false)
    }
  }, [form, productId, t, tm])

  const publish = useCallback(async () => {
    if (!termsReady || startSun === null || incSun === null) { setShowErrors(true); return }
    setBusy(true); setError('')
    try {
      const { id } = await createAuction({
        productId,
        startPriceSun: startSun,
        reservePriceSun: reserveSun,
        bidIncrementSun: incSun,
        buyNowPriceSun: buyNowSun,
        durationHours,
      })
      router.push(`${lp}/auction/${id}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : tm('errors.requestFailed'))
      setBusy(false)
    }
  }, [termsReady, startSun, incSun, reserveSun, buyNowSun, productId, durationHours, router, lp, tm])

  if (checking) return <PageLoader />

  return (
    <div className="cl-ca">
      <header className="cl-ca-head">
        <h1 className="cl-ca-title">{t('create.title')}</h1>
        <p className="cl-ca-sub">{t('create.subtitle')}</p>
        <ol className="cl-ca-steps">
          <li className={step === 1 ? 'is-on' : ''}>{t('create.step1')}</li>
          <li className={step === 2 ? 'is-on' : ''}>{t('create.step2')}</li>
        </ol>
      </header>

      {step === 1 && (
        <section className="cl-ca-card">
          <ProductFields
            form={form}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
            categories={categories}
            symbol="TRX"
            disabled={busy}
            showErrors={showErrors}
          />
          <ShippingCoverage
            shipsWorldwide={form.shipsWorldwide}
            shipsTo={form.shipsTo}
            onChange={({ shipsWorldwide, shipsTo }) => setForm((f) => ({ ...f, shipsWorldwide, shipsTo }))}
            disabled={busy}
            showError={showErrors}
          />
          {error && <p className="cl-ca-error">{error}</p>}
          <button className="cl-ca-cta" onClick={() => void saveItem()} disabled={busy || !itemReady}>
            {busy ? t('create.saving') : t('create.next')}
          </button>
        </section>
      )}

      {step === 2 && (
        <section className="cl-ca-card">
          <ProductGallery
            productId={productId}
            images={images}
            onChange={setImages}
            disabled={busy}
          />
          {/* 🩸 Stated as a requirement, not discovered as a 400. The API refuses a photoless
              listing, and a seller should meet that rule here rather than after pressing publish. */}
          {images.length === 0 && <p className="cl-ca-hint">{t('create.needPhoto')}</p>}

          <div className="cl-ca-grid">
            <Field
              label={t('create.startPrice')}
              hint={t('create.startPriceHint')}
              value={startPrice}
              onChange={setStartPrice}
              bad={showErrors && startSun === null}
              disabled={busy}
            />
            <Field
              label={t('create.increment')}
              hint={t('create.incrementHint')}
              value={increment}
              onChange={setIncrement}
              bad={showErrors && incSun === null}
              disabled={busy}
            />
          </div>

          <Field
            label={t('create.reserve')}
            hint={t('create.reserveHint')}
            value={reserve}
            onChange={setReserve}
            bad={reserveBad}
            disabled={busy}
            optional
          />
          {reserveBad && <p className="cl-ca-error">{t('create.reserveTooLow')}</p>}
          {/* A5 — reserve UX on the seller's side: what an unmet reserve actually DOES, stated where
              the number is typed rather than discovered when the auction ends unsold. */}
          <p className="cl-ca-hint">{t('create.reserveConsequence')}</p>

          <Field
            label={t('create.buyNow')}
            hint={t('create.buyNowHint')}
            value={buyNow}
            onChange={setBuyNow}
            bad={buyNowBad}
            disabled={busy}
            optional
          />
          {buyNowBad && (
            <p className="cl-ca-error">
              {reserveSun !== null && buyNowSun !== null && buyNowSun < reserveSun
                ? t('create.buyNowBelowReserve')
                : t('create.buyNowTooLow')}
            </p>
          )}
          {/* 🎯 The rule a seller has to know BEFORE they set the number, because it decides whether
              the option is still there when somebody wants it: with no reserve the first bid ends
              it; with a reserve it lasts until the reserve is met. */}
          <p className="cl-ca-hint">
            {reserveSun === null ? t('create.buyNowRuleNoReserve') : t('create.buyNowRuleReserve')}
          </p>

          <div>
            <label className="cl-ca-label">{t('create.duration')}</label>
            {/* 🩸 `Listbox`, never a native <select> — `native-form-controls-are-os-chrome`. */}
            <Listbox
              value={String(durationHours)}
              onChange={(v) => setDurationHours(Number(v))}
              label={t('create.duration')}
              options={DURATIONS.map((h) => ({
                value: String(h),
                label: h < 24 ? t('create.hours', { count: h }) : t('create.days', { count: h / 24 }),
              }))}
              disabled={busy}
            />
            <p className="cl-ca-hint">{t('create.durationHint')}</p>
          </div>

          {/* What the seller is actually agreeing to, in numbers, before they press the button. */}
          <div className="cl-ca-summary">
            <p>{t('create.summaryOpening', { price: coinLabel(startSun ?? 0, locale) })}</p>
            <p>{t('create.summaryIncrement', { step: coinLabel(incSun ?? 0, locale) })}</p>
            <p>{reserveSun === null ? t('create.summaryNoReserve') : t('create.summaryReserve')}</p>
            {buyNowSun !== null && (
              <p>{t('create.summaryBuyNow', { price: coinLabel(buyNowSun, locale) })}</p>
            )}
            <p className="cl-ca-hint">{t('create.summaryFee')}</p>
          </div>

          {error && <p className="cl-ca-error">{error}</p>}
          <div className="cl-ca-actions">
            <button className="cl-ca-link" onClick={() => setStep(1)} disabled={busy}>
              {tc('back')}
            </button>
            <button className="cl-ca-cta" onClick={() => void publish()} disabled={busy || !termsReady}>
              {busy ? t('create.publishing') : t('create.publish')}
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

/**
 * One money field.
 *
 * 🩸 `type="text"` + `inputMode="decimal"`, the raw string kept exactly as typed, validity REPORTED
 * by the parent rather than enforced by rewriting. `numeric-input-must-not-rewrite`.
 */
function Field({
  label, hint, value, onChange, bad, disabled, optional,
}: {
  label: string
  hint: string
  value: string
  onChange: (v: string) => void
  bad?: boolean
  disabled?: boolean
  optional?: boolean
}) {
  return (
    <div>
      <label className="cl-ca-label">{label}{optional && <span className="cl-ca-opt"> ·</span>}</label>
      <div className="cl-ca-field">
        <input
          className={`cl-ca-input${bad ? ' is-bad' : ''}`}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="cl-ca-suffix">TRX</span>
      </div>
      <p className="cl-ca-hint">{hint}</p>
    </div>
  )
}
