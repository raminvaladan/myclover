'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import {
  type Chain, type Token, CHAIN_COLUMNS, TOKEN_COLUMNS,
  creatorChainOptions, settlementTokens,
} from '@/lib/chains'
import DateTimePicker from './DateTimePicker'
import LottieIcon from '@/components/LottieIcon'

interface Category { id: string; name: string; slug: string; icon: string }
interface WinnerConfig { place: number; percent: string }

export default function CreateLotteryPage() {
  const router = useRouter()
  const t = useTranslations('createLottery')
  const [step, setStep] = useState(1)
  const [categories, setCategories] = useState<Category[]>([])
  const [lotteryId, setLotteryId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [chains, setChains] = useState<Chain[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  const [activeNet, setActiveNet] = useState<string | null>(null)
  const [network, setNetwork] = useState('')
  const [token, setToken] = useState('')
  const [lotteryType, setLotteryType] = useState<'time_based' | 'target_based'>('time_based')
  const [ticketPrice, setTicketPrice] = useState('')
  const [maxTickets, setMaxTickets] = useState('')
  const [targetAmount, setTargetAmount] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [winners, setWinners] = useState<WinnerConfig[]>([{ place: 1, percent: '100' }])
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState('')

  const winnerCount = winners.length
  const totalPercent = winners.reduce((s, w) => s + (Number(w.percent) || 0), 0)
  const isProLimit = error.includes('/pro')
  // Prize % must not increase down the ranks: place 1 ≥ place 2 ≥ … (mirrors the backend guard).
  const monotonicOk = winners.every((w, i) => i === 0 || (Number(w.percent) || 0) <= (Number(winners[i - 1].percent) || 0))
  // Native settlement symbol of the chosen chain — a target is set in this coin.
  const nativeSymbol = token || chains.find(c => c.code === network)?.native_symbol || 'TRX'
  // A target-based deadline is a refund fallback, capped at 1 year out.
  const maxDeadline = new Date(); maxDeadline.setFullYear(maxDeadline.getFullYear() + 1)

  const setWinnerCount = (n: number) => {
    const count = Math.max(1, Math.min(50, n))
    setWinners(prev => {
      const next: WinnerConfig[] = []
      for (let i = 0; i < count; i++) next.push({ place: i + 1, percent: prev[i]?.percent ?? '' })
      return next
    })
  }

  const updatePercent = (index: number, val: string) => {
    // Keep the raw typed string (digits only) so the field can be empty/edited
    // freely instead of snapping back to 0 or fighting the controlled number value.
    const digits = val.replace(/\D/g, '')
    setWinners(prev => prev.map((w, i) => i === index ? { ...w, percent: digits } : w))
  }

  useEffect(() => {
    const supabase = createClient()
    supabase.from('lottery_categories').select('id,name,slug,icon').eq('is_active', true).order('name')
      .then(({ data }) => { if (data) setCategories(data) })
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
  }, [])

  // Collapse chains into one selectable "brand" per family; default to the first servable one.
  const chainOptions = creatorChainOptions(chains, activeNet)
  const tokenOptions = settlementTokens(tokens, network)
  useEffect(() => {
    if (network) return
    const firstSelectable = chainOptions.find(o => o.selectable)
    if (firstSelectable) setNetwork(firstSelectable.code)
  }, [chainOptions, network])
  useEffect(() => {
    // Keep the token valid for the chosen network; prefer USDT, else the first stablecoin.
    if (!network) return
    if (tokenOptions.length && !tokenOptions.some(t => t.symbol === token)) {
      setToken(tokenOptions[0].symbol)
    }
  }, [network, tokenOptions, token])

  const apiCall = async (method: string, url: string, body?: object) => {
    const proxyUrl = url.replace('/lottery/', '/api/lottery/')
    const res = await fetch(proxyUrl, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || t('errors.requestFailed'))
    return data
  }

  const handleStep1 = async () => {
    if (!title.trim()) { setError(t('errors.titleRequired')); return }
    setError(''); setLoading(true)
    try {
      // Everyone can host — promote to creator before the first lottery.
      // Backend is idempotent (no-op if already a creator/admin).
      await apiCall('POST', '/lottery/upgrade-to-creator', {})

      const data = await apiCall('POST', '/lottery/creator/step1', {
        title: title.trim(),
        description: description.trim() || undefined,
        category_id: categoryId || undefined,
        network: network || undefined,
        token: token || undefined,
      })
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
    if (totalPercent !== 100) { setError(t('errors.percentSum', { total: totalPercent })); return }
    if (!monotonicOk) { setError(t('errors.percentMonotonic')); return }

    setError(''); setLoading(true)
    try {
      const winnersConfig = winners.map((w, i) => ({
        place: i + 1,
        percent: Math.round(Number(w.percent) || 0),
      }))

      const body: Record<string, unknown> = {
        type: lotteryType,
        ticket_price: Math.round(Number(ticketPrice) * 1_000_000),
        winner_count: winnerCount,
        winners_config: winnersConfig,
        ends_at: new Date(endsAt).toISOString(),
      }
      if (maxTickets) body.max_tickets = Number(maxTickets)
      // Target is set in the chain's native coin; store it in smallest units (6dp on TRON), like ticket_price.
      if (lotteryType === 'target_based') body.target_amount = Math.round(Number(targetAmount) * 1_000_000)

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

  const inputStyle = {
    background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)',
    borderRadius: 10, padding: '10px 14px', width: '100%', outline: 'none', fontSize: 14,
  }
  const labelStyle = { display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }

  // Numeric fields are plain text inputs (NOT type="number") so the mouse wheel / spinner can't silently
  // change a focused value while the user scrolls the form. Sanitize on input instead.
  const sanitizeInt = (v: string) => v.replace(/\D/g, '')
  const sanitizeDecimal = (v: string) => {
    const cleaned = v.replace(/[^\d.]/g, '')
    const parts = cleaned.split('.')
    return parts.length > 2 ? parts[0] + '.' + parts.slice(1).join('') : cleaned
  }

  return (
    <div className="min-h-screen pb-8" style={{ background: 'var(--bg-primary)' }}>
      <div className="sticky top-0 z-10 px-4 py-3 flex items-center gap-3"
        style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => router.back()} className="text-sm px-3 py-1.5 rounded-lg"
          style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          {t('back')}
        </button>
        <h1 className="font-semibold">{t('title')}</h1>
      </div>

      <div className="max-w-lg mx-auto px-4 pt-6 pb-2">

        {/* Steps indicator */}
        <div className="flex items-center gap-2 mb-6">
          {[1, 2, 3].map(s => (
            <div key={s} className="flex items-center gap-2 flex-1">
              <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
                style={{
                  background: s <= step ? 'linear-gradient(135deg,#1C3F2A,#2E6B50)' : 'var(--bg-card)',
                  color: s <= step ? '#fff' : 'var(--text-secondary)',
                  border: s <= step ? 'none' : '1px solid var(--border)',
                }}>
                {s < step ? '✓' : s}
              </div>
              <span className="text-xs" style={{ color: s <= step ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                {s === 1 ? t('steps.basicInfo') : s === 2 ? t('steps.configure') : t('steps.coverImage')}
              </span>
              {s < 3 && <div className="flex-1 h-px" style={{ background: s < step ? 'var(--accent)' : 'var(--border)' }} />}
            </div>
          ))}
        </div>

        {/* ── Error / Pro limit banner ── */}
        {error && (
          <div className="rounded-xl px-4 py-3 mb-4"
            style={{
              background: isProLimit ? 'rgba(199,146,38,0.08)' : 'rgba(192,73,47,0.08)',
              border: `1px solid ${isProLimit ? 'rgba(199,146,38,0.32)' : 'rgba(192,73,47,0.28)'}`,
            }}>
            {isProLimit ? (
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <p className="text-sm" style={{ color: 'var(--accent)' }}>
                  {t('proLimit.reached')}
                </p>
                <button
                  onClick={() => router.push('/pro')}
                  style={{
                    background: 'linear-gradient(135deg,var(--gold),var(--gold-lite))',
                    color: 'var(--text-primary)', border: 'none', borderRadius: 8,
                    padding: '6px 14px', fontSize: 12, fontWeight: 700,
                    cursor: 'pointer', whiteSpace: 'nowrap',
                    boxShadow: '0 2px 8px rgba(199,146,38,0.30)',
                  }}>
                  {t('proLimit.getPro')}
                </button>
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--error)' }}>{error}</p>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div>
              <label style={labelStyle}>{t('step1.titleLabel')}</label>
              <input value={title} onChange={e => setTitle(e.target.value)}
                placeholder={t('step1.titlePlaceholder')} style={inputStyle} />
            </div>
            <div>
              <label style={labelStyle}>{t('step1.descLabel')}</label>
              <textarea value={description} onChange={e => setDescription(e.target.value)}
                placeholder={t('step1.descPlaceholder')} rows={3}
                style={{ ...inputStyle, resize: 'none' } as React.CSSProperties} />
            </div>
            <div>
              <label style={labelStyle}>{t('step1.categoryLabel')}</label>
              <select value={categoryId} onChange={e => setCategoryId(e.target.value)}
                style={{ ...inputStyle, cursor: 'pointer' }}>
                <option value="">{t('step1.categoryPlaceholder')}</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
              </select>
            </div>

            {/* ── Settlement chain + token (registry-driven; one option per chain "brand") ── */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label style={labelStyle}>{t('step1.networkLabel')}</label>
                <select value={network} onChange={e => setNetwork(e.target.value)}
                  style={{ ...inputStyle, cursor: 'pointer' }}>
                  {/* Only the networks the admin has activated — dormant chains aren't offered. */}
                  {chainOptions.filter(o => o.selectable).map(o => (
                    <option key={o.code} value={o.code}>
                      {o.displayName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={labelStyle}>{t('step1.tokenLabel')}</label>
                {/* Native-coin-only: the settlement coin is the selected chain's native coin (no choice). */}
                <div style={{ ...inputStyle, cursor: 'default', display: 'flex', alignItems: 'center', opacity: 0.85 }}>
                  {token || chains.find(c => c.code === network)?.native_symbol || '—'}
                </div>
              </div>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)', marginTop: -8 }}>
              {t('step1.chainLockedNote')}
            </p>

            <button onClick={handleStep1} disabled={loading} className="w-full py-3 rounded-xl text-sm font-semibold"
              style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1 }}>
              {loading ? t('saving') : t('step1.next')}
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            {/* Lottery type: time-based (draws at a date) vs target-based (draws when a funding target is hit) */}
            <div>
              <label style={labelStyle}>{t('step2.typeLabel')}</label>
              <div className="grid grid-cols-2 gap-2">
                {(['time_based', 'target_based'] as const).map(ty => (
                  <button key={ty} type="button" onClick={() => setLotteryType(ty)}
                    className="py-2.5 px-3 rounded-xl text-sm font-semibold transition-all"
                    style={{
                      background: lotteryType === ty ? 'linear-gradient(135deg,#1C3F2A,#2E6B50)' : 'var(--bg-input)',
                      color: lotteryType === ty ? '#fff' : 'var(--text-secondary)',
                      border: `1px solid ${lotteryType === ty ? 'transparent' : 'var(--border)'}`,
                      cursor: 'pointer',
                    }}>
                    {ty === 'time_based' ? t('step2.typeTime') : t('step2.typeTarget')}
                  </button>
                ))}
              </div>
              <p className="text-xs mt-2" style={{ color: 'var(--text-secondary)' }}>
                {lotteryType === 'time_based' ? t('step2.typeTimeHint') : t('step2.typeTargetHint')}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label style={labelStyle}>{t('step2.priceLabel')}</label>
                <input type="text" value={ticketPrice} onChange={e => setTicketPrice(sanitizeDecimal(e.target.value))}
                  inputMode="decimal" placeholder={t('step2.pricePlaceholder')} style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>{t('step2.maxTicketsLabel')}</label>
                <input type="text" value={maxTickets} onChange={e => setMaxTickets(sanitizeInt(e.target.value))}
                  inputMode="numeric" placeholder={t('step2.maxTicketsPlaceholder')} style={inputStyle} />
              </div>
            </div>

            {lotteryType === 'time_based' ? (
              <div>
                <label style={labelStyle}>{t('step2.drawLabel')}</label>
                <DateTimePicker value={endsAt} onChange={setEndsAt} min={new Date()} />
              </div>
            ) : (
              <>
                <div>
                  <label style={labelStyle}>{t('step2.targetLabel', { symbol: nativeSymbol })}</label>
                  <input type="text" value={targetAmount} onChange={e => setTargetAmount(sanitizeDecimal(e.target.value))}
                    inputMode="decimal" placeholder={t('step2.targetPlaceholder')} style={inputStyle} />
                  <p className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('step2.targetHint', { symbol: nativeSymbol })}
                  </p>
                </div>
                <div>
                  <label style={labelStyle}>{t('step2.deadlineLabel')}</label>
                  <DateTimePicker value={endsAt} onChange={setEndsAt} min={new Date()} max={maxDeadline} />
                  <p className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('step2.deadlineHint')}
                  </p>
                </div>
              </>
            )}

            <div>
              <div className="flex items-center justify-between mb-3">
                <label style={{ ...labelStyle, marginBottom: 0 }}>{t('step2.winnersLabel')}</label>
                <div className="flex items-center gap-2">
                  <button onClick={() => setWinnerCount(winnerCount - 1)} className="w-7 h-7 rounded-lg text-sm font-bold"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>−</button>
                  <span className="text-sm font-semibold w-6 text-center">{winnerCount}</span>
                  <button onClick={() => setWinnerCount(winnerCount + 1)} className="w-7 h-7 rounded-lg text-sm font-bold"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>+</button>
                </div>
              </div>
              <div className="space-y-2">
                {winners.map((w, i) => (
                  <div key={i} className="flex items-center gap-3 p-3 rounded-xl"
                    style={{ background: 'rgba(0,0,0,0.02)', border: '1px solid var(--border)' }}>
                    <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
                      style={{ background: i === 0 ? '#EAB308' : i === 1 ? '#94A3B8' : '#CD7F32', color: '#000' }}>
                      {i + 1}
                    </div>
                    <span className="text-sm flex-1" style={{ color: 'var(--text-secondary)' }}>
                      {i === 0 ? t('step2.place1') : i === 1 ? t('step2.place2') : i === 2 ? t('step2.place3') : t('step2.placeN', { place: i + 1 })}
                    </span>
                    <div className="flex items-center gap-1">
                      <input type="text" value={w.percent} onChange={e => updatePercent(i, e.target.value)}
                        inputMode="numeric" placeholder="0" className="text-center"
                        style={{ ...inputStyle, width: 64, padding: '6px 8px' }} />
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>%</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between mt-2 px-1">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('step2.total')}</span>
                <span className="text-sm font-semibold"
                  style={{ color: totalPercent === 100 ? 'var(--success)' : 'var(--error)' }}>
                  {totalPercent}% {totalPercent === 100 ? '✓' : t('step2.needMore', { remaining: 100 - totalPercent })}
                </span>
              </div>
              {!monotonicOk && (
                <p className="text-xs mt-1.5 px-1" style={{ color: 'var(--error)' }}>
                  {t('step2.monotonicWarn')}
                </p>
              )}
            </div>

            <div className="rounded-xl p-3 text-xs space-y-1"
              style={{ background: 'rgba(46, 107, 80,0.04)', border: '1px solid rgba(46, 107, 80,0.1)' }}>
              <p style={{ color: 'var(--text-secondary)' }}>{lotteryType === 'time_based' ? t('step2.infoDraw') : t('step2.infoDrawTarget')}</p>
              <p style={{ color: 'var(--text-secondary)' }}>{t('step2.infoFees')}</p>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(1)} className="flex-1 py-3 rounded-xl text-sm font-medium"
                style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                {t('back')}
              </button>
              <button onClick={handleStep2} disabled={loading || totalPercent !== 100 || !monotonicOk}
                className="flex-1 py-3 rounded-xl text-sm font-semibold"
                style={{
                  background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff',
                  cursor: (loading || totalPercent !== 100 || !monotonicOk) ? 'not-allowed' : 'pointer',
                  opacity: (loading || totalPercent !== 100 || !monotonicOk) ? 0.6 : 1,
                }}>
                {loading ? t('saving') : t('step2.next')}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div>
              <label style={labelStyle}>{t('step3.coverLabel')}</label>
              <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>
                {t('step3.coverHint')}
              </p>

              <label htmlFor="cover-input" className="block cursor-pointer">
                <div className="rounded-2xl overflow-hidden flex items-center justify-center text-center"
                  style={{
                    border: `2px dashed ${coverPreview ? 'var(--accent)' : 'var(--border)'}`,
                    background: 'rgba(0,0,0,0.02)', minHeight: 200, position: 'relative',
                  }}>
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
                style={{ display: 'none' }}
                onChange={e => onPickFile(e.target.files?.[0] ?? null)} />

              {coverPreview && (
                <div className="flex items-center justify-between mt-3">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {coverFile?.name}
                  </span>
                  <button onClick={() => onPickFile(null)} aria-label={t('step3.removeImage')}
                    className="inline-flex items-center justify-center transition-transform hover:scale-110"
                    style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}>
                    {/* the delete glyph itself takes a red gradient (logo-black-style alpha mask) */}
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

            <div className="rounded-xl p-3 text-xs"
              style={{ background: 'rgba(46, 107, 80,0.04)', border: '1px solid rgba(46, 107, 80,0.1)' }}>
              <div className="flex items-start gap-2">
                <LottieIcon src="/lottie/warning.json" style={{ width: 28, height: 28, flexShrink: 0 }} />
                <p style={{ color: 'var(--text-secondary)' }}>
                  {t('step3.publishHint')}
                </p>
              </div>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(2)} disabled={loading} className="flex-1 py-3 rounded-xl text-sm font-medium"
                style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: loading ? 'not-allowed' : 'pointer' }}>
                {t('back')}
              </button>
              <button onClick={handlePublish} disabled={loading}
                className="flex-1 py-3 rounded-xl text-sm font-semibold"
                style={{
                  background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff',
                  cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.6 : 1,
                }}>
                {loading ? (coverFile ? t('step3.uploading') : t('step3.publishing')) : t('step3.publish')}
              </button>
            </div>
            {!coverFile && (
              <p className="text-center text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t('step3.noImageNote')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
