'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import PageLoader from '@/components/PageLoader'
import FulfilmentPanel from '@/components/marketplace/FulfilmentPanel'
import { isTerminal, type Fulfilment } from '@/lib/marketplace/fulfilments'

/**
 * MY CLOVER — deliveries: the parcels this member is owed, and the ones they owe. Marketplace M3.
 *
 * ── Why this page is client-side ─────────────────────────────────────────────────────────────────
 * Not preference — a rule this codebase has already paid for. An `await` in the BODY of a server
 * `page.tsx` blank-screens its client sibling during hydration, so the fetch would have to live in a
 * `<Suspense>` child. Every other authed dashboard page here is a client component that fetches from
 * an API route, and matching that is cheaper than being the one exception.
 *
 * ── There is no nav link to this page yet, and that is deliberate ───────────────────────────────
 * No fulfilment can exist until P1 funds an escrow, so a sidebar entry would point at an empty page
 * for every member on the platform. P1 adds the link at the same time it makes the page able to have
 * something in it. The page itself is live and correct now, so the link is the only thing missing.
 *
 * ── No feature switch ───────────────────────────────────────────────────────────────────────────
 * A fulfilment is money somebody is already owed, not a feature. Gating it behind a toggle would let
 * an operator strand a winner's compensation. The gate is being a party to it — see
 * `requireFulfilmentParty`.
 */
export default function FulfilmentsPage() {
  const t = useTranslations('marketplace')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [rows, setRows] = useState<Fulfilment[]>([])

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/fulfilments')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(t('errors.generic')); return }
      setRows((json.fulfilments ?? []) as Fulfilment[])
    } catch {
      setError(t('errors.generic'))
    } finally {
      setLoading(false)
    }
  }, [t])

  // `void load()` and not `load()`: the effect must not return the promise, and every setState inside
  // it happens after an await — a synchronous setState in an effect body triggers a cascading render,
  // which is what `react-hooks/set-state-in-effect` is pointing at.
  useEffect(() => {
    let live = true
    void (async () => { if (live) await load() })()
    return () => { live = false }
  }, [load])

  /** Replace one row in place. Re-fetching the whole list would scroll the page out from under a form. */
  const onChanged = (next: Fulfilment) =>
    setRows((list) => list.map((r) => (r.id === next.id ? next : r)))

  if (loading) return <PageLoader />

  // Live first, then finished. Somebody with a deadline running should not have to scroll past
  // history to find it.
  const live = rows.filter((r) => !isTerminal(r.status))
  const done = rows.filter((r) => isTerminal(r.status))

  return (
    <div style={{ maxWidth: 760, margin: '0 auto', padding: '1.5rem 1rem 3rem' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 .35rem' }}>
        {t('deliveries.title')}
      </h1>
      <p style={{ fontSize: '.85rem', color: 'var(--text-secondary)', margin: '0 0 1.5rem' }}>
        {t('deliveries.subtitle')}
      </p>

      {error && <p style={{ fontSize: '.8rem', color: 'var(--err, #d94b4b)' }}>{error}</p>}

      {rows.length === 0 && !error && (
        <div
          style={{
            border: '1px dashed var(--border)', borderRadius: 16, padding: '2rem 1.25rem',
            textAlign: 'center', color: 'var(--text-secondary)',
          }}
        >
          <p style={{ margin: 0, fontSize: 14 }}>{t('deliveries.empty')}</p>
          <p style={{ margin: '.4rem 0 0', fontSize: '.78rem' }}>{t('deliveries.emptyHint')}</p>
        </div>
      )}

      {live.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {live.map((f) => <FulfilmentPanel key={f.id} fulfilment={f} onChanged={onChanged} />)}
        </div>
      )}

      {done.length > 0 && (
        <>
          <h2
            style={{
              fontSize: 13, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em',
              color: 'var(--text-secondary)', margin: '2rem 0 .75rem',
            }}
          >
            {t('deliveries.finished')}
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {done.map((f) => <FulfilmentPanel key={f.id} fulfilment={f} onChanged={onChanged} />)}
          </div>
        </>
      )}
    </div>
  )
}
