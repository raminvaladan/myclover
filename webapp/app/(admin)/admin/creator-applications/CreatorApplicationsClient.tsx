'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { CreatorApplicationRow } from '@/lib/admin/creator-applications'
import { adminApproveApplication, adminRejectApplication } from '@/lib/admin/creator-actions'
import { ago, fmtDateTime } from '../ui'

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IconCheck = () => <Svg><polyline points="20 6 9 17 4 12" /></Svg>
const IconX = () => <Svg><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>

const PLATFORM_LABEL: Record<string, string> = {
  instagram: 'Instagram', youtube: 'YouTube', telegram: 'Telegram',
  tiktok: 'TikTok', x: 'X (Twitter)', other: 'Other',
}
const platformLabel = (p: string | null) => (p ? PLATFORM_LABEL[p] ?? p : '—')

const STATUS: Record<string, { label: string; cls: string }> = {
  submitted: { label: 'Pending review', cls: 'pending' },
  approved: { label: 'Approved', cls: 'ok' },
  rejected: { label: 'Rejected', cls: 'bad' },
  cancelled: { label: 'Withdrawn', cls: 'muted' },
}
const statusOf = (s: string) => STATUS[s] ?? { label: s, cls: 'muted' }

function Applicant({ a }: { a: CreatorApplicationRow }) {
  const name = a.displayName || a.username || 'user'
  const initial = name.charAt(0).toUpperCase()
  return (
    <div className="ca-who">
      {a.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="ca-av" src={a.avatarUrl} alt="" />
      ) : (
        <div className="ca-av ca-av-fallback">{initial}</div>
      )}
      <div className="ca-who-txt">
        <a className="ca-who-name" href={`/admin/users/${a.userId}`}>{name}</a>
        <span className="ca-who-sub">{a.username ? `@${a.username}` : ''}{a.email ? ` · ${a.email}` : ''}</span>
      </div>
      {a.userRole && a.userRole !== 'user' && <span className="ca-role">{a.userRole}</span>}
    </div>
  )
}

function Proof({ a }: { a: CreatorApplicationRow }) {
  return (
    <div className="ca-proof">
      <div className="ca-facts">
        <div><span>Platform</span><b>{platformLabel(a.socialPlatform)}{a.socialHandle ? ` · @${a.socialHandle}` : ''}</b></div>
        <div><span>Followers</span><b>{(a.followerCount ?? 0).toLocaleString('en-US')}</b></div>
        {a.avgParticipation && <div><span>Avg. participation</span><b>{a.avgParticipation}</b></div>}
        <div><span>Code</span><b className="ca-code">{a.uniqueCode}</b></div>
      </div>

      <div className="ca-links">
        {a.socialUrl && <a href={a.socialUrl} target="_blank" rel="noopener noreferrer">Channel ↗</a>}
        {a.postUrl && <a href={a.postUrl} target="_blank" rel="noopener noreferrer">Promo post ↗</a>}
      </div>

      {a.description && <p className="ca-desc">“{a.description}”</p>}

      {a.screenshotUrl && (
        <a className="ca-shot" href={a.screenshotUrl} target="_blank" rel="noopener noreferrer" title="Open full screenshot">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={a.screenshotUrl} alt="Proof screenshot" />
        </a>
      )}
    </div>
  )
}

