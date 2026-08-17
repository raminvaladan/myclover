'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import CountrySelect from '@/components/CountrySelect'
import {
  normalizeAddress, validateAddress, type AddressProblem, type ShippingAddress,
} from '@/lib/marketplace/fulfilments'
import { fieldStyle, invalidField, labelStyle, hintStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — the winner says where to send it (marketplace M3).
 *
 * ── What this form is actually deciding ─────────────────────────────────────────────────────────
 * Submitting it starts the seller's shipping clock. Not submitting it, for seven days, fails the
 * delivery and pays the winner the item's value in coin instead. So the form has to be honest about
 * both: the deadline is stated, and the cash alternative — where the seller offered one — sits beside
 * it as a real choice rather than being buried.
 *
 * ── The PII posture, stated because it is a deliberate cost ─────────────────────────────────────
 * There is **no address book**. This is typed once per parcel and stored on that one fulfilment, so
 * the platform never accumulates a table of where its users live. The seller is shown it only while
 * there is a parcel to send (`addressVisibleTo`), and it is never shown to anyone else.
 *
 * Required fields mirror `fulfilment_provide_address` exactly — recipient, line 1, city, ISO country —
 * so the form and the database agree on the minimum instead of the form being the only thing checking.
 */
/**
 * One text field.
 *
 * 🩸 Declared at MODULE level, not inside `AddressForm`. A component created during render is a NEW
 * component type on every render, so React unmounts and remounts it — which on a text input means the
 * caret is lost after every single keystroke. eslint's `react-hooks/static-components` catches it; the
 * symptom, if it shipped, would read as "the address form is broken on mobile".
 */
function Field({
  label, required, value, onChange, placeholder, invalid, invalidMessage, disabled,
}: {
  label: string
  required?: boolean
  value: string
  onChange: (v: string) => void
  placeholder?: string
  invalid?: boolean
  invalidMessage?: string
  disabled?: boolean
}) {
  return (
    <div>
      <label style={labelStyle}>{label}{required ? ' *' : ''}</label>
      <input
        type="text"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        style={invalid ? invalidField : fieldStyle}
      />
      {invalid && invalidMessage && <p style={errorStyle}>{invalidMessage}</p>}
    </div>
  )
}

export default function AddressForm({
  onSubmit, busy, dueLabel,
}: {
  onSubmit: (address: ShippingAddress) => Promise<void> | void
  busy?: boolean
  /** Human deadline text from the parent, e.g. "3 days left". Rendered as-is. */
  dueLabel?: string | null
}) {
  const t = useTranslations('marketplace')
  const [form, setForm] = useState<Partial<ShippingAddress>>({})
  const [problems, setProblems] = useState<AddressProblem[]>([])
  const [touched, setTouched] = useState(false)

  const set = (patch: Partial<ShippingAddress>) => setForm((f) => ({ ...f, ...patch }))
  const bad = (field: AddressProblem) => touched && problems.includes(field)

  const submit = async () => {
    const address = normalizeAddress(form)
    const found = validateAddress(address)
    setProblems(found)
    setTouched(true)
    // Report and stop. The form never "fixes" what was typed on the user's behalf.
    if (found.length) return
    await onSubmit(address)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
          {t('address.title')}
        </h3>
        <p style={hintStyle}>{t('address.privacyNote')}</p>
        {dueLabel && <p style={{ ...hintStyle, fontWeight: 600 }}>{dueLabel}</p>}
      </div>

      <Field
        required disabled={busy} label={t('address.recipient')}
        value={form.recipient ?? ''} onChange={(v) => set({ recipient: v })}
        placeholder={t('address.recipientPlaceholder')}
        invalid={bad('recipient')} invalidMessage={t('errors.recipient')}
      />
      <Field
        required disabled={busy} label={t('address.line1')}
        value={form.line1 ?? ''} onChange={(v) => set({ line1: v })}
        placeholder={t('address.line1Placeholder')}
        invalid={bad('line1')} invalidMessage={t('errors.line1')}
      />
      <Field
        disabled={busy} label={t('address.line2')}
        value={form.line2 ?? ''} onChange={(v) => set({ line2: v })}
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14 }}>
        <Field
          required disabled={busy} label={t('address.city')}
          value={form.city ?? ''} onChange={(v) => set({ city: v })}
          invalid={bad('city')} invalidMessage={t('errors.city')}
        />
        <Field
          disabled={busy} label={t('address.state')}
          value={form.state ?? ''} onChange={(v) => set({ state: v })}
        />
        <Field
          disabled={busy} label={t('address.postalCode')}
          value={form.postal_code ?? ''} onChange={(v) => set({ postal_code: v })}
        />
      </div>

      <div>
        <label style={labelStyle}>{t('address.country')} *</label>
        {/* CountrySelect, not a native <select>: the OPEN option list is painted by the operating
            system and cannot render a flag or match the theme. */}
        <CountrySelect
          value={form.country ?? ''}
          onChange={(code) => set({ country: code })}
          placeholder={t('address.countryPlaceholder')}
          ariaLabel={t('address.country')}
          invalid={bad('country')}
        />
        {bad('country') && <p style={errorStyle}>{t('errors.country')}</p>}
      </div>

      <Field
        disabled={busy} label={t('address.phone')}
        value={form.phone ?? ''} onChange={(v) => set({ phone: v })}
        placeholder={t('address.phonePlaceholder')}
      />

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
        {busy ? t('address.saving') : t('address.submit')}
      </button>
    </div>
  )
}
