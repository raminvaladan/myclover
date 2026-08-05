'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { CreatorApplicationRow } from '@/lib/admin/creator-applications'
import { adminApproveApplication, adminRejectApplication } from '@/lib/admin/creator-actions'
import { ago, fmtDateTime } from '../ui'

/**
 * Creator-application review.
 *
 * ── What this screen is for, and why it looks the way it does ────────────────────────────────────
 * Approving is not a status change — it writes `role = 'creator'`, stamps `creator_verified_at` and
 * fires a "🎉 You're a Creator!" notification that cannot be unsent. So the screen is built around
 * the three things a reviewer actually has to do before that click: look at the channel, look at the
 * promo post carrying the applicant's code, and look at the screenshot. Those three are buttons on
 * the evidence rail, not adjectives buried in a paragraph.
 *
 * The previous version put every fact — the channel link, the member count, the country — inside one
 * italic block quote of the applicant's own prose, and left `userJoinedAt` fetched but never shown.
 * Here the structured fields are a grid, the letter is collapsed until asked for, and the one thing
 * prose can hide from a skimming reviewer — a follower count that disagrees with the number written
 * in the letter — is lifted out as an advisory.
 */

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IconCheck = () => <Svg><polyline points="20 6 9 17 4 12" /></Svg>
const IconX = () => <Svg><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>
const IconLink = () => <Svg><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></Svg>
const IconMega = () => <Svg><path d="M3 11v2a1 1 0 0 0 1 1h3l4 4V6L7 10H4a1 1 0 0 0-1 1z" /><path d="M16 8.5a4 4 0 0 1 0 7" /></Svg>
const IconImage = () => <Svg><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></Svg>
const IconCopy = () => <Svg><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></Svg>
const IconWarn = () => <Svg><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></Svg>
const IconSearch = () => <Svg><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>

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

const nf = (n: number) => n.toLocaleString('en-US')

/**
 * Audience sizes the LETTER claims, so a reviewer is not the only thing standing between prose and
 * the declared number. Deliberately conservative: it reads "1,000 members" and "Members: 1.2k" and
 * nothing cleverer, and the caller only warns on a wide gap. This is a prompt to look, never a verdict.
 */
function audienceNumbersIn(text: string): number[] {
  const found: number[] = []
  const toNum = (raw: string, suffix?: string) => {
    const n = parseFloat(raw.replace(/[,\s]/g, ''))
    if (!isFinite(n)) return null
    const mult = suffix?.toLowerCase() === 'k' ? 1e3 : suffix?.toLowerCase() === 'm' ? 1e6 : 1
    return Math.round(n * mult)
  }
  const NOUN = 'members?|followers?|subscribers?|subs'
  for (const m of text.matchAll(new RegExp(`(\\d[\\d,\\s]*(?:\\.\\d+)?)\\s*([km])?\\s*(?:${NOUN})\\b`, 'gi'))) {
    const n = toNum(m[1], m[2]); if (n) found.push(n)
  }
  for (const m of text.matchAll(new RegExp(`(?:${NOUN})\\b\\s*[:\\-–—]?\\s*(\\d[\\d,\\s]*(?:\\.\\d+)?)\\s*([km])?`, 'gi'))) {
    const n = toNum(m[1], m[2]); if (n) found.push(n)
  }
  return Array.from(new Set(found))
}

/** A gap wide enough to be worth a reviewer's attention rather than a rounding difference. */
function followerMismatch(declared: number | null, description: string | null): number | null {
  if (!declared || declared <= 0 || !description) return null
  for (const n of audienceNumbersIn(description)) {
    if (n <= 0) continue
    const ratio = declared > n ? declared / n : n / declared
    if (ratio >= 2) return n
  }
  return null
}

function CopyCode({ code }: { code: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const id = window.setTimeout(() => setDone(false), 1400)
    return () => window.clearTimeout(id)
  }, [done])
  return (
    <button
      type="button"
      className={`ca-code-btn${done ? ' is-done' : ''}`}
      title="Copy the applicant's code — it should appear in their promo post"
      onClick={() => { navigator.clipboard?.writeText(code).then(() => setDone(true), () => {}) }}
    >
      <span className="ca-code-val">{code}</span>
      {done ? <IconCheck /> : <IconCopy />}
    </button>
  )
}

