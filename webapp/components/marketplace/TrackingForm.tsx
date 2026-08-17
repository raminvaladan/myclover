'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { validateTracking, type ShippingAddress } from '@/lib/marketplace/fulfilments'
import { fieldStyle, invalidField, labelStyle, hintStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — the seller says it is in the post (marketplace M3).
 *
 * ── Why a tracking number is required and not optional ──────────────────────────────────────────
 * Pressing this starts the winner's 30-day confirmation clock, and when that clock runs out the escrow
 * pays the SELLER. So "I shipped it" is the moment a seller's own claim starts earning them money —
 * and a claim with nothing to check is indistinguishable from a claim that is false. The tracking
 * number is what makes the deadline fair to the other side; `fulfillments_shipped_has_tracking` enforces
 * it at the schema, and `fulfilment_mark_shipped` refuses a blank one, so this field cannot be skipped
 * by calling the API directly either.
 *
 * The carrier is optional: it is a convenience for the winner, not evidence.
 */
export default function TrackingForm({
  address, onSubmit, busy, dueLabel,
}: {
  /** Shown so the seller can copy it onto the parcel. Null if the projection rule withheld it. */
  address: ShippingAddress | null
  onSubmit: (carrier: string, tracking: string) => Promise<void> | void
  busy?: boolean
  dueLabel?: string | null
}) {
  const t = useTranslations('marketplace')
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [touched, setTouched] = useState(false)

  const bad = touched && !validateTracking(tracking)

  const submit = async () => {
    setTouched(true)
    if (!validateTracking(tracking)) return
    await onSubmit(carrier.trim(), tracking.trim())
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
          {t('tracking.title')}
        </h3>
        <p style={hintStyle}>{t('tracking.whyTracking')}</p>
        {dueLabel && <p style={{ ...hintStyle, fontWeight: 600 }}>{dueLabel}</p>}
      </div>

      {address ? (
        <div
          style={{
            border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px',
            background: 'var(--bg-input)',
          }}
        >
          <p style={{ ...labelStyle, marginBottom: 6 }}>{t('tracking.shipTo')}</p>
          {/* A plain block of text, deliberately selectable — the seller is going to copy this onto a
              label, and anything clever here just gets in the way of that. */}
          <address style={{ fontStyle: 'normal', fontSize: 14, lineHeight: 1.55, color: 'var(--text-primary)' }}>
            {address.recipient}<br />
            {address.line1}<br />
            {address.line2 && <>{address.line2}<br /></>}
            {[address.city, address.state, address.postal_code].filter(Boolean).join(', ')}<br />
            {address.country}
            {address.phone && <><br />{address.phone}</>}
          </address>
        </div>
      ) : (
        <p style={hintStyle}>{t('tracking.noAddressYet')}</p>
      )}

      <div>
        <label style={labelStyle}>{t('tracking.carrier')}</label>
        <input
          type="text"
          value={carrier}
          disabled={busy}
          onChange={(e) => setCarrier(e.target.value)}
          placeholder={t('tracking.carrierPlaceholder')}
          style={fieldStyle}
        />
      </div>

      <div>
        <label style={labelStyle}>{t('tracking.number')} *</label>
        <input
          type="text"
          value={tracking}
          disabled={busy}
          onChange={(e) => setTracking(e.target.value)}
          placeholder={t('tracking.numberPlaceholder')}
          aria-invalid={bad || undefined}
          style={bad ? invalidField : fieldStyle}
        />
        {bad ? <p style={errorStyle}>{t('errors.tracking')}</p> : <p style={hintStyle}>{t('tracking.numberHint')}</p>}
      </div>

      <button
        type="button"
        onClick={submit}
        disabled={busy}
        style={{
          marginTop: 4, background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 12,
          padding: '12px 18px', fontSize: 14, fontWeight: 600,
          cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1,
        }}
      >
        {busy ? t('tracking.saving') : t('tracking.submit')}
      </button>
    </div>
  )
}