export default function CreatorApplicationsClient({
  canReview, pending, decided,
}: {
  canReview: boolean
  pending: CreatorApplicationRow[]
  decided: CreatorApplicationRow[]
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'pending' | 'decided'>('pending')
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

  const tabs: { key: 'pending' | 'decided'; label: string; count: number }[] = [
    { key: 'pending', label: 'Pending review', count: pending.length },
    { key: 'decided', label: 'Recently decided', count: decided.length },
  ]
  const rows = tab === 'pending' ? pending : decided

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
          {tab === 'pending' ? 'No applications waiting for review 🍃' : 'Nothing decided yet.'}
        </div>
      ) : (
        <div className="apr-list">
          {rows.map((a) => {
            const st = statusOf(a.status)
            const reviewable = tab === 'pending' && a.status === 'submitted' && canReview
            return (
              <div className="apr-card ca-card" key={a.id}>
                <div className="apr-card-main">
                  <div className="ca-top">
                    <Applicant a={a} />
                    <div className="ca-when">
                      <span className={`apr-status ${st.cls}`}>{st.label}</span>
                      <span className="apr-dot">·</span>
                      <span title={fmtDateTime(a.submittedAt || a.createdAt)}>{ago(a.submittedAt || a.createdAt)}</span>
                    </div>
                  </div>

                  <Proof a={a} />

                  {tab === 'decided' && (
                    <div className="ca-decided">
                      {a.rejectReason && <div className="apr-card-reason err">Reason: {a.rejectReason}</div>}
                      {a.reviewerName && <div className="ca-review-by">{a.status === 'rejected' ? 'Rejected' : a.status === 'approved' ? 'Approved' : 'Closed'} by {a.reviewerName} · {ago(a.reviewedAt)}</div>}
                    </div>
                  )}
                </div>

                {reviewable && (
                  <div className="apr-actions">
                    {rejectingId === a.id ? (
                      <div className="apr-reject-box">
                        <input
                          className="adm-input"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Reason (shown to the applicant)"
                          autoFocus
                        />
                        <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === a.id} onClick={() => act(a.id, () => adminRejectApplication(a.id, a.userId, note))}>
                          Confirm reject
                        </button>
                        <button type="button" className="acc-btn ghost sm" disabled={busyId === a.id} onClick={() => { setRejectingId(null); setNote('') }}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <button type="button" className="acc-btn primary sm" disabled={busyId === a.id} onClick={() => act(a.id, () => adminApproveApplication(a.id, a.userId))}>
                          <IconCheck /> Approve
                        </button>
                        <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === a.id} onClick={() => { setRejectingId(a.id); setNote('') }}>
                          <IconX /> Reject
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

      <style>{`
        .ca-card { flex-direction: column; align-items: stretch; gap: 14px; }
        .ca-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
        .ca-who { display: flex; align-items: center; gap: 10px; min-width: 0; }
        .ca-av { width: 38px; height: 38px; border-radius: 50%; object-fit: cover; flex-shrink: 0; }
        .ca-av-fallback { display: flex; align-items: center; justify-content: center; background: var(--iv2, rgba(0,0,0,.06)); color: var(--text-secondary); font-weight: 800; font-size: 15px; }
        .ca-who-txt { display: flex; flex-direction: column; min-width: 0; }
        .ca-who-name { font-weight: 700; color: var(--text-primary); text-decoration: none; }
        .ca-who-name:hover { text-decoration: underline; }
        .ca-who-sub { font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ca-role { font-size: 10px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase; color: var(--accent); background: var(--accent-glow); padding: 3px 8px; border-radius: 20px; align-self: center; }
        .ca-when { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-secondary); }

        .ca-proof { display: flex; flex-direction: column; gap: 12px; }
        .ca-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 16px; }
        .ca-facts > div { display: flex; flex-direction: column; gap: 1px; }
        .ca-facts span { font-size: 11px; color: var(--text-secondary); }
        .ca-facts b { font-size: 13.5px; color: var(--text-primary); font-weight: 700; }
        .ca-code { font-family: ui-monospace, Menlo, monospace; letter-spacing: .04em; color: var(--accent) !important; }
        .ca-links { display: flex; gap: 14px; flex-wrap: wrap; }
        .ca-links a { font-size: 13px; font-weight: 600; color: var(--accent); text-decoration: none; }
        .ca-links a:hover { text-decoration: underline; }
        .ca-desc { font-size: 13px; font-style: italic; color: var(--text-secondary); line-height: 1.5; }
        .ca-shot { display: block; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); max-width: 320px; }
        .ca-shot img { display: block; width: 100%; max-height: 220px; object-fit: cover; }
        .ca-decided { display: flex; flex-direction: column; gap: 6px; }
        .ca-review-by { font-size: 12px; color: var(--text-secondary); }
      `}</style>
    </div>
  )
}
