'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { adminAckAlert, adminResolveAlert, adminAckAllAlerts } from '@/lib/admin/actions'
import type { AdminAlert, AlertLevel } from '@/lib/admin/alerts'
import { ago, fmtDateTime } from '../ui'

const LEVEL_EMOJI: Record<AlertLevel, string> = { crit: '⛔', warn: '⚠️', info: 'ℹ️' }
const LEVEL_LABEL: Record<AlertLevel, string> = { crit: 'Critical', warn: 'Warning', info: 'Info' }

const CATEGORY_LABEL: Record<string, string> = {
  health: 'System health',
  gas: 'Gas',
  treasury: 'Treasury',
  withdrawal: 'Withdrawals',
  payout: 'Payouts',
  // Money coming IN (a buyer paying for tickets, an invite, a plan) — distinct from 'payout', which is
  // money going out to a winner or creator. The two need different first moves when they go wrong.
  payment: 'Payments',
  onchain: 'On-chain',
  network: 'Network',
  security: 'Security',
  creators: 'Creator applications',
  // Marketplace M3/M4/A4 raise under these three. Absent, they rendered as the RAW key — an alert
  // saying "escrow" where every other row says "Payouts", which reads as a bug in the alert rather
  // than a fact about the escrow. `marketplace_run_alert_checks()` and the A4 capture guards are
  // where they come from.
  escrow: 'Escrow',
  shipping: 'Deliveries',
  marketplace: 'Marketplace',
}
const catLabel = (c: string) => CATEGORY_LABEL[c] ?? c

export default function AlertsBoard({
  active,
  resolved,
}: {
  active: AdminAlert[]
  resolved: AdminAlert[]
}) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  // Live: any change to admin_alerts re-runs the server component (RLS lets admins read).
  useEffect(() => {
    const supabase = createClient()
    const ch = supabase
      .channel('admin-alerts-board')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_alerts' }, () => router.refresh())
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [router])

  const run = async (id: string, fn: (id: string) => Promise<{ ok: boolean; error?: string }>) => {
    setErr(null)
    setBusyId(id)
    try {
      const r = await fn(id)
      if (!r.ok) setErr(r.error || 'Action failed')
      else router.refresh()
    } catch (e) {
      setErr((e as Error)?.message || 'Action failed')
    } finally {
      setBusyId(null)
    }
  }

  const ackAll = async () => {
    setErr(null)
    setBulkBusy(true)
    try {
      const r = await adminAckAllAlerts()
      if (!r.ok) setErr(r.error || 'Action failed')
      else router.refresh()
    } finally {
      setBulkBusy(false)
    }
  }

  const counts = {
    crit: active.filter((a) => a.level === 'crit').length,
    warn: active.filter((a) => a.level === 'warn').length,
    info: active.filter((a) => a.level === 'info').length,
    open: active.filter((a) => a.status === 'open').length,
  }

  return (
    <>
      {/* summary strip */}
      <div className="alr-summary">
        <div className={`alr-stat lvl-crit ${counts.crit ? 'on' : ''}`}>
          <b>{counts.crit}</b><span>Critical</span>
        </div>
        <div className={`alr-stat lvl-warn ${counts.warn ? 'on' : ''}`}>
          <b>{counts.warn}</b><span>Warnings</span>
        </div>
        <div className={`alr-stat lvl-info ${counts.info ? 'on' : ''}`}>
          <b>{counts.info}</b><span>Info</span>
        </div>
        <div className="alr-summary-spacer" />
        {counts.open > 0 && (
          <button type="button" className="adm-btn ghost" disabled={bulkBusy} onClick={ackAll}>
            {bulkBusy ? 'Acknowledging…' : `Acknowledge all (${counts.open})`}
          </button>
        )}
      </div>

      {err && <div className="adm-err adm-mb">{err}</div>}

      {/* active feed */}
      {active.length === 0 ? (
        <div className="alr-clear">
          <span className="alr-clear-ic">🍀</span>
          <h3>All clear</h3>
          <p>No active alerts. Health, treasury, withdrawals, payouts and on-chain ops are all nominal.</p>
        </div>
      ) : (
        <section className="alr-list">
          {active.map((a) => (
            <article key={a.id} className={`alr-row lvl-${a.level} ${a.status === 'acknowledged' ? 'ackd' : ''}`}>
              <span className="alr-ic" title={LEVEL_LABEL[a.level]}>{LEVEL_EMOJI[a.level]}</span>
              <div className="alr-body">
                <div className="alr-top">
                  <b className="alr-title">{a.title}</b>
                  <span className="alr-cat">{catLabel(a.category)}</span>
                  {a.occurrences > 1 && <span className="alr-occ" title={`Seen ${a.occurrences} times`}>×{a.occurrences}</span>}
                  {a.status === 'acknowledged' && <span className="alr-ackd-pill">acknowledged</span>}
                </div>
                {a.detail && <p className="alr-detail">{a.detail}</p>}
                <div className="alr-meta">
                  <span>via {a.source}</span>
                  <span>·</span>
                  <span title={fmtDateTime(a.first_seen_at)}>first seen {ago(a.first_seen_at)}</span>
                  {a.last_seen_at !== a.first_seen_at && (
                    <>
                      <span>·</span>
                      <span title={fmtDateTime(a.last_seen_at)}>last {ago(a.last_seen_at)}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="alr-actions">
                {a.status === 'open' && (
                  <button
                    type="button"
                    className="adm-btn ghost sm"
                    disabled={busyId === a.id}
                    onClick={() => run(a.id, adminAckAlert)}
                  >
                    Acknowledge
                  </button>
                )}
                <button
                  type="button"
                  className="adm-btn primary sm"
                  disabled={busyId === a.id}
                  onClick={() => run(a.id, adminResolveAlert)}
                >
                  {busyId === a.id ? '…' : 'Resolve'}
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {/* recently resolved */}
      {resolved.length > 0 && (
        <section className="adm-panel alr-history">
          <div className="adm-panel-h"><h3>Recently resolved</h3><span>last {resolved.length}</span></div>
          <div className="alr-hist-list">
            {resolved.map((a) => (
              <div key={a.id} className="alr-hist-row">
                <span className="alr-hist-ic">{LEVEL_EMOJI[a.level]}</span>
                <span className="alr-hist-title">{a.title}</span>
                <span className="alr-hist-cat">{catLabel(a.category)}</span>
                <span className="alr-hist-when" title={fmtDateTime(a.resolved_at)}>resolved {ago(a.resolved_at)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}