/** Collapsed by default — a reviewer scans the facts first and reads the pitch only when it matters. */
function Letter({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 260
  return (
    <div className={`ca-letter${open || !long ? ' is-open' : ''}`}>
      <p>{text}</p>
      {long && (
        <button type="button" className="ca-letter-more" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : 'Read the full letter'}
        </button>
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
  const [q, setQ] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  /** Which card has a confirm panel open, and which kind. Approve confirms too — it grants a role. */
  const [confirming, setConfirming] = useState<{ id: string; kind: 'approve' | 'reject' } | null>(null)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [zoom, setZoom] = useState<{ url: string; who: string } | null>(null)
  const [, start] = useTransition()

  // Escape closes the screenshot viewer. Rendered inline rather than portalled to <body>, so it
  // stays inside `.adm` and keeps the admin palette tokens.
  useEffect(() => {
    if (!zoom) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [zoom])

  const act = (id: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setErr(''); setBusyId(id)
    start(async () => {
      const r = await fn()
      setBusyId(null)
      if (!r.ok) { setErr(r.error || 'Something went wrong'); return }
      setConfirming(null); setNote('')
      router.refresh()
    })
  }

  const base = tab === 'pending' ? pending : decided
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return base
    return base.filter((a) => [
      a.displayName, a.username, a.email, a.socialHandle, a.uniqueCode, a.socialPlatform,
    ].some((v) => (v || '').toLowerCase().includes(needle)))
  }, [base, q])

  const tabs: { key: 'pending' | 'decided'; label: string; count: number }[] = [
    { key: 'pending', label: 'Pending review', count: pending.length },
    { key: 'decided', label: 'Recently decided', count: decided.length },
  ]

  return (
    <div className="apr ca">
      <div className="ca-bar">
        <div className="apr-tabs ca-tabs">
          {tabs.map((t) => (
            <button type="button" key={t.key} className={`apr-tab ${tab === t.key ? 'on' : ''}`}
              onClick={() => { setTab(t.key); setConfirming(null) }}>
              {t.label}{t.count > 0 && <span className="apr-tab-n">{t.count}</span>}
            </button>
          ))}
        </div>
        <label className="ca-search">
          <IconSearch />
          <input value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, @handle, email or code" aria-label="Search applications" />
          {q && <button type="button" className="ca-search-x" onClick={() => setQ('')} aria-label="Clear search"><IconX /></button>}
        </label>
      </div>

      {err && <div className="adm-err acc-mb">{err}</div>}

      {rows.length === 0 ? (
        <div className="adm-empty">
          {q ? `Nothing matches “${q}”.`
            : tab === 'pending' ? 'No applications waiting for review 🍃' : 'Nothing decided yet.'}
        </div>
      ) : (
        <div className="ca-list">
          {rows.map((a) => {
            const st = statusOf(a.status)
            const reviewable = tab === 'pending' && a.status === 'submitted' && canReview
            const name = a.displayName || a.username || 'user'
            const mismatch = followerMismatch(a.followerCount, a.description)
            const open = confirming?.id === a.id ? confirming.kind : null
            return (
              <article className="ca-card" key={a.id}>
                {/* ── header: who, and how long they have been waiting ── */}
                <header className="ca-hd">
                  {a.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="ca-av" src={a.avatarUrl} alt="" />
                  ) : (
                    <div className="ca-av ca-av-fb">{name.charAt(0).toUpperCase()}</div>
                  )}
                  <div className="ca-hd-txt">
                    <div className="ca-hd-line">
                      <a className="ca-name" href={`/admin/users/${a.userId}`}>{name}</a>
                      {a.userRole && a.userRole !== 'user' && <span className="ca-role">{a.userRole}</span>}
                    </div>
                    <div className="ca-sub">
                      {a.username && <span>@{a.username}</span>}
                      {a.email && <span className="ca-sub-em">{a.email}</span>}
                      {a.userJoinedAt && <span>Member since {fmtDateTime(a.userJoinedAt).split(',')[0]}</span>}
                    </div>
                  </div>
                  <div className="ca-hd-right">
                    <span className={`apr-status ${st.cls}`}>{st.label}</span>
                    <span className="ca-when" title={fmtDateTime(a.submittedAt || a.createdAt)}>
                      {ago(a.submittedAt || a.createdAt)}
                    </span>
                  </div>
                </header>

                <div className="ca-body">
                  {/* ── left: the claim ── */}
                  <div className="ca-claim">
                    <dl className="ca-facts">
                      <div>
                        <dt>Platform</dt>
                        <dd>{platformLabel(a.socialPlatform)}{a.socialHandle ? <span className="ca-handle"> @{a.socialHandle}</span> : null}</dd>
                      </div>
                      <div>
                        <dt>Audience</dt>
                        <dd className={mismatch ? 'is-warn' : ''}>{nf(a.followerCount ?? 0)}</dd>
                      </div>
                      {a.avgParticipation && (
                        <div><dt>Avg. participation</dt><dd>{a.avgParticipation}</dd></div>
                      )}
                    </dl>

                    {mismatch !== null && (
                      <div className="ca-flag" role="note">
                        <IconWarn />
                        <span>
                          The letter mentions <b>{nf(mismatch)}</b>, but the application declares{' '}
                          <b>{nf(a.followerCount ?? 0)}</b>. Worth checking against the channel.
                        </span>
                      </div>
                    )}

                    {a.description
                      ? <Letter text={a.description} />
                      : <p className="ca-noletter">No letter was written.</p>}
                  </div>

                  {/* ── right: the evidence, as things to open ── */}
                  <aside className="ca-ev">
                    {a.screenshotUrl ? (
                      <button type="button" className="ca-shot" onClick={() => setZoom({ url: a.screenshotUrl!, who: name })}
                        title="View the screenshot full size">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={a.screenshotUrl} alt={`Proof screenshot from ${name}`} />
                        <span className="ca-shot-tag"><IconImage /> View full size</span>
                      </button>
                    ) : (
                      <div className="ca-shot ca-shot-none"><IconImage /><span>No screenshot</span></div>
                    )}

                    <div className="ca-ev-btns">
                      {a.socialUrl
                        ? <a className="ca-ev-btn" href={a.socialUrl} target="_blank" rel="noopener noreferrer"><IconLink /> Open channel</a>
                        : <span className="ca-ev-btn is-off"><IconLink /> No channel link</span>}
                      {a.postUrl
                        ? <a className="ca-ev-btn" href={a.postUrl} target="_blank" rel="noopener noreferrer"><IconMega /> Open promo post</a>
                        : <span className="ca-ev-btn is-off"><IconMega /> No promo post</span>}
                    </div>

                    <div className="ca-codewrap">
                      <span className="ca-codelbl">Code to find in the post</span>
                      <CopyCode code={a.uniqueCode} />
                    </div>
                  </aside>
                </div>

                {tab === 'decided' && (a.rejectReason || a.reviewerName) && (
                  <div className="ca-decided">
                    {a.rejectReason && <div className="apr-card-reason err">Reason: {a.rejectReason}</div>}
                    {a.reviewerName && (
                      <div className="ca-review-by">
                        {a.status === 'rejected' ? 'Rejected' : a.status === 'approved' ? 'Approved' : 'Closed'} by{' '}
                        <b>{a.reviewerName}</b> · {ago(a.reviewedAt)}
                      </div>
                    )}
                  </div>
                )}

                {reviewable && (
                  <footer className="ca-foot">
                    {open === 'approve' ? (
                      <div className="ca-confirm ok">
                        <p className="ca-confirm-msg">
                          <b>Grant creator access to {name}?</b> This sets their role to creator and sends them
                          an approval notification — the notification cannot be unsent.
                        </p>
                        <div className="ca-confirm-row">
                          <input className="adm-input" value={note} onChange={(e) => setNote(e.target.value)}
                            placeholder="Internal note (optional, not shown to the applicant)" autoFocus />
                          <button type="button" className="acc-btn primary sm" disabled={busyId === a.id}
                            onClick={() => act(a.id, () => adminApproveApplication(a.id, a.userId, note))}>
                            <IconCheck /> {busyId === a.id ? 'Approving…' : 'Confirm approve'}
                          </button>
                          <button type="button" className="acc-btn ghost sm" disabled={busyId === a.id}
                            onClick={() => { setConfirming(null); setNote('') }}>Cancel</button>
                        </div>
                      </div>
                    ) : open === 'reject' ? (
                      <div className="ca-confirm bad">
                        <p className="ca-confirm-msg"><b>Reject {name}&apos;s application.</b> The reason below is shown to them.</p>
                        <div className="ca-confirm-row">
                          <input className="adm-input" value={note} onChange={(e) => setNote(e.target.value)}
                            placeholder="Reason (shown to the applicant)" autoFocus />
                          <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === a.id}
                            onClick={() => act(a.id, () => adminRejectApplication(a.id, a.userId, note))}>
                            <IconX /> {busyId === a.id ? 'Rejecting…' : 'Confirm reject'}
                          </button>
                          <button type="button" className="acc-btn ghost sm" disabled={busyId === a.id}
                            onClick={() => { setConfirming(null); setNote('') }}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <span className="ca-foot-hint">Check the channel, the promo post and the screenshot before deciding.</span>
                        <div className="ca-foot-btns">
                          <button type="button" className="acc-btn primary sm" disabled={busyId === a.id}
                            onClick={() => { setConfirming({ id: a.id, kind: 'approve' }); setNote('') }}>
                            <IconCheck /> Approve
                          </button>
                          <button type="button" className="acc-btn danger-ghost sm" disabled={busyId === a.id}
                            onClick={() => { setConfirming({ id: a.id, kind: 'reject' }); setNote('') }}>
                            <IconX /> Reject
                          </button>
                        </div>
                      </>
                    )}
                  </footer>
                )}
              </article>
            )
          })}
        </div>
      )}

      {zoom && (
        <div className="ca-zoom" onClick={() => setZoom(null)}>
          <div className="ca-zoom-bar">
            <span>Proof screenshot · {zoom.who}</span>
            <a href={zoom.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>Open original ↗</a>
            <button type="button" onClick={() => setZoom(null)} aria-label="Close"><IconX /></button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={zoom.url} alt="Proof screenshot" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </div>
  )
}
