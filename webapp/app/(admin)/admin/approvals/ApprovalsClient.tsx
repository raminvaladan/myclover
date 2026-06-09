'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { RequestRow } from '@/lib/admin/requests'
import { approveRequest, rejectRequest } from '@/lib/admin/approvals-actions'
import { ago, fmtDateTime } from '../ui'

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IconCheck = () => <Svg><polyline points="20 6 9 17 4 12" /></Svg>
const IconX = () => <Svg><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending review', cls: 'pending' },
  executing: { label: 'Running', cls: 'run' },
  executed: { label: 'Approved', cls: 'ok' },
  rejected: { label: 'Declined', cls: 'bad' },
  failed: { label: 'Failed', cls: 'bad' },
  expired: { label: 'Expired', cls: 'muted' },
}
const statusOf = (s: string) => STATUS[s] ?? { label: s, cls: 'muted' }
const errText = (result: unknown): string | null =>
  result && typeof result === 'object' && 'error' in result ? String((result as Record<string, unknown>).error) : null

function TargetLine({ r }: { r: RequestRow }) {
  if (!r.targetLabel && !r.targetType) return null
  return (
    <span className="apr-target">
      {r.targetType === 'user' ? '@' : ''}{r.targetLabel || r.targetType}
    </span>
  )
}

export default function ApprovalsClient({
  isReviewer, pending, decided, mine,
}: {
  isReviewer: boolean
  pending: RequestRow[]
  decided: RequestRow[]
  mine: RequestRow[]
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'pending' | 'decided' | 'mine'>(isReviewer ? 'pending' : 'mine')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [, start] = useTransition()

  const act = (id: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setErr(''); setBusyId(id)
    start(async () => {
      const r = await fn()
      setBusyId(null)
      if (!r.ok) { setErr(r.error || 'Something went wrong'); return }
      setRejectingId(null); setNote('')
      router.refresh()
    })
  }

  const tabs: { key: 'pending' | 'decided' | 'mine'; label: string; count: number }[] = [
    ...(isReviewer
      ? [
          { key: 'pending' as const, label: 'Pending review', count: pending.length },
          { key: 'decided' as const, label: 'Recently decided', count: decided.length },
        ]
      : []),
    { key: 'mine' as const, label: 'My requests', count: mine.length },
  ]

  const rows = tab === 'pending' ? pending : tab === 'decided' ? decided : mine

  return (
    <div className="apr">
      <div className="apr-tabs">
        {tabs.map((t) => (
          <button type="button" key={t.key} className={`apr-tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>
            {t.label}{t.count > 0 && <span className="apr-tab-n">{t.count}</span>}
          </button>
        ))}
      </div>

      {err && <div className="adm-err acc-mb">{err}</div>}

      {rows.length === 0 ? (
        <div className="adm-empty">
          {tab === 'pending' ? 'No requests waiting for review 🍃' : tab === 'decided' ? 'Nothing decided yet.' : 'You haven’t submitted any requests.'}
        </div>
      ) : (
        <div className="apr-list">
          {rows.map((r) => {
            const st = statusOf(r.status)
            const reviewable = tab === 'pending' && r.status === 'pending'
            const failErr = r.status === 'failed' ? errText(r.result) : null
            return (
              <div className="apr-card" key={r.id}>
                <div className="apr-card-main">
                  <div className="apr-card-title">
                    {r.summary}
                    <TargetLine r={r} />
                  </div>
                  <div className="apr-card-meta">
                    {tab === 'mine' ? (
                      <span className={`apr-status ${st.cls}`}>{st.label}</span>
                    ) : (
                      <span className="apr-by">by <b>{r.requesterName}</b></span>
                    )}
                    <span className="apr-dot">·</span>
                    <span title={fmtDateTime(r.createdAt)}>{ago(r.createdAt)}</span>
                    {tab !== 'mine' && r.status !== 'pending' && <><span className="apr-dot">·</span><span className={`apr-status ${st.cls}`}>{st.label}</span></>}
                    {tab === 'decided' && r.reviewerName && <><span className="apr-dot">·</span><span>{r.status === 'rejected' ? 'declined' : 'approved'} by {r.reviewerName}</span></>}
                  </div>
                  {r.reason && <div className="apr-card-reason">“{r.reason}”</div>}
                  {r.decisionNote && <div className="apr-card-reason note">Reviewer: {r.decisionNote}</div>}
                  {failErr && <div className="apr-card-reason err">Error: {failErr}</div>}
                </div>

                {reviewable && (
                  <div className="apr-actions">
                    {rejectingId === r.id ? (
                      <div className="apr-reject-box">
                        <input
                          className="adm-input"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Reason (optional)"
                          autoFocus
                        />
                        <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === r.id} onClick={() => act(r.id, () => rejectRequest(r.id, note))}>
                          Confirm decline
                        </button>
                        <button type="button" className="acc-btn ghost sm" disabled={busyId === r.id} onClick={() => { setRejectingId(null); setNote('') }}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <button type="button" className="acc-btn primary sm" disabled={busyId === r.id} onClick={() => act(r.id, () => approveRequest(r.id))}>
                          <IconCheck /> Approve
                        </button>
                        <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === r.id} onClick={() => { setRejectingId(r.id); setNote('') }}>
                          <IconX /> Decline
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
