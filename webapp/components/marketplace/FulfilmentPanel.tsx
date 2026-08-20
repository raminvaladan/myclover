'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import AddressForm from './AddressForm'
import TrackingForm from './TrackingForm'
import DisputePanel from './DisputePanel'
import ReviewForm from './ReviewForm'
import { formatSun } from '@/lib/marketplace/products'
import { canDispute } from '@/lib/marketplace/disputes'
import {
  availableActions, canReview, deadlineTone, hoursUntil, isTerminal, waitingOn,
  type Fulfilment, type ShippingAddress,
} from '@/lib/marketplace/fulfilments'
import { hintStyle, labelStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — one delivery, from either side of it (marketplace M3).
 *
 * ── The two things this has to get right ────────────────────────────────────────────────────────
 *  1. **Whose move it is, and what happens if nobody moves.** Every state here has a deadline, and
 *     every deadline resolves — so the panel says who is waited on AND what the clock will do. A
 *     surface that shows a countdown without saying what happens at zero is worse than no countdown.
 *  2. **Confirming receipt is irreversible and it releases money.** It goes through a confirmation
 *     dialog for the same reason a withdrawal does. Its opposite — silence — pays the seller anyway
 *     after 30 days, so the dialog says that too rather than implying the button is the only path.
 *
 * The API re-derives every permission; `availableActions` here only decides what to draw.
 */
export default function FulfilmentPanel({
  fulfilment, onChanged,
}: {
  fulfilment: Fulfilment
  onChanged: (next: Fulfilment) => void
}) {
  const t = useTranslations('marketplace')
  const locale = useLocale()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [cashing, setCashing] = useState(false)

  const f = fulfilment
  const actions = availableActions(f.role, f.status, f.cashAlternative)
  const tone = deadlineTone(f.dueAt)
  const hours = hoursUntil(f.dueAt)

  /** An API error code → the caller's own language, with a generic fallback for anything unmapped. */
  const say = (code: string) => {
    const known = ['wrongParty', 'wrongState', 'notFound', 'invalid', 'tracking',
                   'recipient', 'line1', 'city', 'country']
    return known.includes(code) ? t(`errors.${code}`) : t('errors.generic')
  }

  async function post(body: Record<string, unknown>) {
    setError('')
    setBusy(true)
    try {
      const res = await fetch(`/api/fulfilments/${f.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      // Render what the database says happened — the transition also moved the escrow and armed the
      // next deadline, neither of which the client could have predicted.
      onChanged(json.fulfilment as Fulfilment)
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
      setConfirming(false)
      setCashing(false)
    }
  }

  /** "3 days left", "6 hours left", "overdue" — plus what happens at zero, which is the point. */
  const dueLabel = (): string | null => {
    if (hours === null) return null
    if (hours < 0) return t('deadline.overdue')
    const left = hours >= 48
      ? t('deadline.daysLeft', { days: Math.floor(hours / 24) })
      : t('deadline.hoursLeft', { hours })
    const consequence =
      f.status === 'awaiting_address' ? t('deadline.thenCompensated')
      : f.status === 'address_provided' ? t('deadline.thenFailed')
      : f.status === 'shipped' ? t('deadline.thenAutoConfirmed')
      : ''
    return consequence ? `${left} · ${consequence}` : left
  }

  const toneColor =
    tone === 'over' ? 'var(--err, #d94b4b)'
    : tone === 'warn' ? 'var(--warn, #c98a2e)'
    : 'var(--text-secondary)'

  return (
    <section
      style={{
        border: '1px solid var(--border)', borderRadius: 16, padding: 18,
        display: 'flex', flexDirection: 'column', gap: 16,
      }}
    >
      {/* ── header: what, who, and whose move ── */}
      <header style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
        {f.productImageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- Supabase Storage host, not a next/image loader domain
          <img
            src={f.productImageUrl} alt={f.productTitle}
            style={{ width: 72, height: 54, objectFit: 'cover', borderRadius: 10, flexShrink: 0 }}
          />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
            {f.productTitle}
          </h2>
          <p style={{ ...hintStyle, marginTop: 2 }}>
            {t(`status.${f.status}`)}
            {' · '}
            {t(f.role === 'winner' ? 'role.youWon' : 'role.youSell')}
            {f.counterpartName ? ` · ${t('role.counterpart', { name: f.counterpartName })}` : ''}
          </p>
          <p style={{ ...hintStyle, marginTop: 2 }}>
            {t('value', { amount: formatSun(f.estimatedValueSun, locale) })}
          </p>
        </div>
      </header>

      {/* ── the clock, and what it will do ── */}
      {!isTerminal(f.status) && dueLabel() && (
        <p style={{ fontSize: '.8rem', fontWeight: 600, color: toneColor, margin: 0 }}>
          {dueLabel()}
        </p>
      )}
      {!isTerminal(f.status) && waitingOn(f.status) && (
        <p style={{ ...hintStyle, marginTop: -10 }}>
          {t(waitingOn(f.status) === f.role ? 'waiting.you' : 'waiting.them')}
        </p>
      )}

      {/* ── tracking, once there is any ── */}
      {f.trackingNumber && (
        <div>
          <p style={{ ...labelStyle, marginBottom: 4 }}>{t('tracking.shipped')}</p>
          <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: 0 }}>
            {f.trackingCarrier ? `${f.trackingCarrier} · ` : ''}{f.trackingNumber}
          </p>
        </div>
      )}

      {/* ── the winner's own address, echoed back so they can check it ── */}
      {f.role === 'winner' && f.address && (
        <div>
          <p style={{ ...labelStyle, marginBottom: 4 }}>{t('address.yours')}</p>
          <address style={{ fontStyle: 'normal', fontSize: 14, lineHeight: 1.5, color: 'var(--text-primary)' }}>
            {f.address.recipient}, {f.address.line1}
            {f.address.line2 ? `, ${f.address.line2}` : ''}, {f.address.city}, {f.address.country}
          </address>
        </div>
      )}

      {/* ── terminal states say what happened and why ── */}
      {isTerminal(f.status) && (
        <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: 0 }}>
          {t(`outcome.${f.status}`)}
          {f.failureReason ? ` — ${f.failureReason}` : ''}
        </p>
      )}

      {/* ── the forms ── */}
      {actions.includes('provide_address') && (
        <AddressForm
          busy={busy}
          dueLabel={dueLabel()}
          onSubmit={(address: ShippingAddress) => post({ action: 'provide_address', address })}
        />
      )}

      {actions.includes('mark_shipped') && (
        <TrackingForm
          address={f.address}
          busy={busy}
          dueLabel={dueLabel()}
          onSubmit={(carrier, tracking) => post({ action: 'mark_shipped', carrier, tracking })}
        />
      )}

      {/* ── the two irreversible presses ── */}
      {(actions.includes('confirm_receipt') || actions.includes('choose_cash')) && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {actions.includes('confirm_receipt') && (
            <button
              type="button" disabled={busy} onClick={() => setConfirming(true)}
              style={{
                background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 12,
                padding: '11px 18px', fontSize: 14, fontWeight: 600,
                cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1,
              }}
            >
              {t('confirm.button')}
            </button>
          )}
          {actions.includes('choose_cash') && (
            <button
              type="button" disabled={busy} onClick={() => setCashing(true)}
              style={{
                background: 'var(--bg-input)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', borderRadius: 12,
                padding: '11px 18px', fontSize: 14, fontWeight: 600,
                cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1,
              }}
            >
              {t('cash.button')}
            </button>
          )}
        </div>
      )}

      {error && <p style={errorStyle}>{error}</p>}

      {/* Irreversible and it moves money, so it asks — the same posture as a withdrawal. The message
          says what silence would do anyway, so the button does not read as the only way out. */}
      <ConfirmDialog
        open={confirming}
        loading={busy}
        title={t('confirm.title')}
        message={t('confirm.message')}
        confirmLabel={t('confirm.button')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => post({ action: 'confirm_receipt' })}
        onCancel={() => setConfirming(false)}
      />
      {/* ── M4: raising a dispute, or living with one ──
          Placed after the actions on purpose. A dispute stops the clock and hands the parcel to a
          human, so it is the thing you reach for when the ordinary moves are not the answer — not
          the first button on the card. */}
      <DisputePanel
        fulfilmentId={f.id}
        dispute={f.dispute}
        disputable={canDispute(f.status)}
        onOpened={async () => {
          // Re-read: opening a dispute also moved the fulfilment to `disputed` and stopped its
          // deadline, neither of which this component could have predicted.
          const res = await fetch(`/api/fulfilments/${f.id}`)
          if (res.ok) {
            const json = await res.json().catch(() => ({}))
            if (json.fulfilment) onChanged(json.fulfilment as Fulfilment)
          }
        }}
      />

      {/* ── A5: rating the delivery ──
          Last on the card, and only on a delivery that ENDED WELL. It moves nothing — the escrow is
          already resolved by the time this can appear — which is why it sits after every control
          that does. The SELLER sees the rating they were given here too, because a rating a seller
          cannot see is one they cannot answer for. */}
      {(canReview(f.role, f.status, !!f.review) || f.review) && (
        <ReviewForm
          fulfilmentId={f.id}
          existing={f.review}
          onDone={async () => {
            // Re-read for `DisputePanel`'s reason: the review is an embed on the fulfilment row, and
            // the panel renders from that row rather than from anything this component invented.
            const res = await fetch(`/api/fulfilments/${f.id}`)
            if (res.ok) {
              const json = await res.json().catch(() => ({}))
              if (json.fulfilment) onChanged(json.fulfilment as Fulfilment)
            }
          }}
        />
      )}

      <ConfirmDialog
        open={cashing}
        loading={busy}
        title={t('cash.title')}
        message={t('cash.message', { amount: formatSun(f.estimatedValueSun, locale) })}
        confirmLabel={t('cash.button')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => post({ action: 'choose_cash' })}
        onCancel={() => setCashing(false)}
      />
    </section>
  )
}
