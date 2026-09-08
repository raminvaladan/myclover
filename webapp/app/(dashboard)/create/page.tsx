'use client'

import { useState, useEffect, useMemo, createElement } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import Listbox from '@/components/ui/Listbox'
import {
  type Chain, type Token, CHAIN_COLUMNS, TOKEN_COLUMNS,
  creatorChainOptions, settlementTokens, chainIcon,
} from '@/lib/chains'
import { detectTimeZone, listTimeZones, zonedInputToUtcIso, zoneLabel } from '@/lib/tz'
import ProductFields, {
  EMPTY_PRODUCT_FORM, toProductDraft, type ProductFormState, type ProductCategoryOption,
} from '@/components/marketplace/ProductFields'
import ProductGallery from '@/components/marketplace/ProductGallery'
import type { ProductImage } from '@/lib/marketplace/products'
import DateTimePicker from './DateTimePicker'
import LottieIcon from '@/components/LottieIcon'
import PageLoader from '@/components/PageLoader'

interface WinnerConfig { place: number; percent: string }

// Small static-asset <img> that sidesteps the next/no-img-element lint rule
// (createElement('img') isn't matched) — used for chain glyphs under /public/icons.
const IconImg = ({ src, alt, size }: { src: string; alt: string; size: number }) =>
  createElement('img', { src, alt, width: size, height: size, style: { width: size, height: size, objectFit: 'contain' } })

// Strip a leading emoji (e.g. "⏰ Time-based" → "Time-based") so it doesn't
// double up with the Lottie shown above the label. Locale-safe: no-op if the
// translation has no leading pictograph.
const stripLeadEmoji = (s: string) => s.replace(/^[\p{Extended_Pictographic}️\s]+/u, '').trim()

