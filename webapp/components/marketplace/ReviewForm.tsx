'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { hintStyle, labelStyle, errorStyle } from './formStyles'
import type { FulfilmentReview } from '@/lib/marketplace/fulfilments'

/**
 * MY CLOVER — rate a delivery that arrived. Marketplace A5.
 *
 * ── 🩸 One rating per transaction, and the transaction is a `fulfillments` row ──────────────────
 * Not one per seller, and not one per person: `marketplace_reviews.fulfilment_id` is UNIQUE, so a
 * rating that could be left twice is impossible rather than merely discouraged. A rating that can be
 * repeated is not feedback, it is a campaign — and the same UNIQUE is what makes "one per
 * transaction" a schema fact instead of an API promise.
 *
 * ── It only appears where it is honest ──────────────────────────────────────────────────────────
 * `canReview()` gates it: the BUYER only, on a `confirmed` or `cash_settled` delivery only, once. A
 * rating from somebody who never received anything is not a rating; `failed` is already recorded as
 * a failure in the objective record; `disputed` belongs to an arbiter and a star must not pre-empt
 * one. All four clauses are re-checked in SQL under a row lock — this component only decides what to
 * draw.
 *
 * ── Stars are a radio group, not a hover trick ──────────────────────────────────────────────────
 * Five real `<input type="radio">`s with a visible label each, because a row of `<span>`s wired to
 * `onMouseEnter` cannot be reached by a keyboard and reads as five stars of decoration to a screen
 * reader. The glyphs are `aria-hidden` and the input carries the meaning.
 */
export default function ReviewForm({
  fulfilmentId, existing, onDone,
}: {
  fulfilmentId: string
  /** Already rated? Then this renders the rating instead of the form. */
  existing: FulfilmentReview | null
  /** Re-read the fulfilment — the review is an embed on it, so the row set changed. */
  onDone: () => Promise<void>
}) {
  const t = useTranslations('marketplace')

  const [stars, setStars] = useState(0)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (existing) {
    return (
      <div style={{ marginTop: 14 }}>
        <p style={labelStyle}>{t('review.yours')}</p>
        <p style={{ fontSize: 18, letterSpacing: 2, color: 'var(--accent)' }}>
          <span aria-hidden>{'★'.repeat(existing.stars)}{'☆'.repeat(5 - existing.stars)}</span>
          <span style={{ fontSize: 13, marginInlineStart: 8, color: 'var(--text-secondary)' }}>
            {t('review.outOfFive', { stars: existing.stars })}
          </span>
        </p>
        {existing.body && (
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, whiteSpace: 'pre-wrap' }}>{existing.body}</p>
        )}
      </div>
    )
  }

  /** An API error code → this reader's language. `moderation` is the operator's rule, not a fault. */
  const say = (code: string) => {
    const known = ['already_reviewed', 'not_the_buyer', 'not_deliverable', 'moderation', 'invalid']
    return known.includes(code) ? t(`review.errors.${code}`) : t('errors.generic')
  }

  async function submit() {
    if (stars < 1) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/fulfilments/${fulfilmentId}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stars, body: text.trim() || null }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      // 🩸 Re-read rather than patch a local copy. The review lives as an embed on the fulfilment,
      // and the panel above renders from that row — inventing the new state here would give two
      // sources for one fact, and the invented one is the one that goes stale.
      await onDone()
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
      <p style={labelStyle}>{t('review.title')}</p>
      <p style={hintStyle}>{t('review.hint')}</p>

      <fieldset style={{ border: 'none', padding: 0, margin: '8px 0 0' }}>
        <legend style={{ ...hintStyle, padding: 0 }}>{t('review.stars')}</legend>
        <div style={{ display: 'flex', gap: 4 }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <label
              key={n}
              title={t('review.outOfFive', { stars: n })}
              style={{
                cursor: busy ? 'default' : 'pointer', fontSize: 26, lineHeight: 1,
                color: stars >= n ? 'var(--accent)' : 'var(--border)',
              }}
            >
              <input
                type="radio"
                name="cl-review-stars"
                value={n}
                checked={stars === n}
                disabled={busy}
                onChange={() => setStars(n)}
                // Visually hidden, NOT `display: none` — a hidden input is unreachable by keyboard,
                // and this is the only control that carries the rating.
                style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
              />
              <span aria-hidden>★</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label style={{ ...labelStyle, marginTop: 12, display: 'block' }} htmlFor="cl-review-body">
        {t('review.words')}
      </label>
      <textarea
        id="cl-review-body"
        rows={3}
        maxLength={1000}
        value={text}
        disabled={busy}
        placeholder={t('review.placeholder')}
        style={{
          width: '100%', borderRadius: 12, border: '1px solid var(--border)',
          background: 'var(--bg-input)', color: 'var(--text-primary)', padding: 10, fontSize: 14,
          fontFamily: 'inherit', resize: 'vertical',
        }}
        onChange={(e) => setText(e.target.value)}
      />
      {/* 🎯 Said before the press: a rating is public and permanent, and there is exactly one. */}
      <p style={hintStyle}>{t('review.permanent')}</p>

      {error && <p style={errorStyle}>{error}</p>}

      <button
        type="button"
        disabled={busy || stars < 1}
        onClick={() => void submit()}
        style={{
          marginTop: 10, background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 12,
          padding: '11px 18px', fontSize: 14, fontWeight: 600,
          cursor: busy || stars < 1 ? 'default' : 'pointer', opacity: busy || stars < 1 ? .6 : 1,
        }}
      >
        {busy ? t('review.sending') : t('review.submit')}
      </button>
    </div>
  )
}
