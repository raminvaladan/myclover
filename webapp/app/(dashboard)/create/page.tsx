'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import DateTimePicker from './DateTimePicker'
import LottieIcon from '@/components/LottieIcon'

interface Category { id: string; name: string; slug: string; icon: string }
interface WinnerConfig { place: number; percent: number }

export default function CreateLotteryPage() {
  const router = useRouter()
  const [step, setStep] = useState(1)
  const [categories, setCategories] = useState<Category[]>([])
  const [lotteryId, setLotteryId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [ticketPrice, setTicketPrice] = useState('')
  const [maxTickets, setMaxTickets] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [winners, setWinners] = useState<WinnerConfig[]>([{ place: 1, percent: 100 }])
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState('')

  const winnerCount = winners.length
  const totalPercent = winners.reduce((s, w) => s + (Number(w.percent) || 0), 0)
  const isProLimit = error.includes('/pro')

  const setWinnerCount = (n: number) => {
    const count = Math.max(1, Math.min(50, n))
    setWinners(prev => {
      const next: WinnerConfig[] = []
      for (let i = 0; i < count; i++) next.push({ place: i + 1, percent: prev[i]?.percent ?? 0 })
      return next
    })
  }

  const updatePercent = (index: number, val: string) => {
    setWinners(prev => prev.map((w, i) => i === index ? { ...w, percent: Number(val) || 0 } : w))
  }

  useEffect(() => {
    const supabase = createClient()
    supabase.from('lottery_categories').select('id,name,slug,icon').eq('is_active', true).order('name')
      .then(({ data }) => { if (data) setCategories(data) })
  }, [])

  const apiCall = async (method: string, url: string, body?: object) => {
    const proxyUrl = url.replace('/lottery/', '/api/lottery/')
    const res = await fetch(proxyUrl, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || 'Request failed')
    return data
  }

  const handleStep1 = async () => {
    if (!title.trim()) { setError('Title is required'); return }
    setError(''); setLoading(true)
    try {
      // Everyone can host — promote to creator before the first lottery.
      // Backend is idempotent (no-op if already a creator/admin).
      await apiCall('POST', '/lottery/upgrade-to-creator', {})

      const data = await apiCall('POST', '/lottery/creator/step1', {
        title: title.trim(),
        description: description.trim() || undefined,
        category_id: categoryId || undefined,
      })
      setLotteryId(data.id)
      setStep(2)
    } catch (e: unknown) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  // Step 2: save config, then move to the image step
  const handleStep2 = async () => {
    if (!ticketPrice || Number(ticketPrice) <= 0) { setError('Enter a valid ticket price'); return }
    if (!endsAt) { setError('End date is required'); return }
    if (totalPercent !== 100) { setError(`Percentages must sum to 100 (currently ${totalPercent}%)`); return }

    setError(''); setLoading(true)
    try {
      const winnersConfig = winners.map((w, i) => ({
        place: i + 1,
        percent: Math.round(Number(w.percent) || 0),
      }))

      const body: Record<string, unknown> = {
        ticket_price: Math.round(Number(ticketPrice) * 1_000_000),
        winner_count: winnerCount,
        winners_config: winnersConfig,
        ends_at: new Date(endsAt).toISOString(),
      }
      if (maxTickets) body.max_tickets = Number(maxTickets)

      await apiCall('PATCH', `/lottery/creator/${lotteryId}/step2`, body)
      setStep(3)
    } catch (e: unknown) { setError((e as Error).message) }
    finally { setLoading(false) }
  }

  const onPickFile = (file: File | null) => {
    setError('')
    if (!file) { setCoverFile(null); setCoverPreview(''); return }
    if (!file.type.startsWith('image/')) { setError('Please choose an image file'); return }
    if (file.size > 5 * 1024 * 1024) { setError('Image must be under 5 MB'); return }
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
        if (!res.ok) throw new Error(`Upload failed: ${data.error || res.statusText}`)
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

  // number fields must reject letters/exponent/sign characters
  const blockNonNumeric = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (['e', 'E', '+', '-'].includes(e.key)) e.preventDefault()
  }

  return (
    <div className="min-h-screen pb-8" style={{ background: 'var(--bg-primary)' }}>
      <div className="sticky top-0 z-10 px-4 py-3 flex items-center gap-3"
        style={{ background: 'rgba(248,250,252,0.9)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => router.back()} className="text-sm px-3 py-1.5 rounded-lg"
          style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
          ← Back
        </button>
        <h1 className="font-semibold">Create Lottery</h1>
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
                {s === 1 ? 'Basic Info' : s === 2 ? 'Configure' : 'Cover Image'}
              </span>
              {s < 3 && <div className="flex-1 h-px" style={{ background: s < step ? 'var(--accent)' : 'var(--border)' }} />}
            </div>
          ))}
        </div>

        {/* ── Error / Pro limit banner ── */}
        {error && (
          <div className="rounded-xl px-4 py-3 mb-4"
            style={{
              background: isProLimit ? 'rgba(245,158,11,0.08)' : 'rgba(239,68,68,0.1)',
              border: `1px solid ${isProLimit ? 'rgba(245,158,11,0.35)' : 'rgba(239,68,68,0.3)'}`,
            }}>
            {isProLimit ? (
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <p className="text-sm" style={{ color: '#f59e0b' }}>
                  ⚠️ You&apos;ve reached the 5 lottery limit for this month.
                </p>
                <button
                  onClick={() => router.push('/pro')}
                  style={{
                    background: 'linear-gradient(135deg,#d97706,#f59e0b)',
                    color: '#000', border: 'none', borderRadius: 8,
                    padding: '6px 14px', fontSize: 12, fontWeight: 700,
                    cursor: 'pointer', whiteSpace: 'nowrap',
                  }}>
                  ⭐ Get Pro →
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
              <label style={labelStyle}>Lottery Title *</label>
              <input value={title} onChange={e => setTitle(e.target.value)}
                placeholder="e.g. Win 100 USDT!" style={inputStyle} />
            </div>
            <div>
              <label style={labelStyle}>Description</label>
              <textarea value={description} onChange={e => setDescription(e.target.value)}
                placeholder="Describe your lottery..." rows={3}
                style={{ ...inputStyle, resize: 'none' } as React.CSSProperties} />
            </div>
            <div>
              <label style={labelStyle}>Category</label>
              <select value={categoryId} onChange={e => setCategoryId(e.target.value)}
                style={{ ...inputStyle, cursor: 'pointer' }}>
                <option value="">Select category...</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
              </select>
            </div>
            <button onClick={handleStep1} disabled={loading} className="w-full py-3 rounded-xl text-sm font-semibold"
              style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1 }}>
              {loading ? 'Saving...' : 'Next: Configure →'}
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label style={labelStyle}>Ticket Price (USDT) *</label>
                <input type="number" value={ticketPrice} onChange={e => setTicketPrice(e.target.value)}
                  onKeyDown={blockNonNumeric} inputMode="decimal"
                  placeholder="e.g. 10" min="0.000001" step="0.1" style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>Max Tickets (optional)</label>
                <input type="number" value={maxTickets} onChange={e => setMaxTickets(e.target.value)}
                  onKeyDown={blockNonNumeric} inputMode="numeric"
                  placeholder="Unlimited" min="1" style={inputStyle} />
              </div>
            </div>

            <div>
              <label style={labelStyle}>Draw Date & Time *</label>
              <DateTimePicker value={endsAt} onChange={setEndsAt} min={new Date()} />
            </div>

            <div>
              <div className="flex items-center justify-between mb-3">
                <label style={{ ...labelStyle, marginBottom: 0 }}>Number of Winners</label>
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
                      {i === 0 ? '1st Place' : i === 1 ? '2nd Place' : i === 2 ? '3rd Place' : `${i + 1}th Place`}
                    </span>
                    <div className="flex items-center gap-1">
                      <input type="number" value={w.percent} onChange={e => updatePercent(i, e.target.value)}
                        onKeyDown={blockNonNumeric} inputMode="numeric"
                        min="1" max="100" className="text-center"
                        style={{ ...inputStyle, width: 64, padding: '6px 8px' }} />
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>%</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between mt-2 px-1">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>Total</span>
                <span className="text-sm font-semibold"
                  style={{ color: totalPercent === 100 ? 'var(--success)' : 'var(--error)' }}>
                  {totalPercent}% {totalPercent === 100 ? '✓' : `(need ${100 - totalPercent}% more)`}
                </span>
              </div>
            </div>

            <div className="rounded-xl p-3 text-xs space-y-1"
              style={{ background: 'rgba(46, 107, 80,0.04)', border: '1px solid rgba(46, 107, 80,0.1)' }}>
              <p style={{ color: 'var(--text-secondary)' }}>⏱ Draw happens automatically at the scheduled date & time</p>
              <p style={{ color: 'var(--text-secondary)' }}>💎 Platform fee: 10% · Creator fee: 10% · Prize pool: 80%</p>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(1)} className="flex-1 py-3 rounded-xl text-sm font-medium"
                style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                ← Back
              </button>
              <button onClick={handleStep2} disabled={loading || totalPercent !== 100}
                className="flex-1 py-3 rounded-xl text-sm font-semibold"
                style={{
                  background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff',
                  cursor: (loading || totalPercent !== 100) ? 'not-allowed' : 'pointer',
                  opacity: (loading || totalPercent !== 100) ? 0.6 : 1,
                }}>
                {loading ? 'Saving...' : 'Next: Cover Image →'}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="rounded-2xl p-6 space-y-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div>
              <label style={labelStyle}>Cover Image (optional)</label>
              <p className="text-xs mb-3" style={{ color: 'var(--text-secondary)' }}>
                Add a picture for your lottery. PNG, JPG, WEBP or GIF · up to 5 MB.
              </p>

              <label htmlFor="cover-input" className="block cursor-pointer">
                <div className="rounded-2xl overflow-hidden flex items-center justify-center text-center"
                  style={{
                    border: `2px dashed ${coverPreview ? 'var(--accent)' : 'var(--border)'}`,
                    background: 'rgba(0,0,0,0.02)', minHeight: 200, position: 'relative',
                  }}>
                  {coverPreview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={coverPreview} alt="Cover preview"
                      style={{ width: '100%', maxHeight: 320, objectFit: 'cover', display: 'block' }} />
                  ) : (
                    <div className="py-10 px-4">
                      <div className="flex justify-center" style={{ marginBottom: 6 }}>
                        <LottieIcon src="/lottie/upload_image.json" style={{ width: 96, height: 96 }} />
                      </div>
                      <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Click to upload an image</p>
                      <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>or drag &amp; drop</p>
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
                  <button onClick={() => onPickFile(null)} aria-label="Remove image"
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
                  Publishing creates the lottery wallet and makes it live. You can skip the image and add it later.
                </p>
              </div>
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep(2)} disabled={loading} className="flex-1 py-3 rounded-xl text-sm font-medium"
                style={{ background: 'rgba(0,0,0,0.03)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: loading ? 'not-allowed' : 'pointer' }}>
                ← Back
              </button>
              <button onClick={handlePublish} disabled={loading}
                className="flex-1 py-3 rounded-xl text-sm font-semibold"
                style={{
                  background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff',
                  cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.6 : 1,
                }}>
                {loading ? (coverFile ? '⏳ Uploading…' : '⏳ Publishing…') : 'Publish Lottery'}
              </button>
            </div>
            {!coverFile && (
              <p className="text-center text-xs" style={{ color: 'var(--text-secondary)' }}>
                No image selected — it will publish without a cover.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
