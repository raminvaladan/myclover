'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  MAX_PRODUCT_IMAGES, MAX_PRODUCT_IMAGE_BYTES, PRODUCT_IMAGE_MIME, type ProductImage,
} from '@/lib/marketplace/products'
import { labelStyle, hintStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — the product gallery editor (marketplace M2): add, order, remove.
 *
 * ── Order is moved by buttons, not by dragging ──────────────────────────────────────────────────
 * A drag handle is the obvious control and the wrong one here. This surface is destined for the
 * create wizard, which people fill in on a phone, and a drag inside a vertically scrolling form
 * fights the scroll gesture — the same collision the backgammon table spent a phase on. Explicit
 * ◀ ▶ buttons also work from a keyboard and announce themselves to a screen reader, which a drag
 * never does without a parallel implementation.
 *
 * ── The server is the source of truth for order ─────────────────────────────────────────────────
 * Every mutation here sends the whole new order and RE-RENDERS FROM WHAT CAME BACK, rather than
 * reordering the local array and assuming the server agreed. `product_images_reorder()` refuses a
 * partial or foreign list, so "the request succeeded" and "the gallery now looks like this" are two
 * different facts and only one of them is worth showing.
 */
export default function ProductGallery({
  productId, images, onChange, disabled,
}: {
  productId: string
  images: ProductImage[]
  onChange: (images: ProductImage[]) => void
  disabled?: boolean
}) {
  const t = useTranslations('marketplace')
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const full = images.length >= MAX_PRODUCT_IMAGES
  const locked = !!disabled || busy

  /** An API error code → the seller's language, with a generic fallback for anything unmapped. */
  const say = (code: string) => {
    const known = ['fileTooBig', 'fileType', 'galleryFull', 'slotTaken', 'badOrder', 'notFound', 'notDraft']
    return known.includes(code) ? t(`errors.${code}`) : t('errors.generic')
  }

  async function upload(file: File) {
    setError('')
    // Checked here so an oversized photo is refused instantly instead of after the upload of several
    // megabytes over a phone connection. The route checks again — this is courtesy, not the gate.
    if (file.size > MAX_PRODUCT_IMAGE_BYTES) { setError(t('errors.fileTooBig')); return }
    if (!(PRODUCT_IMAGE_MIME as readonly string[]).includes(file.type)) { setError(t('errors.fileType')); return }

    setBusy(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch(`/api/products/${productId}/images`, { method: 'POST', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      onChange([...images, json.image as ProductImage].sort((a, b) => a.sortOrder - b.sortOrder))
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  async function reorder(ids: string[]) {
    setError('')
    setBusy(true)
    try {
      const res = await fetch(`/api/products/${productId}/images`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      onChange(json.images as ProductImage[])
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  async function remove(imageId: string) {
    setError('')
    setBusy(true)
    try {
      const res = await fetch(`/api/products/${productId}/images/${imageId}`, { method: 'DELETE' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      onChange(json.images as ProductImage[])
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  const move = (from: number, to: number) => {
    if (to < 0 || to >= images.length) return
    const ids = images.map((i) => i.id)
    const [picked] = ids.splice(from, 1)
    ids.splice(to, 0, picked)
    return reorder(ids)
  }

  const thumbButton = {
    background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)',
    borderRadius: 8, width: 28, height: 28, fontSize: 13, lineHeight: 1,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  } as const

  return (
    <div>
      <label style={labelStyle}>{t('gallery.label')}</label>
      <p style={{ ...hintStyle, marginTop: 0, marginBottom: 10 }}>
        {t('gallery.hint', { max: MAX_PRODUCT_IMAGES })}
      </p>

      {images.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 12 }}>
          {images.map((img, index) => (
            <figure
              key={img.id}
              style={{
                margin: 0, border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden',
                background: 'var(--bg-input)',
              }}
            >
              <div style={{ position: 'relative' }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- Supabase Storage host, not a next/image loader domain */}
                <img
                  src={img.url}
                  alt={t('gallery.imageAlt', { index: index + 1 })}
                  style={{ display: 'block', width: '100%', aspectRatio: '4 / 3', objectFit: 'cover' }}
                />
                {index === 0 && (
                  <span
                    style={{
                      position: 'absolute', top: 6, insetInlineStart: 6, fontSize: 11, fontWeight: 600,
                      background: 'var(--accent)', color: '#fff', borderRadius: 999, padding: '2px 8px',
                    }}
                  >
                    {t('gallery.cover')}
                  </span>
                )}
              </div>
              <figcaption style={{ display: 'flex', gap: 6, padding: 8, justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <button
                    type="button" style={thumbButton} disabled={locked || index === 0}
                    onClick={() => move(index, index - 1)}
                    aria-label={t('gallery.moveEarlier')} title={t('gallery.moveEarlier')}
                  >◀</button>
                  <button
                    type="button" style={thumbButton} disabled={locked || index === images.length - 1}
                    onClick={() => move(index, index + 1)}
                    aria-label={t('gallery.moveLater')} title={t('gallery.moveLater')}
                  >▶</button>
                </span>
                <button
                  type="button" style={thumbButton} disabled={locked}
                  onClick={() => remove(img.id)}
                  aria-label={t('gallery.remove')} title={t('gallery.remove')}
                >✕</button>
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {images.length === 0 && <p style={hintStyle}>{t('gallery.empty')}</p>}

      <input
        ref={inputRef}
        id={`product-gallery-${productId}`}
        type="file"
        accept={PRODUCT_IMAGE_MIME.join(',')}
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          // Clear the input before awaiting: without this, picking the SAME file twice in a row
          // fires no change event the second time and the upload silently never happens.
          e.target.value = ''
          if (file) void upload(file)
        }}
      />

      {/* One button whose label and disabled state change — never two buttons swapped in one slot,
          which React reconciles as a single DOM node that keeps the first one's handler. */}
      <button
        type="button"
        disabled={locked || full}
        onClick={() => inputRef.current?.click()}
        style={{
          marginTop: 12, background: 'var(--bg-input)', border: '1px dashed var(--border)',
          color: 'var(--text-primary)', borderRadius: 12, padding: '10px 16px', fontSize: 14,
          cursor: locked || full ? 'default' : 'pointer', opacity: locked || full ? .6 : 1,
        }}
      >
        {busy ? t('gallery.adding') : full ? t('gallery.full') : t('gallery.add')}
      </button>

      {error && <p style={errorStyle}>{error}</p>}
    </div>
  )
}