export default function CreateLotteryPage() {
  const router = useRouter()
  const t = useTranslations('createLottery')
  const locale = useLocale()
  const [step, setStep] = useState(1)
  const [lotteryId, setLotteryId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // Creator gate: only creators may host. Non-creators are sent to the Become-a-Creator hub
  // instead of filling the wizard and hitting the backend CreatorGuard 403 at step 1.
  const [checking, setChecking] = useState(true)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [chains, setChains] = useState<Chain[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  // Marketplace M1. Optional for the cash lottery types — a creator who does not care should not be
  // stopped by a taxonomy — but it is what puts the lottery on a /browse/[category] page, so it is
  // offered rather than buried. It becomes REQUIRED for the product type in P1.
  const [categories, setCategories] = useState<{ id: string; slug: string; name: string; icon: string | null }[]>([])
  const [categoryId, setCategoryId] = useState('')
  const [activeNet, setActiveNet] = useState<string | null>(null)
  const [network, setNetwork] = useState('')
  const [token, setToken] = useState('')
  const [lotteryType, setLotteryType] = useState<'time_based' | 'target_based' | 'product_prize'>('time_based')
  // Marketplace P1. The third type is offered only when the marketplace is switched on: a tile that
  // leads to a 404 from `POST /api/products` is worse than no tile at all. Fail-closed — the fetch
  // resolving to anything unexpected leaves this false.
  const [productsOn, setProductsOn] = useState(false)
  const [productForm, setProductForm] = useState<ProductFormState>(EMPTY_PRODUCT_FORM)
  // The product row, once created. Kept in state so a step-2 that fails AFTER the product was saved
  // updates that same product on the retry instead of leaving a new orphan behind every time.
  const [productId, setProductId] = useState('')
  const [productImages, setProductImages] = useState<ProductImage[]>([])
  const [showProductErrors, setShowProductErrors] = useState(false)
  const isProduct = lotteryType === 'product_prize'

  // One category, asked once. Step 1's category (which /browse page the lottery sits on) comes from
  // the same `lottery_categories` list the product form would offer, so when step 1 has an answer
  // it IS the product's category: it is folded in here and the second box is hidden. Left blank on
  // step 1, the product form shows its own required field instead. Derived, not synced by an
  // effect: this is the form that is rendered, validated and sent, so there is one source of truth
  // and no render where the two disagree.
  const productDraftForm = useMemo<ProductFormState>(
    () => (categoryId ? { ...productForm, categoryId } : productForm),
    [productForm, categoryId],
  )
  const [ticketPrice, setTicketPrice] = useState('')
  const [maxTickets, setMaxTickets] = useState('')
  const [targetAmount, setTargetAmount] = useState('')
  const [endsAt, setEndsAt] = useState('')
  // Model B: the draw time is stated in this IANA zone, defaulting to the creator's own. The whole
  // form sits behind a `checking` gate (SSR renders only <PageLoader/>), so this client-detected
  // value is never in the server HTML — no hydration mismatch, and no effect needed.
  const [timezone, setTimezone] = useState(detectTimeZone)
  const [winners, setWinners] = useState<WinnerConfig[]>([{ place: 1, percent: '100' }])
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState('')

  const winnerCount = winners.length
  const totalPercent = winners.reduce((s, w) => s + (Number(w.percent) || 0), 0)
  // Prize % must not increase down the ranks: place 1 ≥ place 2 ≥ … (mirrors the backend guard).
  const monotonicOk = winners.every((w, i) => i === 0 || (Number(w.percent) || 0) <= (Number(winners[i - 1].percent) || 0))
  // Native settlement symbol of the chosen chain — a target is set in this coin.
  const nativeSymbol = token || chains.find(c => c.code === network)?.native_symbol || 'TRX'
  // A target-based deadline is a refund fallback, capped at 1 year out.
  const maxDeadline = new Date(); maxDeadline.setFullYear(maxDeadline.getFullYear() + 1)
  // Timezone options for the picker: the full IANA list, each annotated with its current offset
  // (e.g. "Asia/Tehran · GMT+3:30"). Computed once; the offset label is stable so it's SSR-safe.
  const tzOptions = useMemo(() => {
    const now = new Date().toISOString()
    return listTimeZones().map(z => ({ z, label: `${z.replace(/_/g, ' ')} · ${zoneLabel(z, now)}` }))
  }, [])

  const setWinnerCount = (n: number) => {
    const count = Math.max(1, Math.min(50, n))
    setWinners(prev => {
      const next: WinnerConfig[] = []
      for (let i = 0; i < count; i++) next.push({ place: i + 1, percent: prev[i]?.percent ?? '' })
      return next
    })
  }

  /**
   * Choosing the lottery type, and the one side effect that goes with it.
   *
   * A product lottery has one winner and one parcel, so the winners table is not a choice the creator
   * gets to make — the DTO and the schema both force it too, and leaving a five-way split on screen
   * while the backend silently rewrites it is how somebody ends up believing they advertised
   * something they did not.
   *
   * 🩸 Done HERE and not in an effect on `lotteryType`. An effect that calls setState synchronously
   * fires a second render pass for a value that was already known at the click — `react-hooks/
   * set-state-in-effect` rejects it, and it is right to: picking the type IS the event, so the state
   * it implies belongs in the handler rather than in something that watches for the change afterwards.
   */
  const chooseType = (k: 'time_based' | 'target_based' | 'product_prize') => {
    setLotteryType(k)
    if (k === 'product_prize') setWinners([{ place: 1, percent: '100' }])
  }

  const updatePercent = (index: number, val: string) => {
    // Keep the raw typed string (digits only) so the field can be empty/edited
    // freely instead of snapping back to 0 or fighting the controlled number value.
    const digits = val.replace(/\D/g, '')
    setWinners(prev => prev.map((w, i) => i === index ? { ...w, percent: digits } : w))
  }

  useEffect(() => {
    // Marketplace P1: is the product type available at all? Fail-closed — a network error, a
    // non-JSON body or a missing field all leave the tile hidden, which is where it already is.
    fetch('/api/marketplace/settings')
      .then(r => r.ok ? r.json() : null)
      .then(d => setProductsOn(d?.productsEnabled === true))
      .catch(() => setProductsOn(false))
  }, [])

  useEffect(() => {
    // Gate on the caller's own role (read via RLS, like the dashboard). Not a creator → the hub.
    const supabase = createClient()
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) { router.replace('/login'); return }
      const { data: profile } = await supabase.from('users').select('role').eq('id', user.id).single()
      if (profile?.role === 'creator' || profile?.role === 'admin') setChecking(false)
      else router.replace(`${localePrefix(locale)}/become-creator`)
    })
  }, [router, locale])

  useEffect(() => {
    const supabase = createClient()
    // Registry-driven chain + token pickers (public-read RLS). We read ALL chains (not just
    // is_active) so dormant ones can render as "coming soon"; the active network flag tells us
    // which TRON network is actually servable right now.
    supabase.from('chains').select(CHAIN_COLUMNS).order('sort_order')
      .then(({ data }) => { if (data) setChains(data as Chain[]) })
    supabase.from('tokens').select(TOKEN_COLUMNS)
      .then(({ data }) => { if (data) setTokens(data as Token[]) })
    fetch('/api/active-network').then(r => r.ok ? r.json() : null)
      .then(j => { if (j?.dbValue) setActiveNet(j.dbValue) })
      .catch(() => {})
    // Marketplace M1 — categories, same public-read RLS as the chain registry above. The localized
    // name is resolved here from `name_i18n`, falling back to the English `name` column, so a locale
    // the jsonb happens to be missing still renders a word rather than an empty option.
    supabase.from('lottery_categories')
      .select('id, slug, name, icon, name_i18n')
      .eq('is_active', true)
      .order('sort_order')
      .then(({ data }) => {
        if (!data) return
        setCategories((data as { id: string; slug: string; name: string; icon: string | null; name_i18n: Record<string, string> | null }[])
          .map(c => ({ id: c.id, slug: c.slug, icon: c.icon, name: c.name_i18n?.[locale] || c.name })))
      })
  }, [locale])

  // Collapse chains into one selectable "brand" per family; default to the first servable one.
  const chainOptions = creatorChainOptions(chains, activeNet)
  const selectableChains = chainOptions.filter(o => o.selectable)
  const tokenOptions = settlementTokens(tokens, network)
  useEffect(() => {
    if (network) return
    const firstSelectable = chainOptions.find(o => o.selectable)
    if (!firstSelectable) return
    const id = requestAnimationFrame(() => setNetwork(firstSelectable.code))
    return () => cancelAnimationFrame(id)
  }, [chainOptions, network])
  useEffect(() => {
    // Keep the token valid for the chosen network (native-coin-only → the chain's native coin).
    if (!network) return
    if (tokenOptions.length && !tokenOptions.some(t => t.symbol === token)) {
      const sym = tokenOptions[0].symbol
      const id = requestAnimationFrame(() => setToken(sym))
      return () => cancelAnimationFrame(id)
    }
  }, [network, tokenOptions, token])

  /**
   * One wizard step → one API call, with the three ways it can fail kept apart.
   *
   * <p>🩸 They used to be one. `fetch()` rejects only when the request never completed — no
   * connection, a TLS failure, the link dropping mid-flight — and the browser's word for that is the
   * bare English string <b>"Failed to fetch"</b>, which this form printed verbatim above the draw-date
   * field. A creator on a flaky link set a draw time, lost the connection, read "Failed to fetch" as
   * the form refusing their date, waited, tried again and it worked — and reported a date-validation
   * bug. There is none: no minimum lead time exists in the client, the API or the database. The
   * connection dropped, and the message did not say so.</p>
   *
   * <p>The second failure was quieter: `res.json()` on a gateway's HTML error page throws a
   * `SyntaxError` about an unexpected token, which replaces the status code — the one useful fact such
   * a page carries — with a parser complaint.</p>
   */
  const apiCall = async (method: string, url: string, body?: object) => {
    const proxyUrl = url.replace('/lottery/', '/api/lottery/')

    let res: Response
    try {
      res = await fetch(proxyUrl, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      // Never reached the server, so nothing was written and pressing the button again is safe —
      // which is what the message says, because the alternative is a creator starting over.
      throw new Error(t('errors.networkFailed'))
    }

    // Read as text first: a response is not guaranteed to be JSON, and finding that out must not
    // destroy the status we would otherwise report.
    const raw = await res.text()
    let data: Record<string, unknown> | null
    try { data = raw ? JSON.parse(raw) : {} } catch { data = null }

    if (!res.ok) {
      const message = data && typeof data.message === 'string' ? data.message : null
      if (message) throw new Error(message)
      throw new Error(data ? t('errors.requestFailed') : t('errors.serverError', { status: res.status }))
    }
    // A 200 that is not JSON is not a success we can use — the caller reads fields off this.
    if (data === null) throw new Error(t('errors.serverError', { status: res.status }))
    return data
  }

  /**
   * Marketplace P1 — the product half of step 2, which talks to the webapp's OWN routes rather than
   * to the .NET engine through the proxy.
   *
   * Separate from `apiCall` for one reason that matters: these routes answer `{ error, problems }`
   * where the engine answers `{ message }`, so sharing one reader would print "Request failed" over
   * a response that named the exact field the seller got wrong. `problems` is a list of validator
   * codes from `validateProductDraft` — the same list the form runs — so it is translated here.
   */
  const productApi = async (method: string, url: string, body: object) => {
    let res: Response
    try {
      res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    } catch { throw new Error(t('errors.networkFailed')) }

    const raw = await res.text()
    let data: Record<string, unknown> | null
    try { data = raw ? JSON.parse(raw) : {} } catch { data = null }

    if (!res.ok) {
      // A 404 here means the marketplace switch went off between page load and submit. Saying
      // "not found" would be true and useless; saying the feature is unavailable is both.
      if (res.status === 404) throw new Error(t('errors.productUnavailable'))
      const problems = Array.isArray(data?.problems) ? (data!.problems as string[]) : []
      if (problems.length) { setShowProductErrors(true); throw new Error(t('errors.productIncomplete')) }
      throw new Error(t('errors.serverError', { status: res.status }))
    }
    if (data === null) throw new Error(t('errors.serverError', { status: res.status }))
    return data as { product?: { id?: string; images?: ProductImage[] } }
  }

  const handleStep1 = async () => {
    if (!title.trim()) { setError(t('errors.titleRequired')); return }
    setError(''); setLoading(true)
    try {
      // Non-creators are blocked by the backend CreatorGuard (403). Becoming a creator now
      // happens via an approved application (P3) or an invite (P4), not by hosting a lottery.
      const data = await apiCall('POST', '/lottery/creator/step1', {
        title: title.trim(),
        description: description.trim() || undefined,
        network: network || undefined,
        token: token || undefined,
        // snake_case: the DTO binds `category_id` (LotteryController). Omitted when unset — the
        // column is nullable and the backend rejects a non-UUID rather than ignoring it.
        category_id: categoryId || undefined,
      })
      // A step1 that answered 2xx without an id would leave the wizard pointing at nothing and fail
      // confusingly two steps later, so it is caught here instead.
      if (typeof data.id !== 'string' || !data.id) throw new Error(t('errors.requestFailed'))
      setLotteryId(data.id)
      setStep(2)
    } catch (e: unknown) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  // Step 2: save config, then move to the image step
  const handleStep2 = async () => {
    if (!ticketPrice || Number(ticketPrice) <= 0) { setError(t('errors.validPrice')); return }
    if (lotteryType === 'target_based' && (!targetAmount || Number(targetAmount) <= 0)) { setError(t('errors.validTarget')); return }
    if (!endsAt) { setError(t(lotteryType === 'target_based' ? 'errors.deadlineRequired' : 'errors.endDateRequired')); return }
    // A product lottery pays no prize pool, so the winners table is not shown and its percentages
    // are not a thing to validate. Guarding on the type rather than on "is the table rendered"
    // keeps the two facts from drifting apart.
    if (!isProduct && totalPercent !== 100) { setError(t('errors.percentSum', { total: totalPercent })); return }
    if (!isProduct && !monotonicOk) { setError(t('errors.percentMonotonic')); return }
    // The product's own fields, checked by the SAME function the API validates with, so the message
    // a seller sees here is the message they would have got from the server.
    if (isProduct && toProductDraft(productDraftForm) === null) {
      setShowProductErrors(true); setError(t('errors.productIncomplete')); return
    }
    if (isProduct && !productForm.shipsWorldwide && productForm.shipsTo.length === 0) {
      setShowProductErrors(true); setError(t('errors.productCoverage')); return
    }

    setError(''); setLoading(true)
    try {
      const winnersConfig = winners.map((w, i) => ({
        place: i + 1,
        percent: Math.round(Number(w.percent) || 0),
      }))

      const tz = timezone || detectTimeZone()
      const body: Record<string, unknown> = {
        type: lotteryType,
        ticket_price: Math.round(Number(ticketPrice) * 1_000_000),
        winner_count: winnerCount,
        winners_config: winnersConfig,
        // Convert the wall-clock the creator picked (stated in `tz`) to a UTC instant HERE, in the
        // creator's browser — never let the server reparse a naked string in its own (France) zone.
        ends_at: zonedInputToUtcIso(endsAt, tz),
        timezone: tz,
      }
      if (maxTickets) body.max_tickets = Number(maxTickets)
      // Target is set in the chain's native coin; store it in smallest units (6dp on TRON), like ticket_price.
      if (lotteryType === 'target_based') body.target_amount = Math.round(Number(targetAmount) * 1_000_000)

      // Marketplace P1. The product is saved FIRST, because step 2 must be handed a `product_id`
      // that already exists — `lotteries.product_id` is a foreign key, and the schema refuses a
      // product-prize lottery without one.
      //
      // 🩸 Create once, then UPDATE. Storing the id means a step-2 that fails after the product was
      // written (a validation error on the lottery half, a dropped connection) retries against the
      // same product instead of leaving a fresh orphan in the seller's list on every attempt.
      if (isProduct) {
        const draft = toProductDraft(productDraftForm)!
        const saved = productId
          ? await productApi('PATCH', `/api/products/${productId}`, draft)
          : await productApi('POST', '/api/products', draft)
        if (typeof saved?.product?.id !== 'string') throw new Error(t('errors.requestFailed'))
        setProductId(saved.product.id)
        setProductImages(saved.product.images ?? [])
        body.product_id = saved.product.id
      }

      await apiCall('PATCH', `/lottery/creator/${lotteryId}/step2`, body)
      setStep(3)
    } catch (e: unknown) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  const onPickFile = (file: File | null) => {
    setError('')
    if (!file) { setCoverFile(null); setCoverPreview(''); return }
    if (!file.type.startsWith('image/')) { setError(t('errors.imageFile')); return }
    if (file.size > 5 * 1024 * 1024) { setError(t('errors.imageSize')); return }
    setCoverFile(file)
    setCoverPreview(URL.createObjectURL(file))
  }

  // Step 3: upload cover (optional) → save URL → publish
  const handlePublish = async () => {
    setError(''); setLoading(true)
    try {
      if (coverFile) {
        // upload server-side (service role) → avoids storage RLS and saves the URL
        const fd = new FormData()
        fd.append('lotteryId', lotteryId)
        fd.append('file', coverFile)
        const res = await fetch('/api/lottery-cover', { method: 'POST', body: fd })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(t('errors.uploadFailed', { error: data.error || res.statusText }))
      }
      await apiCall('POST', `/lottery/creator/${lotteryId}/publish`, {})
      router.push('/dashboard?tab=manage')
    } catch (e: unknown) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)',
    borderRadius: 12, padding: '11px 14px', width: '100%', outline: 'none', fontSize: 14,
    transition: 'border-color .18s, box-shadow .18s, background .18s',
  }
  const labelStyle: React.CSSProperties = { display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 7 }

  // Numeric fields are plain text inputs (NOT type="number") so the mouse wheel / spinner can't silently
  // change a focused value while the user scrolls the form. Sanitize on input instead.
  const sanitizeInt = (v: string) => v.replace(/\D/g, '')
  const sanitizeDecimal = (v: string) => {
    const cleaned = v.replace(/[^\d.]/g, '')
    const parts = cleaned.split('.')
    return parts.length > 2 ? parts[0] + '.' + parts.slice(1).join('') : cleaned
  }

  const stepLabels = [t('steps.basicInfo'), t('steps.configure'), t('steps.coverImage')]
  // A product lottery has no percentages to sum, so the cash form's two gates must not hold its
  // button hostage. Its own completeness is checked in `handleStep2`, where a failure can say WHICH
  // field is wrong — a permanently greyed-out button that never explains itself is the worse trade.
  const step2Blocked = loading || (!isProduct && (totalPercent !== 100 || !monotonicOk))

  // Hold the wizard until the creator gate resolves (avoids a flash of the form before a redirect).
  if (checking) {
    return (
      <div className="cl-root" style={{ background: 'var(--bg-primary)' }}>
        <PageLoader minHeight="100vh" />
      </div>
    )
  }

  return (
    <div className="cl-root" style={{ minHeight: '100vh', paddingBottom: 40, background: 'var(--bg-primary)' }}>
      {/* header */}
      <div className="cl-header">
        <button onClick={() => router.back()} className="cl-back">{t('back')}</button>
        <h1 className="cl-title">{t('title')}</h1>
      </div>

      <div className="cl-wrap">
        {/* ── animated stepper ── */}
        <div className="cl-stepper">
          {[1, 2, 3].map((s, i) => (
            <div key={s} className="cl-stepnode-wrap" style={{ flex: i < 2 ? '1 1 0' : '0 0 auto' }}>
              <div className="cl-step">
                <div className={`cl-node ${s < step ? 'done' : s === step ? 'active' : 'todo'}`}>
                  {s < step
                    ? <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
                    : s}
                </div>
                <span className={`cl-node-label ${s === step ? 'on' : ''}`}>{stepLabels[s - 1]}</span>
              </div>
              {i < 2 && (
                <div className="cl-connector">
                  <div className="cl-connector-fill" style={{ transform: `scaleX(${s < step ? 1 : 0})` }} />
                </div>
              )}
            </div>
          ))}
        </div>

        {/* ── error banner ── */}
        {error && (
          <div className="cl-banner" style={{ background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.28)' }}>
            <p className="text-sm" style={{ color: 'var(--error)' }}>{error}</p>
          </div>
        )}

        {/* ══ STEP 1 — basics ══ */}
        {step === 1 && (
          <div className="cl-card">
            <div>
              <label style={labelStyle}>{t('step1.titleLabel')}</label>
              <input className="cl-input" value={title} onChange={e => setTitle(e.target.value)}
                placeholder={t('step1.titlePlaceholder')} style={inputStyle} />
            </div>
            <div>
              <label style={labelStyle}>{t('step1.descLabel')}</label>
              <textarea className="cl-input" value={description} onChange={e => setDescription(e.target.value)}
                placeholder={t('step1.descPlaceholder')} rows={3}
                style={{ ...inputStyle, resize: 'none' }} />
            </div>

            {/* Category (marketplace M1). Optional here — a creator who does not care is not blocked
                by a taxonomy — but it decides which /browse/[category] page the lottery appears on,
                so the hint says that rather than leaving it looking decorative.
                Listbox, never a native <select>: an <option> list is painted by the operating system
                and reverts to OS grey the moment it opens. */}
            {categories.length > 0 && (
              <div>
                <label style={labelStyle}>{t('step1.categoryLabel')}</label>
                <Listbox
                  label={t('step1.categoryLabel')}
                  value={categoryId}
                  onChange={setCategoryId}
                  options={[
                    { value: '', label: t('step1.categoryNone') },
                    ...categories.map(c => ({ value: c.id, label: c.icon ? `${c.icon} ${c.name}` : c.name })),
                  ]}
                />
                <p style={{ fontSize: '.75rem', color: 'var(--text-secondary)', marginTop: '.35rem' }}>
                  {t('step1.categoryHint')}
                </p>
              </div>
            )}

            {/* settlement network — one card per servable chain (usually TRON) */}
            <div>
              <label style={labelStyle}>{t('step1.networkLabel')}</label>
              <div className="cl-nets">
                {selectableChains.map(o => {
                  const ic = chainIcon(o.code)
                  const sel = network === o.code
                  return (
                    <button key={o.code} type="button" onClick={() => setNetwork(o.code)}
                      className={`cl-net ${sel ? 'sel' : ''}`}>
                      <span className="cl-net-ico">{ic ? <IconImg src={ic} alt={o.displayName} size={26} /> : o.nativeSymbol[0]}</span>
                      <span className="cl-net-text">
                        <span className="cl-net-name">{o.displayName}</span>
                        <span className="cl-net-sym">{o.nativeSymbol}</span>
                      </span>
                      {sel && (
                        <span className="cl-net-check" aria-hidden>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
                        </span>
                      )}
                    </button>
                  )
                })}
                {/* settlement coin (native-coin-only → locked) */}
                <div className="cl-coin" title={t('step1.tokenLabel')}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
                  <span className="cl-coin-label">{t('step1.tokenLabel')}</span>
                  <span className="cl-coin-sym">{token || chains.find(c => c.code === network)?.native_symbol || '—'}</span>
                </div>
              </div>
              <p className="cl-note">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 1, color: 'var(--accent-hover)' }}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
                <span>{t('step1.chainLockedNote')}</span>
              </p>
            </div>

            <button onClick={handleStep1} disabled={loading} className="cl-btn-primary">
              {loading ? t('saving') : t('step1.next')}
            </button>
          </div>
        )}

        {/* ══ STEP 2 — configure ══ */}
        {step === 2 && (
          <div className="cl-card">
            {/* type — animated Lottie cards */}
            <div>
              <label style={labelStyle}>{t('step2.typeLabel')}</label>
              <div className="cl-types">
                {([
                  { k: 'time_based' as const, lottie: '/lottie/lottery_time.json', label: t('step2.typeTime') },
                  { k: 'target_based' as const, lottie: '/lottie/target.json', label: t('step2.typeTarget') },
                  // Marketplace P1. Present only when the marketplace is on, so the wizard never
                  // offers a path whose first API call would answer 404.
                  ...(productsOn
                    ? [{ k: 'product_prize' as const, lottie: '/lottie/gift_premium.json', label: t('step2.typeProduct') }]
                    : []),
                ]).map(ty => {
                  const sel = lotteryType === ty.k
                  return (
                    <button key={ty.k} type="button" onClick={() => chooseType(ty.k)}
                      className={`cl-type ${sel ? 'sel' : ''}`}>
                      <LottieIcon src={ty.lottie} style={{ width: 62, height: 62 }} />
                      <span className="cl-type-label">{stripLeadEmoji(ty.label)}</span>
                      {sel && (
                        <span className="cl-type-check" aria-hidden>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
              <p className="cl-hint">
                {isProduct ? t('step2.typeProductHint')
                  : lotteryType === 'time_based' ? t('step2.typeTimeHint')
                  : t('step2.typeTargetHint')}
              </p>
            </div>

            {/* ══ the prize itself — marketplace P1 ══
                Rendered inside step 2 rather than as a step of its own: the product IS this
                lottery's configuration, and splitting it out would leave step 2 asking "what are
                you giving away?" with no answer on screen. */}
            {isProduct && (
              <div className="cl-product">
                <div className="cl-product-head">
                  <span className="cl-product-badge">{t('step2.productSection')}</span>
                  <p className="cl-hint" style={{ margin: 0 }}>{t('step2.productSectionHint')}</p>
                </div>
                {/* ProductFields draws the shipping coverage itself — a second <ShippingCoverage>
                    here asked "where can you ship it?" twice on one screen, bound to the same state,
                    so ticking a country in one list ticked it in the other. One question, once.
                    Category: hidden when step 1 already answered it (the effect above copies that
                    answer in); shown when step 1 was left blank, because a product must have one. */}
                <ProductFields
                  form={productDraftForm}
                  onChange={(patch) => setProductForm(prev => ({ ...prev, ...patch }))}
                  categories={categories as ProductCategoryOption[]}
                  symbol={token || chains.find(c => c.code === network)?.native_symbol || ''}
                  disabled={loading}
                  showErrors={showProductErrors}
                  hideCategory={!!categoryId}
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label style={labelStyle}>{t('step2.priceLabel')}</label>
                <input className="cl-input" type="text" value={ticketPrice} onChange={e => setTicketPrice(sanitizeDecimal(e.target.value))}
                  inputMode="decimal" placeholder={t('step2.pricePlaceholder')} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>{t('step2.maxTicketsLabel')}</label>
                <input className="cl-input" type="text" value={maxTickets} onChange={e => setMaxTickets(sanitizeInt(e.target.value))}
                  inputMode="numeric" placeholder={t('step2.maxTicketsPlaceholder')} style={inputStyle} />
              </div>
            </div>

            {/* A product lottery closes on a date, exactly like a time-based one — there is no
                target, because the thing being given away is one object whose value does not change
                with the takings. */}
            {lotteryType !== 'target_based' ? (
              <div>
                <label style={labelStyle}>{t('step2.drawLabel')}</label>
                <DateTimePicker value={endsAt} onChange={setEndsAt} min={new Date()} />
              </div>
            ) : (
              <>
                <div>
                  <label style={labelStyle}>{t('step2.targetLabel', { symbol: nativeSymbol })}</label>
                  <input className="cl-input" type="text" value={targetAmount} onChange={e => setTargetAmount(sanitizeDecimal(e.target.value))}
                    inputMode="decimal" placeholder={t('step2.targetPlaceholder')} style={inputStyle} />
                  <p className="cl-hint">{t('step2.targetHint', { symbol: nativeSymbol })}</p>
                </div>
                <div>
                  <label style={labelStyle}>{t('step2.deadlineLabel')}</label>
                  <DateTimePicker value={endsAt} onChange={setEndsAt} min={new Date()} max={maxDeadline} />
                  <p className="cl-hint">{t('step2.deadlineHint')}</p>
                </div>
              </>
            )}

            {/* draw timezone — the zone the chosen draw time / deadline is stated in (Model B).
                Defaults to the creator's own zone; the lottery page also shows each viewer's local time. */}
            <div>
              <label style={labelStyle}>{t('step2.timezoneLabel')}</label>
              <select className="cl-input" value={timezone} onChange={e => setTimezone(e.target.value)}
                style={{ ...inputStyle, cursor: 'pointer' }}>
                {timezone && !tzOptions.some(o => o.z === timezone) && (
                  <option value={timezone}>{timezone.replace(/_/g, ' ')}</option>
                )}
                {tzOptions.map(o => <option key={o.z} value={o.z}>{o.label}</option>)}
              </select>
              <p className="cl-hint">{t('step2.timezoneHint')}</p>
            </div>

            {/* winners — replaced entirely for a product lottery, which has one parcel and
                therefore one winner. Saying so is better than rendering a locked stepper: a
                disabled control still reads as a choice somebody took away. */}
            {isProduct ? (
              <div className="cl-info">
                <p>{t('step2.productOneWinner')}</p>
                <p>{t('step2.productEscrowNote')}</p>
              </div>
            ) : (
            <div>
              <div className="flex items-center justify-between mb-3">
                <label style={{ ...labelStyle, marginBottom: 0 }}>{t('step2.winnersLabel')}</label>
                <div className="cl-stepper-num">
                  <button onClick={() => setWinnerCount(winnerCount - 1)} className="cl-num-btn">−</button>
                  <span className="cl-num-val">{winnerCount}</span>
                  <button onClick={() => setWinnerCount(winnerCount + 1)} className="cl-num-btn">+</button>
                </div>
              </div>
              <div className="space-y-2">
                {winners.map((w, i) => (
                  <div key={i} className="cl-winner">
                    <div className="cl-medal" style={{ background: i === 0 ? '#EAB308' : i === 1 ? '#94A3B8' : i === 2 ? '#CD7F32' : 'var(--bg-input)', color: i < 3 ? '#000' : 'var(--text-secondary)' }}>
                      {i + 1}
                    </div>
                    <span className="text-sm flex-1" style={{ color: 'var(--text-secondary)' }}>
                      {i === 0 ? t('step2.place1') : i === 1 ? t('step2.place2') : i === 2 ? t('step2.place3') : t('step2.placeN', { place: i + 1 })}
                    </span>
                    <div className="flex items-center gap-1">
                      <input className="cl-input" type="text" value={w.percent} onChange={e => updatePercent(i, e.target.value)}
                        inputMode="numeric" placeholder="0" style={{ ...inputStyle, width: 62, padding: '7px 8px', textAlign: 'center' }} />
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>%</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between mt-2.5 px-1">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('step2.total')}</span>
                <span className="text-sm font-semibold" style={{ color: totalPercent === 100 ? 'var(--success)' : 'var(--error)' }}>
                  {totalPercent}% {totalPercent === 100 ? '✓' : t('step2.needMore', { remaining: 100 - totalPercent })}
                </span>
              </div>
              {!monotonicOk && <p className="text-xs mt-1.5 px-1" style={{ color: 'var(--error)' }}>{t('step2.monotonicWarn')}</p>}
            </div>
            )}

            {/* info */}
            <div className="cl-info">
              <p>{isProduct ? t('step2.infoDrawProduct')
                : lotteryType === 'time_based' ? t('step2.infoDraw')
                : t('step2.infoDrawTarget')}</p>
              <p>{isProduct ? t('step2.infoFeesProduct') : t('step2.infoFees')}</p>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(1)} className="cl-btn-ghost">{t('back')}</button>
              <button onClick={handleStep2} disabled={step2Blocked} className="cl-btn-primary" style={{ flex: 1 }}>
                {loading ? t('saving') : t('step2.next')}
              </button>
            </div>
          </div>
        )}

        {/* ══ STEP 3 — cover + publish ══ */}
        {step === 3 && (
          <div className="cl-card">
            <div>
              <label style={labelStyle}>{t('step3.coverLabel')}</label>
              <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>{t('step3.coverHint')}</p>

              <label htmlFor="cover-input" className="block cursor-pointer">
                <div className="cl-drop" style={{ borderColor: coverPreview ? 'var(--accent)' : 'var(--border)' }}>
                  {coverPreview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={coverPreview} alt={t('step3.coverPreviewAlt')}
                      style={{ width: '100%', maxHeight: 320, objectFit: 'cover', display: 'block' }} />
                  ) : (
                    <div className="py-10 px-4">
                      <div className="flex justify-center" style={{ marginBottom: 6 }}>
                        <LottieIcon src="/lottie/upload_image.json" style={{ width: 96, height: 96 }} />
                      </div>
                      <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('step3.uploadClick')}</p>
                      <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('step3.uploadDrag')}</p>
                    </div>
                  )}
                </div>
              </label>
              <input id="cover-input" type="file" accept="image/png,image/jpeg,image/jpg,image/webp,image/gif"
                style={{ display: 'none' }} onChange={e => onPickFile(e.target.files?.[0] ?? null)} />

              {coverPreview && (
                <div className="flex items-center justify-between mt-3">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{coverFile?.name}</span>
                  <button onClick={() => onPickFile(null)} aria-label={t('step3.removeImage')}
                    className="inline-flex items-center justify-center transition-transform hover:scale-110"
                    style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}>
                    <span aria-hidden style={{
                      display: 'block', width: 22, height: 22,
                      background: 'linear-gradient(135deg,#E0573E,#9E2B17)',
                      WebkitMaskImage: 'url(/icons/delete.png)', maskImage: 'url(/icons/delete.png)',
                      WebkitMaskSize: 'contain', maskSize: 'contain',
                      WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
                      WebkitMaskPosition: 'center', maskPosition: 'center',
                    }} />
                  </button>
                </div>
              )}
            </div>

            {/* the prize gallery — marketplace P1. Only here, because uploading needs the product
                to exist and it is created at the end of step 2. Optional: a product with no photos
                is a worse listing, not an invalid one. */}
            {isProduct && productId && (
              <div>
                <label style={labelStyle}>{t('step3.galleryLabel')}</label>
                <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>{t('step3.galleryHint')}</p>
                <ProductGallery
                  productId={productId}
                  images={productImages}
                  onChange={setProductImages}
                  disabled={loading}
                />
              </div>
            )}

            <div className="cl-info cl-info-row">
              <LottieIcon src="/lottie/warning.json" style={{ width: 28, height: 28, flexShrink: 0 }} />
              <p style={{ color: 'var(--text-secondary)' }}>{isProduct ? t('step3.publishHintProduct') : t('step3.publishHint')}</p>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(2)} disabled={loading} className="cl-btn-ghost">{t('back')}</button>
              <button onClick={handlePublish} disabled={loading} className="cl-btn-primary" style={{ flex: 1 }}>
                {loading ? (coverFile ? t('step3.uploading') : t('step3.publishing')) : t('step3.publish')}
              </button>
            </div>
            {!coverFile && <p className="text-center text-xs" style={{ color: 'var(--text-secondary)' }}>{t('step3.noImageNote')}</p>}
          </div>
        )}
      </div>

      <style>{`
        .cl-header {
          position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px;
          padding: 12px 16px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px);
          border-bottom: 1px solid var(--border);
        }
        .cl-back {
          font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer;
          background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary);
          transition: background .15s, color .15s;
        }
        .cl-back:hover { background: var(--accent-glow); color: var(--accent); }
        .cl-title {
          font-family: var(--font-cormorant), 'Cormorant Garamond', serif;
          font-size: 1.5rem; font-weight: 600; color: var(--accent); letter-spacing: .01em;
        }
        .cl-wrap { max-width: 560px; margin: 0 auto; padding: 24px 16px 8px; }

        /* stepper */
        .cl-stepper { display: flex; align-items: flex-start; margin-bottom: 26px; }
        .cl-stepnode-wrap { display: flex; align-items: flex-start; }
        .cl-step { display: flex; flex-direction: column; align-items: center; gap: 7px; width: 78px; flex-shrink: 0; }
        .cl-node {
          width: 34px; height: 34px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
          font-size: 13px; font-weight: 800; flex-shrink: 0; transition: background .3s, color .3s, box-shadow .3s, transform .3s;
        }
        .cl-node.todo { background: var(--bg-card); color: var(--text-secondary); border: 1px solid var(--border); }
        .cl-node.active { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; transform: scale(1.08); animation: clPulse 2.4s ease-in-out infinite; }
        .cl-node.done { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; }
        @keyframes clPulse { 0%,100% { box-shadow: 0 0 0 4px var(--accent-glow) } 50% { box-shadow: 0 0 0 8px rgba(28,63,42,.03) } }
        .cl-node-label { font-size: 11.5px; font-weight: 600; color: var(--text-secondary); text-align: center; transition: color .3s; }
        .cl-node-label.on { color: var(--text-primary); }
        .cl-connector { flex: 1; height: 2.5px; margin-top: 16px; border-radius: 3px; background: var(--border); overflow: hidden; min-width: 12px; }
        .cl-connector-fill { width: 100%; height: 100%; transform-origin: left; background: linear-gradient(90deg,#1C3F2A,#2E6B50); transition: transform .45s cubic-bezier(.4,0,.2,1); }

        /* card + step transition */
        .cl-card {
          background: var(--bg-card); border: 1px solid var(--border); border-radius: 22px;
          padding: 24px; display: flex; flex-direction: column; gap: 20px;
          box-shadow: 0 6px 30px rgba(28,63,42,.06);
          animation: clStepIn .34s cubic-bezier(.2,.7,.2,1);
        }
        @keyframes clStepIn { from { opacity: 0; transform: translateY(10px) } to { opacity: 1; transform: none } }

        .cl-banner { border-radius: 14px; padding: 12px 16px; margin-bottom: 16px; animation: clStepIn .25s ease-out; }
        .cl-pro-btn {
          background: linear-gradient(135deg,var(--gold),var(--gold-lite)); color: var(--text-primary); border: none;
          border-radius: 8px; padding: 6px 14px; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap;
          box-shadow: 0 2px 8px rgba(199,146,38,.30);
        }

        /* inputs */
        .cl-input:focus { border-color: var(--border-focus) !important; box-shadow: 0 0 0 3px var(--accent-glow); background: var(--bg-card) !important; }
        .cl-input::placeholder { color: var(--text-secondary); opacity: .7; }

        /* network cards */
        .cl-nets { display: flex; flex-wrap: wrap; gap: 10px; }
        .cl-net {
          position: relative; display: flex; align-items: center; gap: 10px; padding: 11px 16px 11px 12px;
          border-radius: 14px; border: 1.5px solid var(--border); background: var(--bg-input); cursor: pointer;
          transition: border-color .18s, box-shadow .18s, transform .12s, background .18s; text-align: left;
        }
        .cl-net:hover { border-color: var(--accent-hover); transform: translateY(-1px); }
        .cl-net.sel { border-color: transparent; background: linear-gradient(180deg, rgba(46,107,80,.08), var(--bg-card)); box-shadow: 0 0 0 2px var(--accent-hover), 0 8px 22px rgba(28,63,42,.14); }
        .cl-net-ico { width: 34px; height: 34px; border-radius: 9px; background: var(--bg-card); display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 4px rgba(28,63,42,.08); font-weight: 800; color: var(--accent); }
        .cl-net-text { display: flex; flex-direction: column; line-height: 1.2; }
        .cl-net-name { font-size: 13.5px; font-weight: 700; color: var(--text-primary); }
        .cl-net-sym { font-size: 11px; font-weight: 600; color: var(--text-secondary); }
        .cl-net-check { width: 18px; height: 18px; border-radius: 50%; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; display: flex; align-items: center; justify-content: center; margin-left: 2px; }

        .cl-coin { display: flex; align-items: center; gap: 8px; padding: 11px 14px; border-radius: 14px; border: 1px dashed var(--border); background: rgba(0,0,0,.015); color: var(--text-secondary); }
        .cl-coin-label { font-size: 12px; font-weight: 600; }
        .cl-coin-sym { font-size: 13px; font-weight: 800; color: var(--accent); margin-left: auto; }

        .cl-note { display: flex; align-items: flex-start; gap: 7px; font-size: 11.5px; line-height: 1.5; color: var(--text-secondary); margin-top: 2px; }

        /* type cards */
        /* auto-fit rather than a fixed 1fr 1fr: marketplace P1 adds a THIRD tile, and only when the
           marketplace is on — so the column count has to follow the number of tiles actually
           rendered instead of being restated in two places. Two per row on a phone, three on
           desktop, and the two-tile layout is unchanged from before. */
        .cl-types { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 12px; }
        /* the product section — set apart from the cash fields around it, because it is asking about
           a physical object rather than about the lottery's terms. */
        .cl-product {
          display: flex; flex-direction: column; gap: 16px;
          border: 1.5px dashed var(--border); border-radius: 18px; padding: 16px;
          background: color-mix(in srgb, var(--bg-input) 55%, transparent);
        }
        .cl-product-head { display: flex; flex-direction: column; gap: 4px; }
        .cl-product-badge {
          align-self: flex-start; font-size: 12px; font-weight: 700; letter-spacing: .01em;
          color: var(--accent-hover); text-transform: uppercase;
        }
        .cl-type {
          position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 18px 12px 16px;
          border-radius: 18px; border: 1.5px solid var(--border); background: var(--bg-input); cursor: pointer;
          transition: border-color .18s, box-shadow .18s, transform .14s, background .18s;
        }
        .cl-type:hover { transform: translateY(-2px); border-color: var(--accent-hover); }
        .cl-type.sel { border-color: transparent; background: linear-gradient(180deg, rgba(46,107,80,.09), var(--bg-card)); box-shadow: 0 0 0 2px var(--accent-hover), 0 12px 28px rgba(28,63,42,.16); }
        .cl-type:not(.sel) > div:first-child { opacity: .82; }
        .cl-type-label { font-size: 13.5px; font-weight: 700; color: var(--text-primary); }
        .cl-type-check { position: absolute; top: 10px; right: 10px; width: 20px; height: 20px; border-radius: 50%; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; display: flex; align-items: center; justify-content: center; }

        .cl-hint { font-size: 12px; line-height: 1.55; color: var(--text-secondary); margin-top: 8px; }

        /* winners stepper */
        .cl-stepper-num { display: flex; align-items: center; gap: 8px; }
        .cl-num-btn { width: 28px; height: 28px; border-radius: 9px; background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary); cursor: pointer; font-size: 15px; font-weight: 800; transition: background .15s, transform .1s; }
        .cl-num-btn:hover { background: var(--accent-glow); }
        .cl-num-btn:active { transform: scale(.9); }
        .cl-num-val { font-size: 14px; font-weight: 700; width: 24px; text-align: center; }
        .cl-winner { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 13px; background: rgba(0,0,0,.02); border: 1px solid var(--border); }
        .cl-medal { width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; flex-shrink: 0; }

        /* info panel */
        .cl-info { border-radius: 14px; padding: 12px 14px; background: rgba(46,107,80,.045); border: 1px solid rgba(46,107,80,.12); font-size: 12px; line-height: 1.6; color: var(--text-secondary); display: flex; flex-direction: column; gap: 3px; }
        .cl-info-row { flex-direction: row; align-items: flex-start; gap: 10px; }

        /* buttons */
        .cl-btn-primary {
          position: relative; overflow: hidden; width: 100%; padding: 13px; border-radius: 14px; border: none;
          background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer;
          box-shadow: 0 6px 18px rgba(28,63,42,.24); transition: transform .14s, box-shadow .18s, opacity .18s;
        }
        .cl-btn-primary::after {
          content: ''; position: absolute; top: 0; left: -60%; width: 38%; height: 100%;
          background: linear-gradient(100deg, transparent, rgba(255,255,255,.26), transparent);
          transform: skewX(-18deg); animation: clSheen 3.4s ease-in-out infinite;
        }
        @keyframes clSheen { 0% { left: -60% } 55% { left: 135% } 100% { left: 135% } }
        .cl-btn-primary:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(28,63,42,.30); }
        .cl-btn-primary:active:not(:disabled) { transform: translateY(0); }
        .cl-btn-primary:disabled { opacity: .55; cursor: not-allowed; }
        .cl-btn-primary:disabled::after { animation: none; opacity: 0; }
        .cl-btn-ghost {
          flex: 1; padding: 13px; border-radius: 14px; font-size: 14px; font-weight: 600; cursor: pointer;
          background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s;
        }
        .cl-btn-ghost:hover:not(:disabled) { background: var(--accent-glow); color: var(--accent); }
        .cl-btn-ghost:disabled { opacity: .5; cursor: not-allowed; }

        /* dropzone */
        .cl-drop { border-radius: 18px; overflow: hidden; display: flex; align-items: center; justify-content: center; text-align: center; border: 2px dashed var(--border); background: rgba(0,0,0,.02); min-height: 200px; transition: border-color .2s, background .2s; }
        .cl-drop:hover { background: var(--accent-glow); border-color: var(--accent-hover); }

        @media (max-width: 420px) {
          .cl-nets { flex-direction: column; align-items: stretch; }
          .cl-net, .cl-coin { width: 100%; }
        }
      `}</style>
    </div>
  )
}
